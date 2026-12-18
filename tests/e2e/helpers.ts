import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { expect, type Page } from "@playwright/test";
import pg from "pg";

/** The brand intro plays once per browser; the cookie it sets lets specs start on the sign-in card. */
export async function skipIntro(page: Page, baseURL: string) {
  await page.context().addCookies([{ name: "pm_intro", value: "1", url: baseURL }]);
}

export async function submitLogin(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

/** The dashboard can open with an achievements celebration; close it so it doesn't cover the page. */
export async function dismissCelebration(page: Page) {
  const keep = page.getByRole("button", { name: "Keep going" });
  await keep.waitFor({ state: "visible", timeout: 2_500 }).catch(() => {});
  if (await keep.isVisible()) await keep.click();
}

/** The test database, or null when DATABASE_URL isn't one (only *_test and *_e2e databases are ever touched). */
export function testDatabaseUrl(): string | null {
  const url = process.env.DATABASE_URL;
  if (!url) return null;
  const name = new URL(url).pathname.replace(/^\//, "");
  return /_(test|e2e)$/.test(name) ? url : null;
}

/**
 * Sign-ins are limited per address and per IP in fixed 15-minute windows, and a full run signs in more often than
 * that, so whether a spec was refused used to depend on where the windows fell. Every sign-in starts with a clean slate.
 */
async function resetSignInLimits() {
  const url = testDatabaseUrl();
  if (!url) return;
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  try {
    await db.query("DELETE FROM rate_limits WHERE key LIKE 'login:%'");
  } finally {
    await db.end();
  }
}

export async function signIn(page: Page, email: string, password: string) {
  await resetSignInLimits();
  await submitLogin(page, email, password);
  await expect(page).toHaveURL(/\/dashboard/);
  await dismissCelebration(page);
}

/**
 * Attachments on the newest email to `to`, or null while none has arrived. Reads Mailpit when MAILPIT_URL is set
 * (CI), otherwise the dev file driver's .local/mail folder.
 */
export async function attachmentsOfMailTo(to: string): Promise<number | null> {
  const mailpit = process.env.MAILPIT_URL;
  if (mailpit) {
    const res = await fetch(`${mailpit}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`);
    const body = (await res.json()) as { messages: { Attachments: number }[] };
    return body.messages[0]?.Attachments ?? null;
  }
  const dir = path.join(process.cwd(), ".local", "mail");
  const files = (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith(`-${to}.json`)).sort();
  if (!files.length) return null;
  const mail = JSON.parse(await readFile(path.join(dir, files[files.length - 1]!), "utf8")) as { attachments?: string[] };
  return mail.attachments?.length ?? 0;
}

/** The finance address e2e servers run with (playwright.config.ts and the CI container). */
export const E2E_FINANCE_EMAIL = "finance@e2e.test";

/** TALLY_SYNC_TOKEN of e2e servers (playwright.config.ts and the CI container): payslips come from "TallyPrime". */
export const E2E_TALLY_TOKEN = "e2e-tally-sync-token-0123456789abcdef";

/** When a file-driver email was written, from its name ("2026-12-18T10-31-09-398Z-to@x.json"). */
const fileSentAt = (name: string) => Date.parse(name.slice(0, 24).replace(/T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z$/, "T$1:$2:$3.$4Z"));

/**
 * The newest email to `to` whose subject includes `subject` (and sent at or after `since`, when given), or null while
 * none has arrived: its attachment count, who it was sent for, and its plain text. Reads Mailpit when MAILPIT_URL is
 * set (CI), otherwise the dev file driver's .local/mail folder, which keeps earlier runs' emails: pass `since` to skip
 * them. "Sent for" is the person it would come from with the file driver; through Mailpit (no Microsoft 365 in CI)
 * it's the Reply-To of the "Name via Pat Michaels OS" fallback.
 */
export async function mailTo(to: string, subject: string, since?: Date): Promise<{ attachments: number; sentFor: string | null; text: string } | null> {
  const after = since?.getTime() ?? 0;
  const mailpit = process.env.MAILPIT_URL;
  if (mailpit) {
    const res = await fetch(`${mailpit}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`);
    const body = (await res.json()) as { messages: { ID: string; Subject: string; Created: string; Attachments: number; ReplyTo?: { Address: string }[] }[] };
    const m = body.messages.find((msg) => msg.Subject.includes(subject) && Date.parse(msg.Created) >= after);
    if (!m) return null;
    const full = (await (await fetch(`${mailpit}/api/v1/message/${m.ID}`)).json()) as { Text?: string };
    return { attachments: m.Attachments, sentFor: m.ReplyTo?.[0]?.Address ?? null, text: full.Text ?? "" };
  }
  const dir = path.join(process.cwd(), ".local", "mail");
  const files = (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith(`-${to}.json`) && !(fileSentAt(f) < after)).sort().reverse();
  for (const f of files) {
    const mail = JSON.parse(await readFile(path.join(dir, f), "utf8")) as { subject: string; text?: string; attachments?: string[]; sendAs?: { address: string } };
    if (mail.subject.includes(subject)) return { attachments: mail.attachments?.length ?? 0, sentFor: mail.sendAs?.address ?? null, text: mail.text ?? "" };
  }
  return null;
}

export function expectPdf(bytes: Buffer) {
  expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  expect(bytes.length).toBeGreaterThan(5_000);
}
