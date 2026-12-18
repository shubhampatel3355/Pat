import "server-only";
import { fromPrisma, PgBoss } from "pg-boss";
import { db, type Tx } from "../db";
import { env } from "../env";
import { logger } from "../logger";

export const QUEUES = {
  email: "email-send",
  reminder: "reminder-fire",
  maintenance: "maintenance",
  /** Credits Paid Leave on the 1st of each month (runs nightly, so a missed night or a new joiner is caught up). */
  leaveCredit: "leave-credit",
} as const;

export type AttachmentSpec =
  | { kind: "invoice-pdf"; invoiceId: string }
  | { kind: "payslip-pdf"; userId: string; periodType: "MONTHLY" | "QUARTERLY" | "YEARLY"; period: string };

export interface EmailJob {
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  attachments?: AttachmentSpec[];
  /** Send from this person's own mailbox when possible (see sendMail); otherwise from the system address on their behalf. */
  sendAs?: { address: string; name: string };
  /** Audit context for "email sent" entries (and "couldn't be delivered" ones). */
  audit?: { module: string; entityType?: string; entityId?: string };
  /**
   * Who to tell in the app if the email still can't be delivered once every retry has failed, and what to say. The
   * person who acted, so they know to pass the news on another way.
   */
  failNotice?: { userId: string; text: string; href?: string };
}

export interface ReminderJob {
  kind: "todo" | "task" | "followup";
  id: string;
  /** The due instant this job was scheduled for (ISO); stale jobs are ignored. */
  at?: string;
}

interface Payloads {
  [QUEUES.email]: EmailJob;
  [QUEUES.reminder]: ReminderJob;
  [QUEUES.maintenance]: Record<string, never>;
  [QUEUES.leaveCredit]: Record<string, never>;
}

let starting: Promise<PgBoss> | undefined;

/** Lazily started pg-boss instance (schema `pgboss`, created/migrated by pg-boss itself). */
export function getBoss(): Promise<PgBoss> {
  starting ??= (async () => {
    const e = env();
    // Postgres refuses CREATE SCHEMA IF NOT EXISTS for the least-privileged app role even when the schema exists
    // (DEPLOY.md step 4 creates it ahead of time), so pg-boss only tries when it's really missing.
    const schema = await db.$queryRaw<{ present: boolean }[]>`SELECT to_regnamespace('pgboss') IS NOT NULL AS present`;
    const boss = new PgBoss({
      connectionString: e.DATABASE_URL,
      schema: "pgboss",
      createSchema: !schema[0]?.present,
      max: 4,
      application_name: "pm-os-queue",
      supervise: e.WORKER_ENABLED,
      schedule: e.WORKER_ENABLED,
    });
    boss.on("error", (err) => logger.error({ err: err instanceof Error ? err.message : err }, "pg-boss error"));
    await boss.start();
    const queues: [string, Parameters<PgBoss["createQueue"]>[1]][] = [
      [QUEUES.email, { retryLimit: 6, retryDelay: 30, retryBackoff: true, expireInSeconds: 300 }],
      [QUEUES.reminder, { retryLimit: 3, retryDelay: 60, expireInSeconds: 120 }],
      [QUEUES.maintenance, { retryLimit: 1, expireInSeconds: 600 }],
      [QUEUES.leaveCredit, { retryLimit: 5, retryDelay: 300, expireInSeconds: 600 }],
    ];
    for (const [name, options] of queues) {
      if (!(await boss.getQueue(name))) await boss.createQueue(name, options);
    }
    return boss;
  })().catch((err) => {
    starting = undefined;
    throw err;
  });
  return starting;
}

/**
 * Enqueue a job. Pass `tx` to insert it inside the caller's Prisma transaction, so the job exists
 * if and only if the business change committed (transactional outbox).
 */
export async function enqueue<Q extends keyof Payloads>(
  queue: Q,
  data: Payloads[Q],
  opts: { tx?: Tx; startAfter?: Date; singletonKey?: string } = {},
): Promise<string | null> {
  const boss = await getBoss();
  return boss.send(queue, data as object, {
    startAfter: opts.startAfter,
    singletonKey: opts.singletonKey,
    ...(opts.tx ? { db: fromPrisma(opts.tx as unknown as Parameters<typeof fromPrisma>[0]) } : {}),
  });
}

export async function stopBoss(): Promise<void> {
  if (!starting) return;
  const boss = await starting.catch(() => undefined);
  await boss?.stop({ graceful: true, timeout: 10_000 });
  starting = undefined;
}
