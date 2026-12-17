import "server-only";
import ExcelJS from "exceljs";
import { WIP_REMARKS } from "@/lib/constants";
import { toCsv } from "@/lib/csv";
import { isoToDate } from "@/lib/dates";
import { safeCellText } from "@/lib/finance";
import { LANDLORD_TYPE_LABEL, PRICING_BASIS_LABEL } from "@/lib/wip";
import { MAX_IMPORT_ROWS, SAMPLE_PREFIX, sheetCellsOf, WIP_COLUMNS, type WipColumnKey } from "@/lib/wip-sheet";
import type { WipRowDto } from "../services/wip";

/** Indian digit grouping (12,36,640.00), as in the finance export. */
const INR = "[>=10000000]##\\,##\\,##\\,##0.00;[>=100000]##\\,##\\,##0.00;##,##0.00";
const COUNT = "[>=10000000]##\\,##\\,##\\,##0;[>=100000]##\\,##\\,##0;##,##0";
const DATE = "dd mmm yyyy";
const NAVY = "FF023E7D";
const MUTED = "FF55555A";

type Cell = string | number | Date | null;
const safe = (v: Cell) => (typeof v === "string" ? safeCellText(v) : v);

/** Column widths and number formats, by import column (the export adds Sl. No., monthly rent and fees). */
const LOOK: Record<WipColumnKey, { width: number; numFmt?: string }> = {
  tenantName: { width: 30 },
  pricingBasis: { width: 14 },
  areaSqft: { width: 13, numFmt: COUNT },
  seats: { width: 9, numFmt: COUNT },
  rate: { width: 13, numFmt: INR },
  building: { width: 24 },
  location: { width: 24 },
  landlordType: { width: 19 },
  landlordName: { width: 26 },
  primaryBrokers: { width: 28 },
  secondaryBrokers: { width: 28 },
  closureDate: { width: 17, numFmt: DATE },
  remark: { width: 19 },
};

function styleHeader(row: ExcelJS.Row) {
  row.font = { bold: true, color: { argb: "FFFFFFFF" } };
  row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: NAVY } };
  row.height = 22;
  row.alignment = { vertical: "middle" };
}

const EXPORT_COLUMNS: { header: string; width: number; numFmt?: string; of: (r: WipRowDto) => Cell }[] = [
  { header: "Sl. No.", width: 8, of: (r) => r.sl },
  ...WIP_COLUMNS.flatMap((c) => {
    const col = { header: c.header, ...LOOK[c.key], of: (r: WipRowDto): Cell => cellsOf(r)[c.key] };
    // Monthly rent and estimated fees follow the rate, as on screen.
    if (c.key !== "rate") return [col];
    return [
      { ...col, of: (r: WipRowDto) => r.ratePaise / 100 },
      { header: "Monthly Rent (₹)", width: 17, numFmt: INR, of: (r: WipRowDto) => r.monthlyRentPaise / 100 },
      { header: "Estimated Fees (₹)", width: 18, numFmt: INR, of: (r: WipRowDto) => r.estFeesPaise / 100 },
    ];
  }),
];

function cellsOf(r: WipRowDto): Record<WipColumnKey, Cell> {
  const cells: Record<WipColumnKey, Cell> = sheetCellsOf({ ...r, primary: r.primary.map((b) => b.name), secondary: r.secondary.map((b) => b.name) });
  return { ...cells, closureDate: isoToDate(r.closureDate) };
}

/** WIP rows as an .xlsx workbook: the rows on a "WIP" sheet (which imports back as it is), and an "About" sheet. */
export async function wipWorkbook(rows: WipRowDto[], about: { by: string; at: string; scope: string }): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Pat Michaels OS";
  wb.created = new Date();
  wb.title = "WIP";
  const ws = wb.addWorksheet("WIP", { views: [{ state: "frozen", ySplit: 1, xSplit: 2 }] });
  ws.columns = EXPORT_COLUMNS.map((c) => ({ header: c.header, width: c.width, style: c.numFmt ? { numFmt: c.numFmt } : {} }));
  styleHeader(ws.getRow(1));
  for (const r of rows) ws.addRow(EXPORT_COLUMNS.map((c) => safe(c.of(r))));
  if (rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1 + rows.length, column: EXPORT_COLUMNS.length } };

  const info = wb.addWorksheet("About");
  info.columns = [{ width: 22 }, { width: 60 }];
  info.addRow(["WIP export"]).font = { bold: true, size: 14 };
  for (const [k, v] of [
    ["Rows", String(rows.length)],
    ["Which rows", about.scope],
    ["Generated", about.at],
    ["By", about.by],
    ["Importing it back", "The WIP sheet can be imported as it is. Rows already in WIP are skipped as duplicates."],
  ]) info.addRow([k, safeCellText(v!)]).getCell(1).font = { color: { argb: MUTED } };
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** WIP rows as CSV (dates as YYYY-MM-DD, amounts in rupees without grouping), in the same columns as the workbook. */
export function wipCsv(rows: WipRowDto[]): string {
  const iso = (v: Cell) => (v instanceof Date ? v.toISOString().slice(0, 10) : (v ?? ""));
  return toCsv([EXPORT_COLUMNS.map((c) => c.header), ...rows.map((r) => EXPORT_COLUMNS.map((c) => iso(c.of(r))))]);
}

