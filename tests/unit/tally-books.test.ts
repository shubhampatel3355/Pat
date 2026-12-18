import { beforeAll, describe, expect, it } from "vitest";
import { expenseGroupOf } from "@/lib/finance";
import { classifyLedgers, parseDayBook, parseGroups, parseLedgers } from "@/server/tally/books";
import { parseXml } from "@/server/tally/parse";
import { TALLY_GROUPS, TALLY_LEDGERS, tallyDayBook } from "../fixtures/tally-books";

const groups = () => parseGroups(parseXml(TALLY_GROUPS));
const classed = () => classifyLedgers(parseLedgers(parseXml(TALLY_LEDGERS)), groups(), null);
const kindOf = (name: string) => classed().find((l) => l.name === name);

describe("TallyPrime's ledgers", () => {
  it("reads groups with their parents, Tally's reserved names and profit-and-loss flags", () => {
    const g = groups();
    expect(g.get("Income Accounts")).toEqual({ name: "Income Accounts", reserved: "Sales Accounts", parent: "", revenue: true, debit: false, grossProfit: true });
    expect(g.get("Salary Expenses")?.parent).toBe("Indirect Expenses");
    expect(g.get("Duties & Taxes")?.parent).toBe("Current Liabilities");
  });

  it("reads each ledger's group and today's balance (debits negative, as Tally writes them)", () => {
    const ledgers = parseLedgers(parseXml(TALLY_LEDGERS));
    expect(ledgers).toHaveLength(15);
    expect(ledgers.find((l) => l.name === "Acme Realty Pvt Ltd")).toEqual({ name: "Acme Realty Pvt Ltd", parent: "Sundry Debtors", balance: -15400000 });
    expect(ledgers.find((l) => l.name === "Sales – Services")?.parent).toBe("Income Accounts");
  });

  it("classes ledgers by the predefined group above them, even one that was renamed", () => {
    expect(kindOf("Brokerage Income")?.kind).toBe("REVENUE"); // "Income Accounts" is Sales Accounts renamed
    expect(kindOf("Interest Received")?.kind).toBe("OTHER_INCOME");
    expect(kindOf("Office Rent")).toMatchObject({ kind: "EXPENSE", payroll: false }); // two levels down
    expect(kindOf("Basic Pay")).toMatchObject({ kind: "EXPENSE", payroll: true }); // under "Salary Expenses"
    expect(kindOf("Acme Realty Pvt Ltd")?.kind).toBe("DEBTOR");
    expect(kindOf("HDFC Bank")?.kind).toBe("CASH");
    expect(kindOf("Cash")?.kind).toBe("CASH");
    expect(kindOf("Output CGST")?.kind).toBe("OTHER");
    expect(kindOf("Salary Payable")).toMatchObject({ kind: "OTHER", payroll: false }); // a liability, not an expense
  });

  it("falls back on a top group's flags when its name isn't Tally's, and on pay heads for payroll", () => {
    const g = parseGroups(
      parseXml(`<ENVELOPE><GROUP NAME="Costs"><PARENT>&#4; Primary</PARENT><ISREVENUE>Yes</ISREVENUE><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE></GROUP>
<GROUP NAME="Fees"><PARENT>Primary</PARENT><ISREVENUE>Yes</ISREVENUE><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AFFECTSGROSSPROFIT>Yes</AFFECTSGROSSPROFIT></GROUP></ENVELOPE>`),
    );
    const heads = new Map([["Conveyance", { name: "Conveyance", kind: "earning" as const, label: "Conveyance" }]]);
    const out = classifyLedgers(
      [
        { name: "Conveyance", parent: "Costs", balance: 0 },
        { name: "Advisory fees", parent: "Fees", balance: 0 },
        { name: "Mystery", parent: "Nowhere", balance: 0 },
      ],
      g,
      heads,
    );
    expect(out.map((l) => [l.kind, l.payroll])).toEqual([
      ["EXPENSE", true],
      ["REVENUE", false],
      ["OTHER", false],
    ]);
  });

  it("files Tally's expense ledgers under the Expenses card's groups by name", () => {
    expect(expenseGroupOf("Advertisement")).toBe("Marketing");
    expect(expenseGroupOf("Professional Fees")).toBe("Vendors");
    expect(expenseGroupOf("Office Rent")).toBe("Other");
    expect(expenseGroupOf("Salaries")).toBe("Salaries");
  });
});

