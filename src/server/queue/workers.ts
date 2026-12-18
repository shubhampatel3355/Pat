import "server-only";
import { writeAudit } from "../audit";
import { db } from "../db";
import { sendMail, type MailAttachment } from "../email/mailer";
import { errorText, logger } from "../logger";
import { purgeRateLimits } from "../rate-limit";
import { ensureLeaveCredits } from "../services/leave";
import { isoDateIST } from "@/lib/dates";
import { getBoss, QUEUES, type AttachmentSpec, type EmailJob, type ReminderJob } from "./index";

type AttachmentResolver = (spec: AttachmentSpec) => Promise<MailAttachment>;
type ReminderHandler = (job: ReminderJob) => Promise<void>;

/** Modules register renderers/handlers here so the queue layer has no static dependency on them. */
const attachmentResolvers = new Map<AttachmentSpec["kind"], AttachmentResolver>();
let reminderHandler: ReminderHandler | undefined;

export function registerAttachmentResolver(kind: AttachmentSpec["kind"], resolver: AttachmentResolver) {
  attachmentResolvers.set(kind, resolver);
}
export function registerReminderHandler(handler: ReminderHandler) {
  reminderHandler = handler;
}

async function handleEmail(job: EmailJob) {
  const attachments: MailAttachment[] = [];
  for (const spec of job.attachments ?? []) {
    const resolver = attachmentResolvers.get(spec.kind);
    if (!resolver) throw new Error(`No attachment renderer registered for ${spec.kind}`);
    attachments.push(await resolver(spec));
  }
  const { from } = await sendMail({ to: job.to, subject: job.subject, html: job.html, text: job.text, replyTo: job.replyTo, attachments, sendAs: job.sendAs });
  if (job.audit) {
    await writeAudit(db, {
      actor: null,
      module: job.audit.module as never,
      action: "email",
      text: `Email “${job.subject}” sent to ${job.to}${job.sendAs ? ` from ${from}` : ""}`,
      entityType: job.audit.entityType,
      entityId: job.audit.entityId,
    });
  }
}

/**
 * The last try at an email failed: leave a trail in the module's activity and tell whoever the job names, so a leave
 * decision or a request doesn't go unheard just because the mail server refused it.
 */
export async function emailUndelivered(job: EmailJob, err: unknown) {
  if (job.audit) {
    await writeAudit(db, {
      actor: null,
      module: job.audit.module as never,
      action: "email",
      text: `Email “${job.subject}” to ${job.to} couldn't be delivered: ${errorText(err).slice(0, 200)}`,
      entityType: job.audit.entityType,
      entityId: job.audit.entityId,
    });
  }
  if (job.failNotice) {
    await db.notification.create({ data: { userId: job.failNotice.userId, kind: "email", text: job.failNotice.text, href: job.failNotice.href ?? null } });
  }
}

async function creditPaidLeave() {
  const credited = await ensureLeaveCredits(db, isoDateIST());
  logger.info({ credited }, "paid leave credited");
}

async function maintenance() {
  const purged = await purgeRateLimits(24);
  const tokens = await db.authToken.deleteMany({ where: { expiresAt: { lt: new Date(Date.now() - 7 * 86_400_000) } } });
  logger.info({ purged, tokens: tokens.count }, "maintenance done");
}

let started: Promise<void> | undefined;

/**
 * Starts job workers in this process (WORKER_ENABLED=true). Safe to call more than once; a failed
 * start (e.g. the database was still booting) is forgotten so the next call tries again.
 */
export function startWorkers(): Promise<void> {
  started ??= runWorkers().catch((err) => {
    started = undefined;
    throw err;
  });
  return started;
}

async function runWorkers(): Promise<void> {
  // Side-effect imports register PDF attachment renderers and reminder handlers.
  await import("../workers-registry");
  const boss = await getBoss();
  /** pg-boss retries failed jobs; log every failure so it is visible in the container logs. */
  const logged = <T>(queue: string, fn: (data: T) => Promise<void>) => async ([job]: { id: string; data: T; retryCount: number }[]) => {
    if (!job) return;
    try {
      await fn(job.data);
    } catch (err) {
      logger.error({ queue, jobId: job.id, retry: job.retryCount, err: errorText(err) }, "job failed");
      throw err;
    }
  };
  // Emails get their retry metadata, so the last failed try can be told apart and reported (emailUndelivered).
  await boss.work<EmailJob, unknown, { batchSize: 1; includeMetadata: true }>(QUEUES.email, { batchSize: 1, includeMetadata: true }, async ([job]) => {
    if (!job) return;
    try {
      await handleEmail(job.data);
    } catch (err) {
      const last = job.retryCount >= job.retryLimit;
      logger.error({ queue: QUEUES.email, jobId: job.id, retry: job.retryCount, last, err: errorText(err) }, "job failed");
      if (last) await emailUndelivered(job.data, err).catch((e: unknown) => logger.error({ jobId: job.id, err: errorText(e) }, "couldn't record the undelivered email"));
      throw err;
    }
  });
  await boss.work<ReminderJob>(QUEUES.reminder, { batchSize: 1 }, logged<ReminderJob>(QUEUES.reminder, async (data) => reminderHandler?.(data)));
  await boss.work(QUEUES.maintenance, async () => maintenance());
  await boss.schedule(QUEUES.maintenance, "0 3 * * *", {}, { tz: "Asia/Kolkata" });
  // Paid Leave: just after midnight every night (IST). The 1st's run credits the new month (and on 1 January, the new
  // year starts from 1 day); other nights catch up new joiners or a night the app was down. Once at start too.
  await boss.work(QUEUES.leaveCredit, logged(QUEUES.leaveCredit, async () => creditPaidLeave()));
  await boss.schedule(QUEUES.leaveCredit, "5 0 * * *", {}, { tz: "Asia/Kolkata" });
  await boss.send(QUEUES.leaveCredit, {}, { singletonKey: "leave-credit-start", singletonSeconds: 60 });
  logger.info("job workers started");
}
