import "server-only";
import { env } from "../env";

/**
 * Sends mail through Microsoft Graph as a Microsoft 365 mailbox, so a message really comes from that person (and lands in
 * their Sent Items). One Entra app registration with the Graph "Mail.Send" application permission, limited by an
 * application access policy to the staff who may use it; setup in docs/DEPLOY.md.
 */

const GRAPH = "https://graph.microsoft.com/v1.0";

export interface GraphAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
}

export interface GraphMessage {
  to: string;
  subject: string;
  html: string;
  replyTo?: string;
  /** Up to 3 MB each (Graph's limit for attachments sent inline); invoices and payslips are far smaller. */
  attachments?: GraphAttachment[];
}

export class GraphMailError extends Error {
  constructor(
    message: string,
    /** HTTP status, or 0 when Microsoft couldn't be reached. */
    readonly status: number,
    readonly code: string | null,
  ) {
    super(message);
    this.name = "GraphMailError";
  }

  /** Worth trying again later (the queue retries): Microsoft unreachable, throttling or a server error. */
  get transient(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

type Env = ReturnType<typeof env>;

export function graphConfigured(e: Env = env()): boolean {
  return Boolean(e.MS_GRAPH_TENANT_ID && e.MS_GRAPH_CLIENT_ID && e.MS_GRAPH_CLIENT_SECRET);
}

/** Whether this address is a company mailbox the app may send from (its domain is in MAIL_SEND_AS_DOMAINS). */
export function canSendAs(address: string, e: Env = env()): boolean {
  if (!graphConfigured(e)) return false;
  const domain = address.split("@")[1]?.trim().toLowerCase();
  const allowed = e.MAIL_SEND_AS_DOMAINS.split(",").map((d) => d.trim().toLowerCase());
  return Boolean(domain) && allowed.includes(domain!);
}

let token: { value: string; expiresAt: number } | undefined;

/** For tests: forget the cached sign-in. */
export function resetGraphToken() {
  token = undefined;
}

async function accessToken(): Promise<string> {
  if (token && Date.now() < token.expiresAt) return token.value;
  const e = env();
  let res: Response;
  try {
    res = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(e.MS_GRAPH_TENANT_ID!)}/oauth2/v2.0/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: e.MS_GRAPH_CLIENT_ID!,
        client_secret: e.MS_GRAPH_CLIENT_SECRET!,
        scope: "https://graph.microsoft.com/.default",
        grant_type: "client_credentials",
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    throw new GraphMailError(`Microsoft sign-in unreachable: ${(err as Error).message}`, 0, null);
  }
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string; error_description?: string };
  if (!res.ok || typeof body.access_token !== "string") {
    // error_description names the problem (wrong secret, expired secret, unknown tenant); it never contains the secret.
    throw new GraphMailError(`Microsoft sign-in failed: ${body.error_description?.split("\r\n")[0] ?? body.error ?? res.status}`, res.status, body.error ?? null);
  }
  // Renew two minutes early so a token never expires mid-send.
  token = { value: body.access_token, expiresAt: Date.now() + (Number(body.expires_in ?? 3600) - 120) * 1000 };
  return token.value;
}

/** Sends `message` from the mailbox `from`, saving a copy to its Sent Items. Throws GraphMailError. */
export async function sendViaGraph(from: string, message: GraphMessage): Promise<void> {
  const bearer = await accessToken();
  const payload = {
    message: {
      subject: message.subject,
      body: { contentType: "HTML", content: message.html },
      toRecipients: [{ emailAddress: { address: message.to } }],
      ...(message.replyTo ? { replyTo: [{ emailAddress: { address: message.replyTo } }] } : {}),
      attachments: (message.attachments ?? []).map((a) => ({
        "@odata.type": "#microsoft.graph.fileAttachment",
        name: a.filename,
        contentType: a.contentType,
        contentBytes: a.content.toString("base64"),
      })),
    },
    saveToSentItems: true,
  };
  let res: Response;
  try {
    res = await fetch(`${GRAPH}/users/${encodeURIComponent(from)}/sendMail`, {
      method: "POST",
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    throw new GraphMailError(`Microsoft Graph unreachable: ${(err as Error).message}`, 0, null);
  }
  if (res.ok) return; // 202 Accepted
  if (res.status === 401) token = undefined; // revoked or expired early: sign in again next time
  const body = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
  const code = body.error?.code ?? null;
  throw new GraphMailError(`Microsoft Graph refused to send from ${from} (${res.status}${code ? ` ${code}` : ""}): ${body.error?.message ?? res.statusText}`, res.status, code);
}
