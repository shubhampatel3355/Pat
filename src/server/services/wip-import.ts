import "server-only";
import ExcelJS from "exceljs";
import { parseCsv } from "@/lib/csv";
import { formatCompactINR } from "@/lib/money";
import { checkWipSheet, duplicateKey, MAX_IMPORT_BYTES, type SheetRow, type SheetValue, type WipImportContext, type WipImportReport } from "@/lib/wip-sheet";
import { writeAudit } from "../audit";
import { db, type Tx } from "../db";
import { has, type SessionUser } from "../policy";
import { wipScope } from "../policy/scopes";
import type { RequestMeta } from "../request";
import { notify } from "./notify";
import { brokerRows, brokerUserIds, leadData, leadInclude } from "./wip";

export { MAX_IMPORT_BYTES };

/** A file the import can't read; the message is shown as it is. */
export class ImportFileError extends Error {}

/** Excel cell values (formulas, rich text, links) as plain values. */
function plain(v: ExcelJS.CellValue): SheetValue {
  if (v === null || v === undefined) return null;
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean" || v instanceof Date) return v;
  if ("result" in v) return v.result === undefined || (typeof v.result === "object" && !(v.result instanceof Date)) ? null : v.result;
  if ("richText" in v) return v.richText.map((t) => t.text).join("");
  if ("hyperlink" in v) return typeof v.text === "string" ? v.text : null;
  return null;
}

/**
 * What the zip's own directory says it holds once unpacked (an .xlsx is a zip), so a small file that would
 * unpack to gigabytes is refused before it is opened. Null when the directory can't be read.
 */
function unpackedSize(bytes: Uint8Array): number | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The end-of-central-directory record sits in the last 22 bytes plus an optional comment of up to 64 KB.
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at--) {
    if (view.getUint32(at, true) !== 0x06054b50) continue;
    const entries = view.getUint16(at + 10, true);
    let p = view.getUint32(at + 16, true);
    let total = 0;
    for (let i = 0; i < entries; i++) {
      if (p + 46 > bytes.length || view.getUint32(p, true) !== 0x02014b50) return null;
      const size = view.getUint32(p + 24, true);
      if (size === 0xffffffff) return Number.POSITIVE_INFINITY;
      total += size;
      p += 46 + view.getUint16(p + 28, true) + view.getUint16(p + 30, true) + view.getUint16(p + 32, true);
    }
    return total;
  }
  return null;
}

const MAX_UNPACKED_BYTES = 60 * 1024 * 1024;

async function readXlsx(bytes: Uint8Array): Promise<SheetRow[]> {
  const size = unpackedSize(bytes);
  if (size === null) throw new ImportFileError("The Excel file could not be read. Open it, save it again as .xlsx, and retry.");
  if (size > MAX_UNPACKED_BYTES) throw new ImportFileError("The Excel file is too large to import. Split it into smaller files.");
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(bytes.slice().buffer);
  } catch {
    throw new ImportFileError("The Excel file could not be read. Open it, save it again as .xlsx, and retry.");
  }
  // The template's data sheet is "WIP"; otherwise the first visible sheet.
  const ws = wb.getWorksheet("WIP") ?? wb.worksheets.find((w) => w.state === "visible");
  if (!ws) throw new ImportFileError("The Excel file has no sheets.");
  const rows: SheetRow[] = [];
  ws.eachRow((row, line) => {
    const values = row.values as ExcelJS.CellValue[];
    // Array.from turns the gaps exceljs leaves for empty cells into nulls.
    rows.push({ line, cells: Array.from(values.slice(1), (v) => plain(v)) });
  });
  return rows;
}

/** CSV saved by Excel is UTF-8 ("CSV UTF-8") or, from older versions, the Windows code page. */
function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** The rows of an uploaded .xlsx or .csv file. */
export async function readSheet(bytes: Uint8Array, fileName: string): Promise<SheetRow[]> {
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  // .xlsx files are zip archives ("PK"); look at the bytes, not just the name.
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return readXlsx(bytes);
  if (ext === "xls") throw new ImportFileError("Older Excel files (.xls) can't be read. Save it as .xlsx or .csv and try again.");
  if (ext !== "csv" && ext !== "txt") throw new ImportFileError("Choose a .csv or .xlsx file.");
  if (bytes.includes(0)) throw new ImportFileError("That doesn't look like a CSV file. Save it as .csv or .xlsx and try again.");
  return parseCsv(decodeText(bytes)).map((cells, i) => ({ line: i + 1, cells }));
}

