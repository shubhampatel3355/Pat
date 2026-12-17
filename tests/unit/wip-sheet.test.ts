import { describe, expect, it } from "vitest";
import { parseCsv, toCsv } from "@/lib/csv";
import { wipMatches, type WipSearchable } from "@/lib/wip";
import {
  cellText,
  checkWipSheet,
  duplicateKey,
  MAX_IMPORT_ROWS,
  sheetCellsOf,
  sheetCount,
  sheetDate,
  sheetRupees,
  WIP_COLUMNS,
  type SheetRow,
  type SheetValue,
  type WipImportContext,
} from "@/lib/wip-sheet";

const ME = { id: "0195f3a2-7c1e-7d4b-9a10-1b2c3d4e5f60", name: "Meera Iyer", email: "meera@pm.test" };
const ASHA = { id: "0195f3a2-7c1e-7d4b-9a10-1b2c3d4e5f61", name: "Asha Rao", email: "asha@pm.test" };
const RAVI_1 = { id: "0195f3a2-7c1e-7d4b-9a10-1b2c3d4e5f62", name: "Ravi Kumar", email: "ravi.k@pm.test" };
const RAVI_2 = { id: "0195f3a2-7c1e-7d4b-9a10-1b2c3d4e5f63", name: "Ravi  Kumar", email: "ravi.kumar@pm.test" };
const TEAM = [ME, ASHA, RAVI_1, RAVI_2];

function ctx(over: Partial<WipImportContext> = {}): WipImportContext {
  return { team: TEAM, me: { id: ME.id, name: ME.name }, mustIncludeMe: false, existing: new Map(), ...over };
}

const HEAD = WIP_COLUMNS.map((c) => c.header);
type Cells = Partial<Record<(typeof HEAD)[number], SheetValue>>;

/** A sheet in the template's layout: headings on line 1, then one line per row. */
function sheet(...rows: Cells[]): SheetRow[] {
  return [{ line: 1, cells: HEAD }, ...rows.map((r, i) => ({ line: i + 2, cells: HEAD.map((h) => r[h] ?? null) }))];
}

const GOOD: Cells = {
  "Tenant Name": "Zeta Fintech",
  "Pricing Basis": "Per sq ft",
  "Area (sq ft)": "12,500",
  "Rate (₹)": "92",
  Building: "Prestige Tech Park",
  Location: "Marathahalli, ORR",
  "Landlord / Operator": "Landlord",
  "Landlord / Operator Name": "Prestige Group",
  "Primary Brokers": "Asha Rao",
  "Est. Closure Date": "31-01-2027",
  Remark: "Negotiations",
};

const check = (rows: SheetRow[], c: WipImportContext = ctx()) => checkWipSheet("wip.csv", rows, c);
const messagesOf = (rows: SheetRow[], c?: WipImportContext) => check(rows, c).report.problems.flatMap((p) => p.messages);

