/**
 * WIP spreadsheets: the columns an import reads (and the template and export write), and how one row of a CSV or
 * Excel file becomes a WIP row, with a plain-English problem for anything missing, invalid or already there.
 * Pure: the server reads the file and supplies the team list and the rows already in WIP.
 */
import type { z } from "zod";
import type { LandlordType, PricingBasis, WipRemark } from "@/generated/prisma/enums";
import { WIP_REMARKS } from "./constants";
import { parseRupeesToPaise } from "./money";
import { leadInputSchema } from "./schemas/wip";
import { estimatedFeesPaise, LANDLORD_TYPE_LABEL, PRICING_BASIS_LABEL } from "./wip";

/** A cell as read from a file: text from CSV; numbers, dates and booleans too from Excel. */
export type SheetValue = string | number | boolean | Date | null;
/** A spreadsheet row with its row number as the spreadsheet shows it (the header is usually row 1). */
export interface SheetRow {
  line: number;
  cells: SheetValue[];
}

export const MAX_IMPORT_ROWS = 1000;
/** The largest file an import accepts (the browser checks too, before uploading). */
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
/**
 * What the import says when the server failed rather than the file (the database can't be reached, say), so that
 * nobody edits a good file. Every problem with the file itself has its own message.
 */
export const IMPORT_SERVER_PROBLEM = {
  check: "The file could not be checked because of a problem on our side, not with your file. Try again shortly.",
  import: "The import could not be completed because of a problem on our side, not with your file. Nothing was added. Try again shortly.",
} as const;
/** Tenant names in the template's example rows start with this; such rows are refused until deleted. */
export const SAMPLE_PREFIX = "SAMPLE ROW";

export type WipColumnKey =
  | "tenantName"
  | "pricingBasis"
  | "areaSqft"
  | "seats"
  | "rate"
  | "building"
  | "location"
  | "landlordType"
  | "landlordName"
  | "primaryBrokers"
  | "secondaryBrokers"
  | "closureDate"
  | "remark";

export interface WipColumn {
  key: WipColumnKey;
  header: string;
  /** Other headings accepted for this column (compared without case, spaces or punctuation). */
  aliases: string[];
  required: boolean;
  /** For the template's "How to fill" sheet and the import drawer. */
  help: string;
}

export const WIP_COLUMNS: WipColumn[] = [
  { key: "tenantName", header: "Tenant Name", aliases: ["Tenant", "Tenant / Lead", "Lead"], required: true, help: "The tenant or lead." },
  { key: "pricingBasis", header: "Pricing Basis", aliases: ["Basis"], required: true, help: "Per sq ft, Per seat or Lumpsum." },
  { key: "areaSqft", header: "Area (sq ft)", aliases: ["Area", "Area sq ft", "Sq ft"], required: false, help: "Whole number. Needed when the pricing basis is Per sq ft." },
  { key: "seats", header: "Seats", aliases: ["No. of seats", "Seat count"], required: false, help: "Whole number. Needed when the pricing basis is Per seat." },
  {
    key: "rate",
    header: "Rate (₹)",
    aliases: ["Rate", "Rent", "Price", "Price / Rent", "Price/Rent", "Rent (₹)"],
    required: true,
    help: "In rupees: the rent per sq ft, the rent per seat, or the lumpsum amount.",
  },
  { key: "building", header: "Building", aliases: [], required: false, help: "Optional." },
  { key: "location", header: "Location", aliases: ["Locality"], required: true, help: "e.g. Bellandur, ORR." },
  { key: "landlordType", header: "Landlord / Operator", aliases: ["Landlord or Operator"], required: false, help: "Landlord or Operator. Blank means Landlord." },
  { key: "landlordName", header: "Landlord / Operator Name", aliases: ["Landlord name", "Operator name"], required: false, help: "Optional." },
  {
    key: "primaryBrokers",
    header: "Primary Brokers",
    aliases: ["Primary Broker"],
    required: false,
    help: "Team members' names or work emails, separated by semicolons. Blank means you.",
  },
  {
    key: "secondaryBrokers",
    header: "Secondary Brokers",
    aliases: ["Secondary Broker"],
    required: false,
    help: "Team members, or outside brokers by name, separated by semicolons. Optional.",
  },
  {
    key: "closureDate",
    header: "Est. Closure Date",
    aliases: ["Estimated Closure Date", "Closure Date", "Est Closure"],
    required: true,
    help: "A date such as 31-01-2027 or 2027-01-31 (day first).",
  },
  { key: "remark", header: "Remark", aliases: ["Stage", "Status"], required: false, help: `${WIP_REMARKS.map((r) => r.label).join(", ")}. Blank means Visits.` },
];