/** The team (to match brokers) and the rows the importer can already see in WIP (to catch duplicates). */
async function importContext(tx: Tx | typeof db, user: SessionUser): Promise<WipImportContext> {
  const [team, leads] = await Promise.all([
    tx.user.findMany({ where: { active: true, deletedAt: null }, orderBy: { name: "asc" }, select: { id: true, name: true, email: true } }),
    tx.lead.findMany({ where: wipScope(user), orderBy: { serial: "asc" }, select: { tenantName: true, building: true, location: true } }),
  ]);
  const existing = new Map<string, number>();
  leads.forEach((l, i) => {
    const key = duplicateKey(l.tenantName, l.building, l.location);
    if (!existing.has(key)) existing.set(key, i + 1);
  });
  return { team, me: { id: user.id, name: user.name }, mustIncludeMe: !has(user, "wip.edit_all"), existing };
}

/** What would happen: the rows that can go in, and what's wrong with the rest. Nothing is saved. */
export async function checkWipImport(user: SessionUser, fileName: string, rows: SheetRow[]): Promise<WipImportReport> {
  return checkWipSheet(fileName, rows, await importContext(db, user)).report;
}

export interface WipImportResult {
  imported: number;
  ids: string[];
  /** Checked again at the moment of import: rows that became duplicates in the meantime are skipped. */
  report: WipImportReport;
}

/**
 * Adds every row that passes the checks, in one transaction, and skips the rest. Imports run one at a time (an
 * advisory lock), so the same file sent twice can't add its rows twice. Each row gets the same audit entry as one
 * added by hand; the brokers get one in-app note for the whole import rather than one per row.
 */
export async function importWip(user: SessionUser, fileName: string, rows: SheetRow[], meta: RequestMeta): Promise<WipImportResult> {
  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('pm-wip-import'))`;
      const { report, leads } = checkWipSheet(fileName, rows, await importContext(tx, user));
      const ids: string[] = [];
      const perBroker = new Map<string, number>();
      let feesPaise = 0;
      for (const { data } of leads) {
        const created = await tx.lead.create({
          data: { ...leadData(data), remark: data.remark, createdById: user.id, brokers: { create: brokerRows(data) } },
          include: leadInclude,
        });
        ids.push(created.id);
        feesPaise += Number(created.estFeesPaise);
        for (const id of brokerUserIds(created)) perBroker.set(id, (perBroker.get(id) ?? 0) + 1);
        await writeAudit(tx, {
          actor: user,
          module: "WIP",
          action: "create",
          text: `${user.name} imported ${created.tenantName} into WIP from ${fileName}`,
          entityType: "Lead",
          entityId: created.id,
          after: created,
          meta,
          visibility: "RESTRICTED",
          subjectUserIds: brokerUserIds(created),
        });
      }
      if (ids.length) {
        await writeAudit(tx, {
          actor: user,
          module: "WIP",
          action: "create",
          text: `${user.name} imported ${ids.length} WIP row${ids.length === 1 ? "" : "s"} (${formatCompactINR(feesPaise)} estimated fees) from ${fileName}`,
          entityType: "LeadImport",
          entityId: ids[0]!,
          meta,
          visibility: "RESTRICTED",
          subjectUserIds: [...perBroker.keys()],
          feed: true,
        });
        for (const [brokerId, n] of perBroker) {
          await notify(tx, [brokerId], { kind: "wip", text: `${user.name} imported ${n} WIP row${n === 1 ? "" : "s"} with you as a broker`, href: "/wip" }, user.id);
        }
      }
      return { imported: ids.length, ids, report };
    },
    { maxWait: 15_000, timeout: 120_000 },
  );
}
