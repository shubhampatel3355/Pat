import { beforeAll, describe, expect, it } from "vitest";
import { amountPaise, errorText, outline, parsePayHeads, parseXml, tallyError } from "@/server/tally/parse";

// Sample replies shaped like TallyPrime's (made-up names and figures).

const PAY_HEADS = `<ENVELOPE><HEADER><VERSION>1</VERSION><STATUS>1</STATUS></HEADER><BODY><DESC></DESC><DATA><COLLECTION>
<LEDGER NAME="Basic Pay" RESERVEDNAME=""><PAYHEADTYPE TYPE="String">Earnings for Employees</PAYHEADTYPE><PAYSLIPNAME TYPE="String">Basic</PAYSLIPNAME></LEDGER>
<LEDGER NAME="HRA"><PAYHEADTYPE>Earnings for Employees</PAYHEADTYPE></LEDGER>
<LEDGER NAME="Employee PF @12%"><PAYHEADTYPE>Employees&apos; Statutory Deductions</PAYHEADTYPE><PAYSLIPNAME>Provident Fund</PAYSLIPNAME></LEDGER>
<LEDGER NAME="Salary Advance"><PAYHEADTYPE>Loans and Advances</PAYHEADTYPE></LEDGER>
<LEDGER NAME="Employer PF @12%"><PAYHEADTYPE>Employer&apos;s Statutory Contributions</PAYHEADTYPE></LEDGER>
</COLLECTION></DATA></BODY></ENVELOPE>`;

describe("reading TallyPrime's replies", () => {
  it("reads pay heads (which expense ledgers are salaries), telling earnings, deductions and employer costs apart", () => {
    const heads = parsePayHeads(parseXml(PAY_HEADS));
    expect(heads.get("Basic Pay")).toEqual({ name: "Basic Pay", kind: "earning", label: "Basic" });
    expect(heads.get("Employee PF @12%")).toEqual({ name: "Employee PF @12%", kind: "deduction", label: "Provident Fund" });
    expect(heads.get("Salary Advance")?.kind).toBe("deduction");
    expect(heads.get("Employer PF @12%")?.kind).toBe("employer");
  });

  it("reports Tally's own errors, and the layout (no values) of a reply it can't read", () => {
    expect(tallyError(parseXml("<RESPONSE>Unknown Request, cannot be processed</RESPONSE>"))).toBe("Unknown Request, cannot be processed");
    expect(tallyError(parseXml("<ENVELOPE><BODY><DATA><LINEERROR>Could not find Report &apos;Day Book&apos;!</LINEERROR></DATA></BODY></ENVELOPE>"))).toBe("Could not find Report 'Day Book'!");
    const odd = parseXml(
      `<ENVELOPE><BODY><IMPORTDATA><REQUESTDATA><TALLYMESSAGE><VOUCHER><DATE>20261130</DATE><SECRETPART><WHO>Acme Realty</WHO><HOWMUCH>-30000.00</HOWMUCH></SECRETPART></VOUCHER></TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`,
    );
    const lines = outline(odd);
    expect(lines).toContain("ENVELOPE/BODY/IMPORTDATA/REQUESTDATA/TALLYMESSAGE/VOUCHER/SECRETPART/HOWMUCH");
    expect(lines.join("\n")).not.toMatch(/Acme|30000/);
  });

  it("keeps the rows a database error quotes out of what's stored, shown and logged", () => {
    const refused = Object.assign(new Error("Unique constraint failed\n  data: { name: \"Acme Realty\", balancePaise: 15400000n }"), { name: "PrismaClientKnownRequestError", code: "P2002" });
    expect(errorText(refused)).toBe("database error P2002");
    expect(errorText(Object.assign(new Error("Argument `balancePaise`: 15400000"), { name: "PrismaClientValidationError" }))).toBe("database error");
    // Anything else is the reader's own ("Unclosed tag 'LEDGER'"), and says what's wrong.
    expect(errorText(new Error("Unclosed tag 'LEDGER'"))).toBe("Unclosed tag 'LEDGER'");
    expect(errorText(null)).toBe("unknown error");
  });

  it("reads Tally's amounts", () => {
    expect(amountPaise("-15,000.50")).toBe(-1500050);
    expect(amountPaise(" 200.00 ")).toBe(20000);
    expect(amountPaise("-100.00 @ ₹ 83.20/$")).toBe(-10000);
  });
});

describe("what the Tally PC is asked for", () => {
  beforeAll(() => {
    Object.assign(process.env, {
      APP_URL: "https://os.example.com",
      DATABASE_URL: "postgresql://u:p@localhost:5432/x",
      AUTH_SECRET: "unit-test-secret-0123456789abcdef0123456789",
      ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
      STORAGE_DRIVER: "local",
      MAIL_DRIVER: "file",
      TALLY_COMPANY: "Pat Michaels Developers LLP & Co",
    });
  });

  it("is read-only exports of the books; payroll isn't asked for, and an older program's payroll isn't read", async () => {
    const { requestsFor, reportOfRequest } = await import("@/server/tally/requests");
    const requests = requestsFor("masters", "2026-12-16");
    expect(requests.map((r) => r.id)).toEqual(["groups", "ledgers", "payheads"]);
    for (const r of requests) {
      expect(r.body).toMatch(/<TALLYREQUEST>Export/);
      expect(r.body).not.toMatch(/Import|ACTION=|<FUNCTION|ISMODIFY="Yes"|Voucher Register/);
      expect(r.body).toContain("<SVCURRENTCOMPANY>Pat Michaels Developers LLP &amp; Co</SVCURRENTCOMPANY>");
      expect(r.batch).toBe("masters");
      expect(r.timeoutSec).toBeGreaterThan(0);
      expect(reportOfRequest(r.id)).toBe("masters");
    }
    expect(requestsFor("payroll", "2026-12-16")).toEqual([]);
    expect(reportOfRequest("vouchers|Payroll|2026-10|2026-12")).toBeNull();
    expect(reportOfRequest("something else")).toBeNull();
  });
});