/** Columns an export adds that an import works out for itself, so they're skipped without a mention. */
export const EXPORT_ONLY_HEADERS = ["Sl. No.", "Monthly Rent (₹)", "Estimated Fees (₹)"];

const HEADER: Record<WipColumnKey, string> = Object.fromEntries(WIP_COLUMNS.map((c) => [c.key, c.header])) as Record<WipColumnKey, string>;

/** Lower case, letters and digits only: "Area (sq ft)" and "area sqft" compare equal. */
const squash = (s: string) =>
  s
    .toLowerCase()
    .replace(/₹|\brs\b\.?/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "");

/** The key two rows share when they're the same mandate: tenant, building and location, ignoring case and punctuation. */
export function duplicateKey(tenantName: string, building: string | null | undefined, location: string): string {
  const words = (s: string | null | undefined) =>
    (s ?? "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  return `${words(tenantName)}|${words(building)}|${words(location)}`;
}

/** A cell as one line of text. The apostrophe exports put before formula-like text is taken off again. */
export function cellText(v: SheetValue): string {
  if (v === null) return "";
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? "" : v.toISOString().slice(0, 10);
  const s = String(v).replace(/\s+/g, " ").trim();
  return /^'[=+\-@]/.test(s) ? s.slice(1) : s;
}

const BASIS: Record<string, PricingBasis> = {
  persqft: "PER_SQFT",
  sqft: "PER_SQFT",
  psf: "PER_SQFT",
  persquarefoot: "PER_SQFT",
  persquarefeet: "PER_SQFT",
  perseat: "PER_SEAT",
  seat: "PER_SEAT",
  seats: "PER_SEAT",
  lumpsum: "LUMPSUM",
  fixed: "LUMPSUM",
};
const LANDLORD: Record<string, LandlordType> = { landlord: "LANDLORD", operator: "OPERATOR" };
const REMARK: Record<string, WipRemark> = Object.fromEntries(WIP_REMARKS.flatMap((r) => [[squash(r.label), r.value], [squash(r.value), r.value]]));
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** A whole number above zero ("10,000", "10000 sq ft", 120), null when blank, "bad" otherwise. */
export function sheetCount(v: SheetValue): number | null | "bad" {
  if (typeof v === "number") return Number.isInteger(v) && v > 0 ? v : "bad";
  const s = cellText(v)
    .toLowerCase()
    .replace(/sq\.?\s*ft\.?|sqft|seats?|[,\s]/g, "");
  if (!s) return null;
  return /^\d+$/.test(s) && Number(s) > 0 ? Number(s) : "bad";
}

/** Rupees to paise ("₹ 8,000", "85.5", 8000, "₹ 8,000 / seat"), null when blank, "bad" otherwise. */
export function sheetRupees(v: SheetValue): number | null | "bad" {
  if (typeof v === "number") return Number.isFinite(v) && v > 0 ? Math.round(v * 100) : "bad";
  const s = cellText(v).replace(/\/.*$/, "").trim();
  if (!s) return null;
  const paise = parseRupeesToPaise(s);
  return paise && paise > 0 ? paise : "bad";
}

/**
 * A calendar date as "YYYY-MM-DD": an Excel date or date number, "2027-01-31", "31-01-2027", "31/01/27" (day first,
 * as in India), "31 Jan 2027". Null when blank, "bad" otherwise.
 */
export function sheetDate(v: SheetValue): string | null | "bad" {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? "bad" : v.toISOString().slice(0, 10);
  if (typeof v === "number") {
    // An Excel date serial (days since 30 Dec 1899) in a cell that isn't formatted as a date.
    if (!Number.isInteger(v) || v < 36526 || v > 73051) return "bad";
    return new Date(Math.round((v - 25569) * 86_400_000)).toISOString().slice(0, 10);
  }
  // A time after the date ("2027-01-31 00:00:00", "2027-01-31T00:00") is dropped.
  const s = cellText(v)
    .toLowerCase()
    .replace(/[t\s]\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?(z|[+-]\d{2}:?\d{2})?$/, "");
  if (!s) return null;
  let y: number, m: number, d: number;
  let match: RegExpExecArray | null;
  if ((match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s))) [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else if ((match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(s))) [d, m, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else if ((match = /^(\d{1,2})[-\s/.]+([a-z]{3,9})[-\s/.,]+(\d{2}|\d{4})$/.exec(s))) {
    const month = MONTHS.indexOf(match[2]!.slice(0, 3));
    if (month < 0) return "bad";
    [d, m, y] = [Number(match[1]), month + 1, Number(match[3])];
  } else return "bad";
  if (y < 100) y += 2000;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (y < 2000 || y > 2100 || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return "bad";
  return date.toISOString().slice(0, 10);
}

/** Names or emails in one cell, split on semicolons, commas or line breaks. */
const people = (v: SheetValue) =>
  String(v ?? "")
    .split(/[;,\n]+/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean);

export interface TeamMember {
  id: string;
  name: string;
  email: string;
}

type Found = { user: TeamMember } | { many: number } | null;

function findMember(token: string, team: TeamMember[]): Found {
  const t = token.toLowerCase();
  const hits = t.includes("@") ? team.filter((u) => u.email.toLowerCase() === t) : team.filter((u) => u.name.replace(/\s+/g, " ").trim().toLowerCase() === t);
  if (hits.length === 1) return { user: hits[0]! };
  return hits.length ? { many: hits.length } : null;
}

export type LeadData = z.output<typeof leadInputSchema>;

export interface WipImportContext {
  team: TeamMember[];
  me: { id: string; name: string };
  /** People who can't edit every WIP row may only import rows they're a broker on. */
  mustIncludeMe: boolean;
  /** Rows already in WIP that the importer can see: duplicate key → Sl. No. */
  existing: Map<string, number>;
}

export interface WipImportReady {
  line: number;
  tenantName: string;
  place: string;
  feesPaise: number;
  remark: WipRemark;
  brokers: string;
  notes: string[];
}

export interface WipImportProblem {
  line: number;
  tenantName: string;
  messages: string[];
}

export interface WipImportReport {
  fileName: string;
  /** Problems with the file as a whole (no rows, missing columns, too many rows): nothing can be imported. */
  fileProblems: string[];
  /** Headings that aren't WIP columns, so their cells are skipped. */
  ignoredColumns: string[];
  /** Rows with something in them (blank rows are skipped). */
  total: number;
  ready: WipImportReady[];
  problems: WipImportProblem[];
}

const FIELD_COLUMN: Record<string, string> = {
  tenantName: HEADER.tenantName,
  landlordType: HEADER.landlordType,
  landlordName: HEADER.landlordName,
  pricingBasis: HEADER.pricingBasis,
  areaSqft: HEADER.areaSqft,
  seats: HEADER.seats,
  ratePaise: HEADER.rate,
  building: HEADER.building,
  location: HEADER.location,
  primaryBrokerIds: HEADER.primaryBrokers,
  secondaryBrokers: HEADER.secondaryBrokers,
  closureDate: HEADER.closureDate,
  remark: HEADER.remark,
};

/** Which column holds what: the first heading row's cells matched to WIP columns. */
function mapHeader(cells: SheetValue[]) {
  const index = new Map<WipColumnKey, number>();
  const ignored: string[] = [];
  const known = new Map<string, WipColumnKey>();
  for (const c of WIP_COLUMNS) for (const name of [c.header, ...c.aliases]) known.set(squash(name), c.key);
  const exportOnly = new Set(EXPORT_ONLY_HEADERS.map(squash));
  cells.forEach((cell, i) => {
    const heading = cellText(cell);
    if (!heading) return;
    const key = known.get(squash(heading));
    if (key && !index.has(key)) index.set(key, i);
    else if (!key && !exportOnly.has(squash(heading))) ignored.push(heading);
  });
  return { index, ignored };
}

/**
 * Reads the rows of a WIP sheet: the first row with anything in it is the heading row, then one WIP row per line.
 * Returns what can be imported, what can't and why, and the data for the rows that can.
 */
export function checkWipSheet(fileName: string, rows: SheetRow[], ctx: WipImportContext): { report: WipImportReport; leads: { line: number; data: LeadData }[] } {
  const report: WipImportReport = { fileName, fileProblems: [], ignoredColumns: [], total: 0, ready: [], problems: [] };
  const leads: { line: number; data: LeadData }[] = [];
  const headerAt = rows.findIndex((r) => r.cells.some((c) => cellText(c)));
  if (headerAt < 0) {
    report.fileProblems.push("The file is empty. Add a heading row and at least one WIP row.");
    return { report, leads };
  }
  const { index, ignored } = mapHeader(rows[headerAt]!.cells);
  report.ignoredColumns = ignored;
  const missing = WIP_COLUMNS.filter((c) => c.required && !index.has(c.key)).map((c) => c.header);
  if (missing.length) {
    report.fileProblems.push(`The file has no ${missing.join(", ")} column${missing.length === 1 ? "" : "s"}. Download the template to see the headings.`);
    return { report, leads };
  }
  const data = rows.slice(headerAt + 1).filter((r) => [...index.values()].some((i) => cellText(r.cells[i] ?? null)));
  report.total = data.length;
  if (!data.length) report.fileProblems.push("The file has headings but no WIP rows under them.");
  if (data.length > MAX_IMPORT_ROWS) report.fileProblems.push(`The file has ${data.length.toLocaleString("en-IN")} rows. Import at most ${MAX_IMPORT_ROWS.toLocaleString("en-IN")} at a time.`);
  if (report.fileProblems.length) return { report, leads };

  const seen = new Map<string, number>();
  for (const row of data) {
    const cell = (key: WipColumnKey): SheetValue => {
      const i = index.get(key);
      return i === undefined ? null : (row.cells[i] ?? null);
    };
    const problems: string[] = [];
    const notes: string[] = [];
    const missingCell = (key: WipColumnKey) => problems.push(`${HEADER[key]} is missing`);

    const tenantName = cellText(cell("tenantName"));
    if (!tenantName) missingCell("tenantName");
    if (tenantName.toUpperCase().startsWith(SAMPLE_PREFIX)) {
      report.problems.push({ line: row.line, tenantName, messages: ["This is a sample row from the template. Delete it before importing."] });
      continue;
    }

    const basisText = cellText(cell("pricingBasis"));
    const pricingBasis = BASIS[squash(basisText)];
    if (!basisText) missingCell("pricingBasis");
    else if (!pricingBasis) problems.push(`${HEADER.pricingBasis} must be Per sq ft, Per seat or Lumpsum (it says “${basisText}”)`);

    const area = sheetCount(cell("areaSqft"));
    const seats = sheetCount(cell("seats"));
    if (pricingBasis === "PER_SQFT") {
      if (area === null) problems.push(`${HEADER.areaSqft} is missing: a Per sq ft row needs the area`);
      else if (area === "bad") problems.push(`${HEADER.areaSqft} must be a whole number above 0`);
    }
    if (pricingBasis === "PER_SEAT") {
      if (seats === null) problems.push(`${HEADER.seats} is missing: a Per seat row needs the number of seats`);
      else if (seats === "bad") problems.push(`${HEADER.seats} must be a whole number above 0`);
    }

    const ratePaise = sheetRupees(cell("rate"));
    if (ratePaise === null) missingCell("rate");
    else if (ratePaise === "bad") problems.push(`${HEADER.rate} must be an amount in rupees above 0`);

    const location = cellText(cell("location"));
    if (!location) missingCell("location");
    const building = cellText(cell("building"));

    const landlordText = cellText(cell("landlordType"));
    const landlordType = landlordText ? LANDLORD[squash(landlordText)] : "LANDLORD";
    if (!landlordType) problems.push(`${HEADER.landlordType} must be Landlord or Operator (it says “${landlordText}”)`);

    const closureDate = sheetDate(cell("closureDate"));
    if (closureDate === null) missingCell("closureDate");
    else if (closureDate === "bad") problems.push(`${HEADER.closureDate} isn't a date we can read (it says “${cellText(cell("closureDate"))}”). Use 31-01-2027 or 2027-01-31`);

    const remarkText = cellText(cell("remark"));
    const remark = remarkText ? REMARK[squash(remarkText)] : "VISITS";
    if (!remark) problems.push(`${HEADER.remark} must be one of ${WIP_REMARKS.map((r) => r.label).join(", ")} (it says “${remarkText}”)`);

    // Brokers: primaries are team members (blank means the importer); secondaries may be outside brokers.
    const primaryBrokerIds: string[] = [];
    const primaryNames: string[] = [];
    const primaryTokens = people(cell("primaryBrokers"));
    if (!primaryTokens.length) {
      primaryBrokerIds.push(ctx.me.id);
      primaryNames.push(ctx.me.name);
      notes.push("Primary broker: you (the column was blank)");
    }
    for (const token of primaryTokens) {
      const found = findMember(token, ctx.team);
      if (found && "user" in found) {
        primaryBrokerIds.push(found.user.id);
        primaryNames.push(found.user.name);
      } else if (found) problems.push(`Primary broker “${token}” matches ${found.many} people. Use their work email instead`);
      else problems.push(`Primary broker “${token}” isn't an active team member. Use their name as in Teams, or their work email`);
    }
    const secondaryBrokers: LeadData["secondaryBrokers"] = [];
    for (const token of people(cell("secondaryBrokers"))) {
      const found = findMember(token, ctx.team);
      if (found && "user" in found) secondaryBrokers.push({ userId: found.user.id });
      else if (found) problems.push(`Secondary broker “${token}” matches ${found.many} people. Use their work email instead`);
      else if (token.includes("@")) problems.push(`Secondary broker “${token}” isn't an active team member's email`);
      else {
        secondaryBrokers.push({ externalName: token });
        notes.push(`${token} isn't on the team, so is added as an outside broker`);
      }
    }
    const involved = [...primaryBrokerIds, ...secondaryBrokers.flatMap((b) => ("userId" in b ? [b.userId] : []))];
    if (ctx.mustIncludeMe && !involved.includes(ctx.me.id) && !problems.some((p) => p.startsWith("Primary broker") || p.startsWith("Secondary broker"))) {
      problems.push("Add yourself as a primary or secondary broker: you can import only rows you're a broker on");
    }

    if (!problems.length) {
      const key = duplicateKey(tenantName, building, location);
      const sl = ctx.existing.get(key);
      const earlier = seen.get(key);
      if (sl !== undefined) problems.push(`Already in WIP (Sl. No. ${sl}): same tenant, building and location`);
      else if (earlier !== undefined) problems.push(`Same tenant, building and location as row ${earlier}`);
      else seen.set(key, row.line);
    }

    if (!problems.length) {
      const parsed = leadInputSchema.safeParse({
        tenantName,
        landlordType,
        landlordName: cellText(cell("landlordName")),
        pricingBasis,
        areaSqft: pricingBasis === "PER_SQFT" ? area : null,
        seats: pricingBasis === "PER_SEAT" ? seats : null,
        ratePaise,
        building,
        location,
        primaryBrokerIds,
        secondaryBrokers,
        closureDate,
        remark,
      });
      if (parsed.success) {
        const d = parsed.data;
        leads.push({ line: row.line, data: d });
        report.ready.push({
          line: row.line,
          tenantName: d.tenantName,
          place: [d.building, d.location].filter(Boolean).join(", "),
          feesPaise: estimatedFeesPaise(d.pricingBasis, d.ratePaise, d.areaSqft, d.seats),
          remark: d.remark,
          brokers: primaryNames.join(", "),
          notes,
        });
        continue;
      }
      for (const issue of parsed.error.issues) {
        const column = FIELD_COLUMN[String(issue.path[0])];
        problems.push(column ? `${column}: ${issue.message}` : issue.message);
      }
    }
    report.problems.push({ line: row.line, tenantName, messages: [...new Set(problems)] });
  }
  return { report, leads };
}

/** A WIP row as spreadsheet cells, in the import columns' order (the template's example rows and the export use it). */
export function sheetCellsOf(r: {
  tenantName: string;
  pricingBasis: PricingBasis;
  areaSqft: number | null;
  seats: number | null;
  ratePaise: number;
  building: string;
  location: string;
  landlordType: LandlordType;
  landlordName: string;
  primary: string[];
  secondary: string[];
  closureDate: string;
  remark: WipRemark;
}): Record<WipColumnKey, string | number | null> {
  return {
    tenantName: r.tenantName,
    pricingBasis: PRICING_BASIS_LABEL[r.pricingBasis],
    areaSqft: r.pricingBasis === "PER_SQFT" ? r.areaSqft : null,
    seats: r.pricingBasis === "PER_SEAT" ? r.seats : null,
    rate: r.ratePaise / 100,
    building: r.building,
    location: r.location,
    landlordType: LANDLORD_TYPE_LABEL[r.landlordType],
    landlordName: r.landlordName,
    primaryBrokers: r.primary.join("; "),
    secondaryBrokers: r.secondary.join("; "),
    closureDate: r.closureDate,
    remark: WIP_REMARKS.find((x) => x.value === r.remark)!.label,
  };
}
