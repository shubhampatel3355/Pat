import "server-only";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import nodemailer, { type Transporter } from "nodemailer";
import { env } from "../env";
import { logger } from "../logger";
import { canSendAs, GraphMailError, sendViaGraph } from "./graph";

export interface MailAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
}

/** A person the message should come from (their own mailbox), e.g. the employee who raised an invoice. */
export interface SendAs {
  address: string;
  name: string;
}

interface MailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  attachments?: MailAttachment[];
  sendAs?: SendAs;
}

let transport: Transporter | undefined;

function smtp(): Transporter {
  if (transport) return transport;
  const e = env();
  transport = nodemailer.createTransport({
    host: e.SMTP_HOST,
    port: e.SMTP_PORT,
    secure: e.SMTP_SECURE,
    auth: e.SMTP_USER ? { user: e.SMTP_USER, pass: e.SMTP_PASSWORD } : undefined,
    pool: true,
    maxConnections: 2,
  });
  return transport;
}

/** MAIL_FROM split into its display name and address ("Pat Michaels OS <no-reply@…>", or a bare address). */
export function systemSender(mailFrom = env().MAIL_FROM): { name: string; address: string } {
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(mailFrom);
  if (m) return { name: m[1]!.trim(), address: m[2]!.trim() };
  return { name: "", address: mailFrom.trim() };
}

/**
 * Sends immediately. Prefer `enqueue(QUEUES.email, …)` so sends are retried and survive restarts.
 *
 * With `sendAs`, the message goes out from that person's own Microsoft 365 mailbox when it can (MS_GRAPH_* set and the
 * address is on a MAIL_SEND_AS_DOMAINS domain). Otherwise it comes from the system address as "Name via Pat Michaels OS"
 * with replies going to the person. Returns the address it was sent from.
 */
export async function sendMail(message: MailMessage): Promise<{ from: string }> {
  const e = env();
  const { sendAs, ...rest } = message;
  const system = systemSender(e.MAIL_FROM);

  if (e.MAIL_DRIVER === "file") {
    // Development only (rejected in production by env validation): write the message to .local/mail.
    const dir = path.resolve(".local/mail");
    await mkdir(dir, { recursive: true });
    const base = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}-${message.to.replace(/[^a-z0-9@.-]/gi, "_")}`);
    await writeFile(`${base}.html`, message.html);
    await writeFile(`${base}.json`, JSON.stringify({ ...message, html: undefined, attachments: message.attachments?.map((a) => a.filename) }, null, 2));
    for (const a of message.attachments ?? []) await writeFile(`${base}-${a.filename}`, a.content);
    logger.info({ to: message.to, subject: message.subject, file: `${base}.html` }, "email written to file (MAIL_DRIVER=file)");
    return { from: sendAs?.address ?? system.address };
  }

  if (sendAs && canSendAs(sendAs.address, e)) {
    try {
      await sendViaGraph(sendAs.address, rest);
      logger.info({ to: message.to, from: sendAs.address, subject: message.subject }, "email sent from the sender's own mailbox");
      return { from: sendAs.address };
    } catch (err) {
      // Microsoft unreachable or throttling: let the queue retry, so the message still comes from the person.
      if (!(err instanceof GraphMailError) || err.transient) throw err;
      // A permanent refusal (no such mailbox, not covered by the access policy, no licence): send it from the system
      // address instead of losing it, and leave a trail so IT can fix the mailbox.
      logger.warn({ err: err.message, status: err.status, code: err.code, from: sendAs.address }, "couldn't send from the person's mailbox; sending from the system address");
    }
  }

  // From the system mailbox; when on someone's behalf, replies go to them.
  const replyTo = sendAs?.address ?? message.replyTo;
  if (e.MAIL_DRIVER === "graph") {
    await sendViaGraph(system.address, { ...rest, replyTo });
  } else {
    const via = sendAs ? `${sendAs.name} via ${system.name || "Pat Michaels OS"}` : undefined;
    await smtp().sendMail({
      from: via ? { name: via, address: system.address } : e.MAIL_FROM,
      to: message.to,
      replyTo,
      subject: message.subject,
      html: message.html,
      text: message.text,
      attachments: message.attachments,
    });
  }
  logger.info({ to: message.to, from: system.address, subject: message.subject }, "email sent");
  return { from: system.address };
}
