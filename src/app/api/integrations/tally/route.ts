import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { env } from "@/server/env";
import { rateLimit } from "@/server/rate-limit";
import { bearerToken, metaFromHeaders } from "@/server/request";
import { tallyRequests } from "@/server/tally/requests";
import { ingestTallySync } from "@/server/tally/sync";

/**
 * The sync program on the Tally PC (scripts/tally-sync.ps1):
 *  GET  → the export requests to put to TallyPrime;
 *  POST → TallyPrime's replies, which become each month's payslips.
 * Signed in with TALLY_SYNC_TOKEN; without it set, this doesn't exist.
 */

const MAX_BYTES = 25 * 1024 * 1024;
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
  return json({ requests: tallyRequests() });
}

const bodySchema = z.object({
  agent: z.object({ version: z.string().max(40).optional(), host: z.string().max(200).optional() }).optional(),
  results: z
    .array(z.object({ id: z.string().max(300), ok: z.boolean(), xml: z.string().optional(), error: z.string().max(2000).optional() }))
    .min(1)
    .max(20),
});

export async function POST(req: Request) {
  const refused = await refuse(req);
  if (refused) return refused;
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BYTES) return json({ ok: false, message: "Too much data in one sync" }, 413);
  const text = await req.text();
  if (text.length > MAX_BYTES) return json({ ok: false, message: "Too much data in one sync" }, 413);
  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(JSON.parse(text.replace(/^﻿/, "")));
  } catch {
    return json({ ok: false, message: "The sync program sent something the app doesn't understand; update it from the repository" }, 400);
  }
  const summary = await ingestTallySync(body.results, body.agent ?? {});
  return json(summary, summary.ok ? 200 : 422);
}