/** The template's example rows, marked so an import refuses them until they're deleted. */
function sampleRows(me: string, closureDate: string): Record<WipColumnKey, string | number | null>[] {
  return [
    sheetCellsOf({
      tenantName: `${SAMPLE_PREFIX} – Zeta Fintech (delete this row)`,
      pricingBasis: "PER_SQFT",
      areaSqft: 12500,
      seats: null,
      ratePaise: 92_00,
      building: "RMZ Ecospace",
      location: "Bellandur, ORR",
      landlordType: "LANDLORD",
      landlordName: "RMZ Corp",
      primary: [me],
      secondary: ["Ramesh (CBRE)"],
      closureDate,
      remark: "NEGOTIATIONS",
    }),
    sheetCellsOf({
      tenantName: `${SAMPLE_PREFIX} – Brightpath Edu (delete this row)`,
      pricingBasis: "PER_SEAT",
      areaSqft: null,
      seats: 120,
      ratePaise: 9_500_00,
      building: "Galaxy Tower",
      location: "Residency Road",
      landlordType: "OPERATOR",
      landlordName: "WeWork",
      primary: [me],
      secondary: [],
      closureDate,
      remark: "VISITS",
    }),
  ];
}

/** Dropdowns on the template's columns that take a fixed list of values. */
const LISTS: Partial<Record<WipColumnKey, string[]>> = {
  pricingBasis: Object.values(PRICING_BASIS_LABEL),
  landlordType: Object.values(LANDLORD_TYPE_LABEL),
  remark: WIP_REMARKS.map((r) => r.label),
};

/**
 * The import template as .xlsx: a "WIP" sheet with the headings, two example rows and dropdowns, and a
 * "How to fill" sheet explaining each column. `team` lists the names brokers can be given as.
 */
export async function wipTemplateWorkbook(me: string, team: string[], closureDate: string): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Pat Michaels OS";
  wb.created = new Date();
  wb.title = "WIP import template";
  const ws = wb.addWorksheet("WIP", { views: [{ state: "frozen", ySplit: 1 }] });
  ws.columns = WIP_COLUMNS.map((c) => ({ header: c.header, width: LOOK[c.key].width, style: LOOK[c.key].numFmt ? { numFmt: LOOK[c.key].numFmt } : {} }));
  styleHeader(ws.getRow(1));
  for (const sample of sampleRows(me, closureDate)) {
    const row = ws.addRow(WIP_COLUMNS.map((c) => (c.key === "closureDate" ? isoToDate(String(sample.closureDate)) : safe(sample[c.key]))));
    row.font = { italic: true, color: { argb: MUTED } };
  }
  const last = MAX_IMPORT_ROWS + 1;
  const validations = (ws as unknown as { dataValidations: { add(range: string, v: ExcelJS.DataValidation): void } }).dataValidations;
  WIP_COLUMNS.forEach((c, i) => {
    const values = LISTS[c.key];
    const col = ws.getColumn(i + 1).letter;
    if (values) {
      validations.add(`${col}2:${col}${last}`, {
        type: "list",
        allowBlank: true,
        formulae: [`"${values.join(",")}"`],
        showErrorMessage: true,
        errorTitle: c.header,
        error: `Choose one of: ${values.join(", ")}`,
      });
    }
    if (c.key === "closureDate") {
      validations.add(`${col}2:${col}${last}`, {
        type: "date",
        operator: "greaterThan",
        allowBlank: true,
        formulae: [new Date(Date.UTC(2000, 0, 1))],
        showErrorMessage: true,
        errorTitle: c.header,
        error: "Enter a date, e.g. 31-01-2027",
      });
    }
  });

  const help = wb.addWorksheet("How to fill");
  help.columns = [{ width: 26 }, { width: 11 }, { width: 80 }];
  help.addRow(["WIP import template"]).font = { bold: true, size: 14 };
  help.addRow(["Fill the WIP sheet, one tenant / lead per row, then import it from WIP → Import."]);
  help.addRow([]);
  styleHeader(help.addRow(["Column", "Required", "What to enter"]));
  for (const c of WIP_COLUMNS) help.addRow([c.header, c.required ? "Yes" : "", c.help]);
  help.addRow([]);
  for (const line of [
    "Keep the heading row as it is. Columns can be in any order; extra columns are skipped.",
    `Delete the example rows (their tenant names start with “${SAMPLE_PREFIX}”).`,
    `Up to ${MAX_IMPORT_ROWS.toLocaleString("en-IN")} rows per file. Estimated fees are worked out for you: one month's rent.`,
    "A row with the same tenant, building and location as one already in WIP, or as an earlier row, is skipped.",
    "Before anything is added you see which rows are ready and what's wrong with the rest.",
  ]) help.addRow([`• ${line}`]);
  if (team.length) {
    help.addRow([]);
    help.addRow(["Team members (for the broker columns)"]).font = { bold: true };
    for (const name of team) help.addRow([safeCellText(name)]);
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** The import template as CSV: the headings and two example rows. */
export function wipTemplateCsv(me: string, closureDate: string): string {
  return toCsv([WIP_COLUMNS.map((c) => c.header), ...sampleRows(me, closureDate).map((s) => WIP_COLUMNS.map((c) => s[c.key] ?? ""))]);
}
