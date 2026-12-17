import { z } from "zod";
import { WIP_REMARK } from "@/lib/constants";
import { formatDateTime, isoDateIST } from "@/lib/dates";
import { WIP_REMARK_VALUES } from "@/lib/schemas/wip";
import { wipMatches } from "@/lib/wip";
import { writeAudit } from "@/server/audit";
import { getApiUser } from "@/server/auth/session";
import { db } from "@/server/db";
import { wipCsv, wipWorkbook } from "@/server/exports/wip-sheet";
import { logger } from "@/server/logger";
import { can } from "@/server/policy";
import { LIMITS, rateLimit } from "@/server/rate-limit";
import { metaFromHeaders } from "@/server/request";
import { listWip } from "@/server/services/wip";

const querySchema = z.object({
  format: z.enum(["xlsx", "csv"]),
  /** The screen's search and remark filter; both empty means every row. */
  q: z.string().max(200).default(""),
  remark: z.enum([...WIP_REMARK_VALUES, "ALL"]).default("ALL"),
});

const TYPES = { xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", csv: "text/csv; charset=utf-8" } as const;

/** The WIP rows someone can see (all of them, or the screen's filter) as .xlsx or .csv. */
export async function GET(req: Request) {
  const user = await getApiUser();
  if (!user) return Response.json({ error: "Please sign in again." }, { status: 401 });
  if (!can(user, "view", { type: "wip" }) || !can(user, "export", { type: "wip" })) return Response.json({ error: "Not found" }, { status: 404 });
  const parsed = querySchema.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!parsed.success) return Response.json({ error: "Choose Excel or CSV." }, { status: 400 });
  const limit = await rateLimit(`export:${user.id}`, LIMITS.exportPerUser.limit, LIMITS.exportPerUser.windowSec);
  if (!limit.ok) return Response.json({ error: "Too many exports at once. Try again in a few minutes." }, { status: 429, headers: { "retry-after": String(limit.retryAfterSec) } });

  const { format, remark } = parsed.data;
  const q = parsed.data.q.trim();
  const filtered = Boolean(q) || remark !== "ALL";
  try {
    const all = await listWip(user);
    const rows = filtered ? all.filter((r) => wipMatches(r, q, remark)) : all;
    const scope = filtered
      ? `Filtered: ${[q && `search “${q}”`, remark !== "ALL" && `remark ${WIP_REMARK[remark].label}`].filter(Boolean).join(", ")} (${rows.length} of ${all.length})`
      : `All ${all.length} rows ${user.role === "OWNER" || all.length === 0 ? "" : "you can see"}`.trim();
    const bytes = format === "xlsx" ? await wipWorkbook(rows, { by: user.name, at: formatDateTime(new Date()), scope }) : Buffer.from(wipCsv(rows), "utf8");
    await writeAudit(db, {
      actor: user,
      module: "WIP",
      action: "export",
      text: `${user.name} exported ${rows.length} WIP row${rows.length === 1 ? "" : "s"}${filtered ? " (filtered)" : ""} as ${format.toUpperCase()}`,
      entityType: "WipExport",
      entityId: isoDateIST(),
      meta: metaFromHeaders(req.headers),
      visibility: "PRIVATE",
    });
    return new Response(new Uint8Array(bytes), {
      headers: {
        "content-type": TYPES[format],
        "content-disposition": `attachment; filename="Pat-Michaels-WIP-${isoDateIST()}${filtered ? "-filtered" : ""}.${format}"`,
        "cache-control": "private, no-store",
      },
    });
  } catch (err) {
    logger.error({ err: (err as Error).message, format }, "WIP export failed");
    return Response.json({ error: "The export could not be generated. Try again shortly." }, { status: 503 });
  }
}