describe("CSV", () => {
  it("reads quoted cells with separators, doubled quotes and line breaks", () => {
    expect(parseCsv('Name,Note\r\n"Zeta, Inc","Said ""yes""\nthen left"\r\nPlain,x')).toEqual([
      ["Name", "Note"],
      ["Zeta, Inc", 'Said "yes"\nthen left'],
      ["Plain", "x"],
    ]);
  });
  it("finds semicolon and tab separators and drops the byte-order mark", () => {
    expect(parseCsv("﻿a;b;c\n1;2;3")).toEqual([
      ["a", "b", "c"],
      ["1", "2", "3"],
    ]);
    expect(parseCsv("a\tb\n1\t2\n")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });
  it("round-trips what it writes, formula-proofed", () => {
    const csv = toCsv([
      ["Tenant", "Rate"],
      ["=HYPERLINK(1)", 92],
    ]);
    expect(csv.startsWith("﻿")).toBe(true);
    const [, row] = parseCsv(csv);
    expect(row).toEqual(["'=HYPERLINK(1)", "92"]);
    // The import takes the apostrophe off again.
    expect(cellText(row![0]!)).toBe("=HYPERLINK(1)");
  });
});

describe("spreadsheet values", () => {
  it("reads dates day first, as written in India, and Excel dates", () => {
    expect(sheetDate("2027-01-31")).toBe("2027-01-31");
    expect(sheetDate("31-01-2027")).toBe("2027-01-31");
    expect(sheetDate("31/01/27")).toBe("2027-01-31");
    expect(sheetDate("31 Jan 2027")).toBe("2027-01-31");
    expect(sheetDate("31-January-2027")).toBe("2027-01-31");
    expect(sheetDate("2027-01-31 00:00:00")).toBe("2027-01-31");
    expect(sheetDate(new Date(Date.UTC(2027, 0, 31)))).toBe("2027-01-31");
    expect(sheetDate(46418)).toBe("2027-01-31");
  });
  it("refuses dates that don't exist or can't be read", () => {
    expect(sheetDate("31-02-2027")).toBe("bad");
    expect(sheetDate("next month")).toBe("bad");
    expect(sheetDate(12)).toBe("bad");
    expect(sheetDate("")).toBeNull();
    expect(sheetDate(null)).toBeNull();
  });
  it("reads rupees to paise", () => {
    expect(sheetRupees("₹ 8,000")).toBe(8_000_00);
    expect(sheetRupees("₹ 8,000 / seat")).toBe(8_000_00);
    expect(sheetRupees("85.5")).toBe(85_50);
    expect(sheetRupees(92)).toBe(92_00);
    expect(sheetRupees("")).toBeNull();
    expect(sheetRupees("ninety")).toBe("bad");
    expect(sheetRupees(0)).toBe("bad");
    expect(sheetRupees("-5")).toBe("bad");
  });
  it("reads whole counts", () => {
    expect(sheetCount("12,500")).toBe(12_500);
    expect(sheetCount("12500 sq ft")).toBe(12_500);
    expect(sheetCount("60 seats")).toBe(60);
    expect(sheetCount(60)).toBe(60);
    expect(sheetCount(12.5)).toBe("bad");
    expect(sheetCount("0")).toBe("bad");
    expect(sheetCount(null)).toBeNull();
  });
  it("treats rows as the same mandate regardless of case and punctuation", () => {
    expect(duplicateKey("Zeta Fintech Pvt. Ltd.", "Prestige  Tech Park", "Marathahalli, ORR")).toBe(duplicateKey("zeta fintech pvt ltd", "Prestige Tech-Park", "marathahalli orr"));
    expect(duplicateKey("Zeta", "", "Whitefield")).not.toBe(duplicateKey("Zeta", "", "Bellandur"));
  });
});

describe("WIP import check", () => {
  it("maps a complete row to a WIP row", () => {
    const { report, leads } = check(sheet(GOOD));
    expect(report.fileProblems).toEqual([]);
    expect(report.problems).toEqual([]);
    expect(report.total).toBe(1);
    expect(report.ready).toEqual([
      { line: 2, tenantName: "Zeta Fintech", place: "Prestige Tech Park, Marathahalli, ORR", feesPaise: 11_50_000_00, remark: "NEGOTIATIONS", brokers: "Asha Rao", notes: [] },
    ]);
    expect(leads[0]!.data).toMatchObject({
      tenantName: "Zeta Fintech",
      pricingBasis: "PER_SQFT",
      areaSqft: 12_500,
      seats: null,
      ratePaise: 92_00,
      building: "Prestige Tech Park",
      location: "Marathahalli, ORR",
      landlordType: "LANDLORD",
      landlordName: "Prestige Group",
      primaryBrokerIds: [ASHA.id],
      secondaryBrokers: [],
      closureDate: "2027-01-31",
      remark: "NEGOTIATIONS",
    });
  });

  it("finds columns by other common headings, in any order, and skips the rest", () => {
    const rows: SheetRow[] = [
      { line: 1, cells: [null, null] },
      { line: 2, cells: ["Notes", "Closure Date", "Locality", "Price / Rent", "Basis", "No. of seats", "Lead", "Sl. No.", "Estimated Fees (₹)"] },
      { line: 3, cells: ["call back", "2027-03-31", "Bellandur", "9,500", "per seat", 60, "Kappa Labs", 4, "5.7 L"] },
    ];
    const { report, leads } = check(rows);
    expect(report.ignoredColumns).toEqual(["Notes"]);
    expect(report.ready.map((r) => r.line)).toEqual([3]);
    expect(leads[0]!.data).toMatchObject({ tenantName: "Kappa Labs", pricingBasis: "PER_SEAT", seats: 60, areaSqft: null, ratePaise: 9_500_00, location: "Bellandur", remark: "VISITS", landlordType: "LANDLORD" });
  });

  it("refuses a file without the required columns, or without rows", () => {
    expect(check([{ line: 1, cells: ["Tenant Name", "Pricing Basis", "Est. Closure Date"] }]).report.fileProblems).toEqual([
      "The file has no Rate (₹), Location columns. Download the template to see the headings.",
    ]);
    expect(check([]).report.fileProblems).toEqual(["The file is empty. Add a heading row and at least one WIP row."]);
    expect(check(sheet()).report.fileProblems).toEqual(["The file has headings but no WIP rows under them."]);
  });

  it("refuses more rows than one import takes", () => {
    const rows = sheet(...Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => ({ ...GOOD, "Tenant Name": `Tenant ${i}` })));
    const { report, leads } = check(rows);
    expect(report.fileProblems[0]).toMatch(/has 1,001 rows. Import at most 1,000/);
    expect(leads).toEqual([]);
  });

  it("skips blank rows and lists each problem of a row", () => {
    const rows = sheet(GOOD, {}, { "Pricing Basis": "monthly", "Rate (₹)": "ninety", "Est. Closure Date": "soon", Remark: "Signed", "Landlord / Operator": "Owner" });
    const { report } = check(rows);
    expect(report.total).toBe(2);
    expect(report.problems).toHaveLength(1);
    expect(report.problems[0]!.line).toBe(4);
    expect(report.problems[0]!.messages).toEqual([
      "Tenant Name is missing",
      "Pricing Basis must be Per sq ft, Per seat or Lumpsum (it says “monthly”)",
      "Rate (₹) must be an amount in rupees above 0",
      "Location is missing",
      "Landlord / Operator must be Landlord or Operator (it says “Owner”)",
      "Est. Closure Date isn't a date we can read (it says “soon”). Use 31-01-2027 or 2027-01-31",
      expect.stringMatching(/^Remark must be one of Visits, .* \(it says “Signed”\)$/),
    ]);
  });

  it("needs the area for per sq ft and the seats for per seat", () => {
    expect(messagesOf(sheet({ ...GOOD, "Area (sq ft)": null }))).toEqual(["Area (sq ft) is missing: a Per sq ft row needs the area"]);
    expect(messagesOf(sheet({ ...GOOD, "Pricing Basis": "Per seat" }))).toEqual(["Seats is missing: a Per seat row needs the number of seats"]);
    expect(messagesOf(sheet({ ...GOOD, "Area (sq ft)": "12.5" }))).toEqual(["Area (sq ft) must be a whole number above 0"]);
    expect(check(sheet({ ...GOOD, "Pricing Basis": "Lumpsum", "Area (sq ft)": null, "Rate (₹)": "5,00,000" })).leads[0]!.data).toMatchObject({ pricingBasis: "LUMPSUM", areaSqft: null, ratePaise: 5_00_000_00 });
  });

  it("makes the importer the primary broker when the column is blank", () => {
    const { report, leads } = check(sheet({ ...GOOD, "Primary Brokers": "" }));
    expect(leads[0]!.data.primaryBrokerIds).toEqual([ME.id]);
    expect(report.ready[0]!.notes).toEqual(["Primary broker: you (the column was blank)"]);
  });

  it("matches brokers by name or work email, and asks for the email when a name is shared", () => {
    expect(check(sheet({ ...GOOD, "Primary Brokers": "asha rao; RAVI.K@pm.test" })).leads[0]!.data.primaryBrokerIds).toEqual([ASHA.id, RAVI_1.id]);
    expect(messagesOf(sheet({ ...GOOD, "Primary Brokers": "Ravi Kumar" }))).toEqual(["Primary broker “Ravi Kumar” matches 2 people. Use their work email instead"]);
    expect(messagesOf(sheet({ ...GOOD, "Primary Brokers": "Someone Else" }))).toEqual([
      "Primary broker “Someone Else” isn't an active team member. Use their name as in Teams, or their work email",
    ]);
  });

  it("adds an unknown secondary broker as an outside broker, but not an unknown email", () => {
    const { report, leads } = check(sheet({ ...GOOD, "Secondary Brokers": "Ramesh (CBRE), meera@pm.test" }));
    expect(leads[0]!.data.secondaryBrokers).toEqual([{ externalName: "Ramesh (CBRE)" }, { userId: ME.id }]);
    expect(report.ready[0]!.notes).toEqual(["Ramesh (CBRE) isn't on the team, so is added as an outside broker"]);
    expect(messagesOf(sheet({ ...GOOD, "Secondary Brokers": "nobody@pm.test" }))).toEqual(["Secondary broker “nobody@pm.test” isn't an active team member's email"]);
  });

  it("refuses the same person as primary and secondary broker", () => {
    expect(messagesOf(sheet({ ...GOOD, "Secondary Brokers": "asha@pm.test" }))).toEqual(["Secondary Brokers: A broker is listed twice"]);
  });

  it("lets employees import only rows they're a broker on", () => {
    const mine = ctx({ mustIncludeMe: true });
    expect(messagesOf(sheet(GOOD), mine)).toEqual(["Add yourself as a primary or secondary broker: you can import only rows you're a broker on"]);
    expect(check(sheet({ ...GOOD, "Secondary Brokers": "Meera Iyer" }), mine).report.ready).toHaveLength(1);
    expect(check(sheet({ ...GOOD, "Primary Brokers": null }), mine).report.ready).toHaveLength(1);
  });

  it("skips rows already in WIP and repeats within the file", () => {
    const existing = new Map([[duplicateKey("Zeta Fintech", "Prestige Tech Park", "Marathahalli, ORR"), 7]]);
    expect(messagesOf(sheet(GOOD), ctx({ existing }))).toEqual(["Already in WIP (Sl. No. 7): same tenant, building and location"]);
    const { report } = check(sheet(GOOD, { ...GOOD, "Tenant Name": "ZETA FINTECH", Remark: "Visits" }, { ...GOOD, Location: "Whitefield" }));
    expect(report.ready.map((r) => r.line)).toEqual([2, 4]);
    expect(report.problems).toEqual([{ line: 3, tenantName: "ZETA FINTECH", messages: ["Same tenant, building and location as row 2"] }]);
  });

  it("refuses the template's sample rows", () => {
    const { report, leads } = check(sheet({ ...GOOD, "Tenant Name": "SAMPLE ROW – Zeta Fintech (delete this row)" }));
    expect(leads).toEqual([]);
    expect(report.problems[0]!.messages).toEqual(["This is a sample row from the template. Delete it before importing."]);
  });

  it("reads back what the export writes", () => {
    const row = {
      tenantName: "Omega Health",
      pricingBasis: "PER_SEAT" as const,
      areaSqft: null,
      seats: 80,
      ratePaise: 9_250_50,
      building: "Embassy Golf Links",
      location: "Domlur",
      landlordType: "OPERATOR" as const,
      landlordName: "WeWork",
      primary: [ASHA.name, ME.name],
      secondary: ["Ramesh (CBRE)"],
      closureDate: "2027-06-30",
      remark: "FOLLOW_UP_MEETINGS" as const,
    };
    const cells = sheetCellsOf(row);
    const { report, leads } = check([{ line: 1, cells: HEAD }, { line: 2, cells: WIP_COLUMNS.map((c) => cells[c.key]) }]);
    expect(report.problems).toEqual([]);
    expect(leads[0]!.data).toMatchObject({
      tenantName: "Omega Health",
      pricingBasis: "PER_SEAT",
      seats: 80,
      ratePaise: 9_250_50,
      building: "Embassy Golf Links",
      location: "Domlur",
      landlordType: "OPERATOR",
      landlordName: "WeWork",
      primaryBrokerIds: [ASHA.id, ME.id],
      secondaryBrokers: [{ externalName: "Ramesh (CBRE)" }],
      closureDate: "2027-06-30",
      remark: "FOLLOW_UP_MEETINGS",
    });
  });
});

describe("WIP search", () => {
  const row: WipSearchable = {
    tenantName: "Zeta Fintech",
    building: "Prestige Tech Park",
    location: "Marathahalli, ORR",
    landlordName: "Prestige Group",
    remark: "NEGOTIATIONS",
    primary: [{ name: "Asha Rao" }],
    secondary: [{ name: "Ramesh (CBRE)" }],
  };
  it("matches every word, in any field and any order, ignoring case", () => {
    expect(wipMatches(row, "", "ALL")).toBe(true);
    expect(wipMatches(row, "zeta", "ALL")).toBe(true);
    expect(wipMatches(row, "asha  marathahalli", "ALL")).toBe(true);
    expect(wipMatches(row, "cbre", "ALL")).toBe(true);
    expect(wipMatches(row, "zeta whitefield", "ALL")).toBe(false);
  });
  it("filters by remark", () => {
    expect(wipMatches(row, "", "NEGOTIATIONS")).toBe(true);
    expect(wipMatches(row, "zeta", "VISITS")).toBe(false);
  });
});