describe("TallyPrime's Day Book", () => {
  const book = () => parseDayBook(parseXml(tallyDayBook("20261216")));

  it("reads live vouchers with every ledger amount, leaving cancelled ones out", () => {
    const { vouchers, skipped, unbalanced } = book();
    expect(skipped).toBe(1);
    expect(unbalanced).toBe(0);
    expect(vouchers.map((v) => `${v.type} ${v.number}`)).toEqual(["Sales PM/0012", "Sales PM/0013", "Receipt 7", "Receipt 8", "Payment 31", "Payment 32", "Contra 3", "Payroll 9"]);
    expect(vouchers[0]).toEqual({
      date: "2026-12-16",
      type: "Sales",
      number: "PM/0012",
      party: "Acme Realty Pvt Ltd",
      narration: "Brokerage for the Prestige lease",
      lines: [
        { ledger: "Acme Realty Pvt Ltd", amount: -35400000 },
        { ledger: "Brokerage Income", amount: 30000000 },
        { ledger: "Output CGST", amount: 2700000 },
        { ledger: "Output SGST", amount: 2700000 },
      ],
    });
  });

  it("finds the sales ledger of an item invoice under its stock item, and tidies narrations", () => {
    const { vouchers } = book();
    expect(vouchers[1]!.lines).toEqual([
      { ledger: "Brigade Estates", amount: -2360000 },
      { ledger: "Output IGST", amount: 360000 },
      { ledger: "Sales – Services", amount: 2000000 },
    ]);
    expect(vouchers[1]!.narration).toBeNull();
    expect(vouchers[2]!.narration).toBe("Part payment for PM/0012");
  });

  it("counts vouchers whose debits and credits don't match", () => {
    const xml = tallyDayBook("20261216").replace("<AMOUNT>27000.00</AMOUNT>", "<AMOUNT>26000.00</AMOUNT>");
    expect(parseDayBook(parseXml(xml)).unbalanced).toBe(1);
  });
});

describe("a voucher as a row of Recent entries", () => {
  it("is money in or out of the bank when it moves any, otherwise its effect on profit; transfers aren't listed", async () => {
    const { entryOfVoucher } = await import("@/server/services/finance-tally");
    const kinds = new Map(classed().map((l) => [l.name, l.kind]));
    const rows = book().vouchers.map((v, i) =>
      entryOfVoucher(
        { id: `v${i}`, date: new Date(`${v.date}T00:00:00Z`), month: v.date.slice(0, 7), type: v.type, number: v.number, party: v.party, narration: v.narration, syncedAt: new Date(), lines: v.lines.map((l) => ({ ledger: l.ledger, amountPaise: BigInt(l.amount) })) },
        kinds,
      ),
    );
    expect(rows.map((r) => r && [r.type, r.amountPaise, r.mode, r.description])).toEqual([
      ["INCOME", 35400000, "", "Brokerage for the Prestige lease"],
      ["INCOME", 2360000, "", "Sales PM/0013"],
      ["INCOME", 20000000, "HDFC Bank", "Part payment for PM/0012"],
      ["INCOME", 150000, "HDFC Bank", "FD interest"],
      ["EXPENSE", 5000000, "HDFC Bank", "December office rent"],
      ["EXPENSE", 2000000, "HDFC Bank", "Listing ads"],
      null,
      ["EXPENSE", 6000000, "", "Salaries"],
    ]);
    expect(rows[0]).toMatchObject({ source: "tally", category: "Sales", party: "Acme Realty Pvt Ltd", recordedBy: "TallyPrime" });
  });

  function book() {
    return parseDayBook(parseXml(tallyDayBook("20261216")));
  }
});

describe("what the Tally PC is asked for, for the books", () => {
  beforeAll(() => {
    Object.assign(process.env, {
      APP_URL: "https://os.example.com",
      DATABASE_URL: "postgresql://u:p@localhost:5432/x",
      AUTH_SECRET: "unit-test-secret-0123456789abcdef0123456789",
      ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
      STORAGE_DRIVER: "local",
      MAIL_DRIVER: "file",
    });
  });

  it("is the group and ledger lists together, and the Day Book a month at a time", async () => {
    const { monthOfDayBook, reportOfRequest, requestsFor } = await import("@/server/tally/requests");
    const masters = requestsFor("masters", "2026-12-16");
    expect(masters.map((r) => r.id)).toEqual(["groups", "ledgers", "payheads"]);
    expect(masters.every((r) => r.batch === "masters" && reportOfRequest(r.id) === "masters")).toBe(true);
    const december = requestsFor("daybook|2026-12", "2026-12-16");
    expect(december).toHaveLength(1);
    expect(december[0]).toMatchObject({ id: "daybook|2026-12", batch: "daybook|2026-12", label: "Day Book, Dec 2026" });
    for (const r of [...masters, ...december]) {
      expect(r.body).toMatch(/<TALLYREQUEST>Export/);
      expect(r.body).not.toMatch(/Import|ACTION=|<FUNCTION|ISMODIFY="Yes"/);
      expect(r.body).toContain("<SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>");
      expect(r.timeoutSec).toBeGreaterThan(0);
    }
    expect(masters[1]!.body).toContain("<SVFROMDATE>20260401</SVFROMDATE><SVTODATE>20261216</SVTODATE>");
    expect(december[0]!.body).toContain("<REPORTNAME>Day Book</REPORTNAME>");
    expect(december[0]!.body).toContain("<SVFROMDATE>20261201</SVFROMDATE>");
    expect(december[0]!.body).toContain("<SVTODATE>20261231</SVTODATE>");
    expect(monthOfDayBook("daybook|2026-12")).toBe("2026-12");
    expect(monthOfDayBook("vouchers|Payroll|2026-10|2026-12")).toBeNull();
    expect(reportOfRequest("daybook|2026-12")).toBe("daybook|2026-12");
    expect(requestsFor("daybook|nonsense", "2026-12-16")).toEqual([]);
  });
});
