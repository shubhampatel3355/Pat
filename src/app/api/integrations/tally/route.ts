import { createHash, timingSafeEqual } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { z } from "zod";
import { isoDateIST } from "@/lib/dates";
import { env } from "@/server/env";
import { rateLimit } from "@/server/rate-limit";
import { bearerToken, metaFromHeaders } from "@/server/request";
import { booksNeedPreviousYear } from "@/server/services/finance-tally";
import { tallyRequests } from "@/server/tally/requests";
import { ingestTallySync } from "@/server/tally/sync";

/**
 * The sync program on the Tally PC (scripts/tally-sync.ps1):
 *  GET  → the export requests to put to TallyPrime;
 *  POST → TallyPrime's replies, which become each month's payslips and the books on the Finance page. The program
 *         gzips them (a year of Day Book XML is large); a plain JSON body is read too.
 * Signed in with TALLY_SYNC_TOKEN; without it set, this doesn't exist.
 */

/** What may arrive over the wire, and what that may come to once unzipped. */
const MAX_BYTES = 25 * 1024 * 1024;
const MAX_JSON_BYTES = 150 * 1024 * 1024;
// Windows PowerShell 5.1 reads JSON without a charset as Latin-1, which would garble "·" and non-English names.
const HEADERS = { "cache-control": "no-store", "content-type": "application/json; charset=utf-8" };

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: HEADERS });

const digest = (s: string) => createHash("sha256").update(s).digest();

async function refuse(req: Request): Promise<Response | null> {
  const token = env().TALLY_SYNC_TOKEN;
  if (!token) return json({ ok: false, message: "TallyPrime sync isn't turned on (TALLY_SYNC_TOKEN)" }, 404);
  const given = bearerToken(req.headers);
  if (given && timingSafeEqual(digest(given), digest(token))) return null;
  const ip = metaFromHeaders(req.headers).ip ?? "unknown";
  const limit = await rateLimit(`tally-sync:${ip}`, 10, 15 * 60);
  if (!limit.ok) return Response.json({ ok: false, message: "Too many attempts with a wrong token; try later" }, { status: 429, headers: { ...HEADERS, "retry-after": String(limit.retryAfterSec) } });
  return json({ ok: false, message: "The sync token is wrong; set it up again with the token from Coolify" }, 401);
}

export async function GET(req: Request) {
  const refused = await refuse(req);
  if (refused) return refused;
  const today = isoDateIST();
  return json({ requests: tallyRequests(today, { previousYear: await booksNeedPreviousYear(today) }) });
}

const bodySchema = z.object({
  agent: z.object({ version: z.string().max(40).optional(), host: z.string().max(200).optional() }).optional(),
  results: z
    .array(z.object({ id: z.string().max(300), ok: z.boolean(), xml: z.string().optional(), error: z.string().max(2000).optional() }))
    .min(1)
    .max(60),
});

export async function POST(req: Request) {
  const refused = await refuse(req);
  if (refused) return refused;
  const tooMuch = () => json({ ok: false, message: "Too much data in one sync" }, 413);
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BYTES) return tooMuch();
  const raw = Buffer.from(await req.arrayBuffer());
  if (raw.length > MAX_BYTES) return tooMuch();
  let text: string;
  try {
    // gzip starts with 1f 8b, which JSON never does.
    text = (raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw, { maxOutputLength: MAX_JSON_BYTES }) : raw).toString("utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE") return tooMuch();
    return json({ ok: false, message: "The sync program's upload was damaged on the way; it will try again" }, 400);
  }
  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(JSON.parse(text.replace(/^﻿/, "")));
  } catch {
    return json({ ok: false, message: "The sync program sent something the app doesn't understand; update it from the repository" }, 400);
  }
  const summary = await ingestTallySync(body.results, body.agent ?? {});
  return json(summary, summary.ok ? 200 : 422);
}
