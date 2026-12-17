import { IMPORT_SERVER_PROBLEM } from "@/lib/wip-sheet";
import { getApiUser } from "@/server/auth/session";
import { logger } from "@/server/logger";
import { can } from "@/server/policy";
import { LIMITS, rateLimit } from "@/server/rate-limit";
import { isSameOrigin, metaFromHeaders } from "@/server/request";
import { checkWipImport, ImportFileError, importWip, MAX_IMPORT_BYTES, readSheet } from "@/server/services/wip-import";

/**
 * WIP import, multipart: `file` (.csv or .xlsx) and `mode`. "check" reads the file and reports which rows are ready
 * and what's wrong with the rest, saving nothing; "import" reads it again, checks again and adds the ready rows.
 */
export async function POST(req: Request) {
  if (!isSameOrigin(req.headers)) return Response.json({ error: "Request blocked (cross-site)." }, { status: 403 });
  const user = await getApiUser();
  if (!user) return Response.json({ error: "Please sign in again." }, { status: 401 });
  if (!can(user, "create", { type: "wip" })) return Response.json({ error: "You don't have access to do that." }, { status: 403 });

  const limit = await rateLimit(`wip-import:${user.id}`, LIMITS.importPerUser.limit, LIMITS.importPerUser.windowSec);
  if (!limit.ok) return Response.json({ error: "Too many imports at once. Wait a few minutes." }, { status: 429, headers: { "retry-after": String(limit.retryAfterSec) } });
  const tooBig = { error: `Import a file of at most ${MAX_IMPORT_BYTES / 1024 / 1024} MB.` };
  if (Number(req.headers.get("content-length") ?? 0) > MAX_IMPORT_BYTES + 64 * 1024) return Response.json(tooBig, { status: 413 });

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return Response.json({ error: "The file could not be read." }, { status: 400 });
  }
  const file = form.get("file");
  const mode = form.get("mode");
  if (!(file instanceof File) || !file.size) return Response.json({ error: "Choose a .csv or .xlsx file." }, { status: 400 });
  if (mode !== "check" && mode !== "import") return Response.json({ error: "Unknown import step." }, { status: 400 });
  if (file.size > MAX_IMPORT_BYTES) return Response.json(tooBig, { status: 413 });
  const fileName = file.name.replace(/[^\p{L}\p{N} ._()-]+/gu, "").slice(-80) || "the file";

  try {
    const rows = await readSheet(new Uint8Array(await file.arrayBuffer()), fileName);
    if (mode === "check") return Response.json({ report: await checkWipImport(user, fileName, rows) });
    return Response.json({ result: await importWip(user, fileName, rows, metaFromHeaders(req.headers)) });
  } catch (err) {
    if (err instanceof ImportFileError) return Response.json({ error: err.message }, { status: 422 });
    logger.error({ err: (err as Error).message, mode }, "WIP import failed");
    return Response.json({ error: IMPORT_SERVER_PROBLEM[mode] }, { status: 503 });
  }
}
