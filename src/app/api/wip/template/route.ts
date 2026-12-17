import { isoDateIST } from "@/lib/dates";
import { getApiUser } from "@/server/auth/session";
import { wipTemplateCsv, wipTemplateWorkbook } from "@/server/exports/wip-sheet";
import { logger } from "@/server/logger";
import { can } from "@/server/policy";
import { activeUserOptions } from "@/server/services/wip";

/** The last day of next month, as on a new WIP row: the example rows' closure date. */
function nextMonthEnd(today: string): string {
  const [y, m] = today.split("-").map(Number);
  return new Date(Date.UTC(y!, m! + 1, 0)).toISOString().slice(0, 10);
}

/** The WIP import template: ?format=xlsx (with dropdowns and a "How to fill" sheet) or ?format=csv. */
export async function GET(req: Request) {
  const user = await getApiUser();
  if (!user) return Response.json({ error: "Please sign in again." }, { status: 401 });
  if (!can(user, "create", { type: "wip" })) return Response.json({ error: "Not found" }, { status: 404 });
  const format = new URL(req.url).searchParams.get("format");
  if (format !== "xlsx" && format !== "csv") return Response.json({ error: "Choose Excel or CSV." }, { status: 400 });
  const closure = nextMonthEnd(isoDateIST());
  try {
    const bytes =
      format === "xlsx"
        ? await wipTemplateWorkbook(
            user.name,
            (await activeUserOptions()).map((u) => u.name),
            closure,
          )
        : Buffer.from(wipTemplateCsv(user.name, closure), "utf8");
    return new Response(new Uint8Array(bytes), {
      headers: {
        "content-type": format === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="WIP-import-template.${format}"`,
        "cache-control": "private, no-store",
      },
    });
  } catch (err) {
    logger.error({ err: (err as Error).message, format }, "WIP template failed");
    return Response.json({ error: "The template could not be generated. Try again shortly." }, { status: 503 });
  }
}
