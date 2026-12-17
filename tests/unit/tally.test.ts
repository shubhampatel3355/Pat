import { beforeAll, describe, expect, it } from "vitest";
import { payslipFromTally, payslipLines, sumComponents } from "@/lib/payroll";
import { amountPaise, buildPayslips, errorText, normaliseName, outline, parsePayHeads, parseVouchers, parseXml, tallyError } from "@/server/tally/parse";

// Sample replies shaped like TallyPrime's (made-up people and figures).

const PAY_HEADS = `<ENVELOPE><HEADER><VERSION>1</VERSION><STATUS>1</STATUS></HEADER><BODY><DESC></DESC><DATA><COLLECTION>
<LEDGER NAME="Basic Pay" RESERVEDNAME=""><PAYHEADTYPE TYPE="String">Earnings for Employees</PAYHEADTYPE><PAYSLIPNAME TYPE="String">Basic</PAYSLIPNAME></LEDGER>
<LEDGER NAME="HRA"><PAYHEADTYPE>Earnings for Employees</PAYHEADTYPE></LEDGER>
<LEDGER NAME="Conveyance"><PAYHEADTYPE>Earnings for Employees</PAYHEADTYPE></LEDGER>
<LEDGER NAME="Employee PF @12%"><PAYHEADTYPE>Employees&apos; Statutory Deductions</PAYHEADTYPE><PAYSLIPNAME>Provident Fund</PAYSLIPNAME></LEDGER>
<LEDGER NAME="Professional Tax"><PAYHEADTYPE>Employees' Statutory Deductions</PAYHEADTYPE></LEDGER>
<LEDGER NAME="Salary Advance"><PAYHEADTYPE>Loans and Advances</PAYHEADTYPE></LEDGER>
<LEDGER NAME="Employer PF @12%"><PAYHEADTYPE>Employer&apos;s Statutory Contributions</PAYHEADTYPE></LEDGER>
</COLLECTION></DATA></BODY></ENVELOPE>`;

const employee = (name: string, heads: [string, number, boolean][]) => `
<EMPLOYEEENTRIES.LIST><EMPLOYEENAME>${name}</EMPLOYEENAME><AMOUNT>0</AMOUNT>
${heads.map(([h, amt, debit]) => `<PAYHEADALLOCATIONS.LIST><PAYHEADNAME>${h}</PAYHEADNAME><ISDEEMEDPOSITIVE>${debit ? "Yes" : "No"}</ISDEEMEDPOSITIVE><AMOUNT>${amt.toFixed(2)}</AMOUNT></PAYHEADALLOCATIONS.LIST>`).join("")}
</EMPLOYEEENTRIES.LIST>`;

const voucher = (date: string, number: string, body: string, extra = "") => `
<TALLYMESSAGE vchtype="Payroll"><VOUCHER VCHTYPE="Payroll" ACTION="Create">
<DATE>${date}</DATE><VOUCHERTYPENAME>Payroll</VOUCHERTYPENAME><VOUCHERNUMBER>${number}</VOUCHERNUMBER>${extra}
<CATEGORYENTRY.LIST><CATEGORY>Primary Cost Category</CATEGORY>${body}</CATEGORYENTRY.LIST>
</VOUCHER></TALLYMESSAGE>`;

const register = (...vouchers: string[]) =>
  `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME></REQUESTDESC><REQUESTDATA>${vouchers.join("")}</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;

const NOVEMBER = register(
  voucher(
    "20261130",
    "11",
    employee("Neha Sharma&#4;", [
      ["Basic Pay", -30000, true],
      ["HRA", -12000, true],
      ["Conveyance", -1600, true],
      ["Employee PF @12%", 3600, false],
      ["Professional Tax", 200, false],
    ]) + employee("Ravi Kumar", [
      ["Basic Pay", -20000, true],
      ["HRA", -8000, true],
      ["Employee PF @12%", 2400, false],
      ["Salary Advance", 5000, false],
    ]),
  ),
  // Employer's PF for the month: an employer cost, not on anyone's payslip.
  voucher("20261130", "12", employee("Neha Sharma", [["Employer PF @12%", -3600, true]])),
  // A cancelled voucher counts for nothing.
  voucher("20261130", "13", employee("Ravi Kumar", [["Basic Pay", -99999, true]]), "<ISCANCELLED>Yes</ISCANCELLED>"),
);

describe("reading TallyPrime's replies", () => {
  it("reads pay heads, telling earnings, deductions and employer costs apart", () => {
    const heads = parsePayHeads(parseXml(PAY_HEADS));
    expect(heads.get("Basic Pay")).toEqual({ name: "Basic Pay", kind: "earning", label: "Basic" });
    expect(heads.get("Employee PF @12%")).toEqual({ name: "Employee PF @12%", kind: "deduction", label: "Provident Fund" });
    expect(heads.get("Salary Advance")?.kind).toBe("deduction");
    expect(heads.get("Employer PF @12%")?.kind).toBe("employer");
  });

  it("turns a month's payroll vouchers into each employee's payslip, matching Tally's totals", () => {
    const { vouchers, skipped } = parseVouchers(parseXml(NOVEMBER));
    expect(skipped).toBe(1);
    const { payslips, warnings } = buildPayslips(vouchers, parsePayHeads(parseXml(PAY_HEADS)));
    expect(warnings).toEqual([]);
    const neha = payslips.find((p) => p.employee === "Neha Sharma")!;
    expect(neha.period).toBe("2026-11");
    expect(neha.lines).toEqual([
      { name: "Basic", kind: "earning", amount: 30000_00 },
      { name: "HRA", kind: "earning", amount: 12000_00 },
      { name: "Conveyance", kind: "earning", amount: 1600_00 },
      { name: "Provident Fund", kind: "deduction", amount: 3600_00 },
      { name: "Professional Tax", kind: "deduction", amount: 200_00 },
    ]);
    expect([neha.gross, neha.deductions, neha.net]).toEqual([43600_00, 3800_00, 39800_00]);
    expect(neha.vouchers).toEqual(["Payroll 11"]);
    const ravi = payslips.find((p) => p.employee === "Ravi Kumar")!;
    expect([ravi.gross, ravi.deductions, ravi.net]).toEqual([28000_00, 7400_00, 20600_00]);
  });

  it("adds up a pay head across the month's vouchers, and a reversal reduces it", () => {
    const xml = register(
      voucher("20261031", "1", employee("Asha", [["Basic Pay", -20000, true]])),
      voucher("20261031", "2", employee("Asha", [["Basic Pay", 2000, false]])),
    );
    const { payslips } = buildPayslips(parseVouchers(parseXml(xml)).vouchers, parsePayHeads(parseXml(PAY_HEADS)));
    expect(payslips).toEqual([{ period: "2026-10", employee: "Asha", lines: [{ name: "Basic", kind: "earning", amount: 18000_00 }], gross: 18000_00, deductions: 0, net: 18000_00, vouchers: ["Payroll 1", "Payroll 2"] }]);
  });

  it("also reads the layout where each pay head is split across employees as cost centres", () => {
    const xml = register(`<TALLYMESSAGE><VOUCHER><DATE>20261130</DATE><VOUCHERTYPENAME>Payroll</VOUCHERTYPENAME><VOUCHERNUMBER>7</VOUCHERNUMBER>
      <ALLLEDGERENTRIES.LIST><LEDGERNAME>Basic Pay</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-50000.00</AMOUNT>
        <CATEGORYALLOCATIONS.LIST><CATEGORY>Primary Cost Category</CATEGORY>
          <COSTCENTREALLOCATIONS.LIST><NAME>Neha Sharma</NAME><AMOUNT>-30000.00</AMOUNT></COSTCENTREALLOCATIONS.LIST>
          <COSTCENTREALLOCATIONS.LIST><NAME>Ravi Kumar</NAME><AMOUNT>-20000.00</AMOUNT></COSTCENTREALLOCATIONS.LIST>
        </CATEGORYALLOCATIONS.LIST></ALLLEDGERENTRIES.LIST>
      <ALLLEDGERENTRIES.LIST><LEDGERNAME>Professional Tax</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>200.00</AMOUNT>
        <CATEGORYALLOCATIONS.LIST><COSTCENTREALLOCATIONS.LIST><NAME>Neha Sharma</NAME><AMOUNT>200.00</AMOUNT></COSTCENTREALLOCATIONS.LIST></CATEGORYALLOCATIONS.LIST></ALLLEDGERENTRIES.LIST>
      <ALLLEDGERENTRIES.LIST><LEDGERNAME>Salary Payable</LEDGERNAME><AMOUNT>49800.00</AMOUNT></ALLLEDGERENTRIES.LIST>
    </VOUCHER></TALLYMESSAGE>`);
    const { payslips } = buildPayslips(parseVouchers(parseXml(xml)).vouchers, parsePayHeads(parseXml(PAY_HEADS)));
    expect(payslips.map((p) => [p.employee, p.gross, p.deductions, p.net])).toEqual([
      ["Neha Sharma", 30000_00, 200_00, 29800_00],
      ["Ravi Kumar", 20000_00, 0, 20000_00],
    ]);
  });

  it("without Tally's pay head list, goes by how each is posted and still leaves employer PF out", () => {
    const { payslips, warnings } = buildPayslips(parseVouchers(parseXml(NOVEMBER)).vouchers, null);
    expect(payslips.find((p) => p.employee === "Neha Sharma")!.net).toBe(39800_00);
    expect(warnings).toEqual([]);
  });

  it("reports Tally's own errors, and the layout (no values) of a reply it can't read", () => {
    expect(tallyError(parseXml("<RESPONSE>Unknown Request, cannot be processed</RESPONSE>"))).toBe("Unknown Request, cannot be processed");
    expect(tallyError(parseXml("<ENVELOPE><BODY><DATA><LINEERROR>Could not find Voucher Type &apos;Salary&apos;!</LINEERROR></DATA></BODY></ENVELOPE>"))).toBe("Could not find Voucher Type 'Salary'!");
    const odd = parseXml(register(`<TALLYMESSAGE><VOUCHER><DATE>20261130</DATE><SECRETPAY><WHO>Neha</WHO><HOWMUCH>-30000.00</HOWMUCH></SECRETPAY></VOUCHER></TALLYMESSAGE>`));
    const lines = outline(odd);
    expect(lines).toContain("ENVELOPE/BODY/IMPORTDATA/REQUESTDATA/TALLYMESSAGE/VOUCHER/SECRETPAY/HOWMUCH");
    expect(lines.join("\n")).not.toMatch(/Neha|30000/);
  });

  it("keeps the rows a database error quotes out of what's stored, shown and logged", () => {
    const refused = Object.assign(new Error("Unique constraint failed\n  data: { name: \"Acme Realty\", balancePaise: 15400000n }"), { name: "PrismaClientKnownRequestError", code: "P2002" });
    expect(errorText(refused)).toBe("database error P2002");
    expect(errorText(Object.assign(new Error("Argument `balancePaise`: 15400000"), { name: "PrismaClientValidationError" }))).toBe("database error");
    // Anything else is the reader's own ("Unclosed tag 'LEDGER'"), and says what's wrong.
    expect(errorText(new Error("Unclosed tag 'LEDGER'"))).toBe("Unclosed tag 'LEDGER'");
    expect(errorText(null)).toBe("unknown error");
  });

  it("reads Tally's amounts and matches names loosely", () => {
    expect(amountPaise("-15,000.50")).toBe(-1500050);
    expect(amountPaise(" 200.00 ")).toBe(20000);
    expect(amountPaise("-100.00 @ ₹ 83.20/$")).toBe(-10000);
    expect(normaliseName("Ms. Neha  SHARMA")).toBe(normaliseName("neha sharma"));
  });
});

describe("payslips from Tally's figures", () => {
  it("keep Tally's lines and totals, and file each into the app's columns", () => {
    const slip = payslipFromTally("2026-11", [
      { name: "Basic", kind: "earning", amount: 30000_00 },
      { name: "House Rent Allowance", kind: "earning", amount: 12000_00 },
      { name: "Sales Commission", kind: "earning", amount: 5000_00 },
      { name: "Conveyance", kind: "earning", amount: 1600_00 },
      { name: "Provident Fund", kind: "deduction", amount: 3600_00 },
      { name: "Professional Tax", kind: "deduction", amount: 200_00 },
      { name: "TDS", kind: "deduction", amount: 1000_00 },
      { name: "Salary Advance", kind: "deduction", amount: 5000_00 },
    ]);
    expect([slip.gross, slip.deductions, slip.net]).toEqual([48600_00, 9800_00, 38800_00]);
    expect([slip.basic, slip.hra, slip.commission, slip.special]).toEqual([30000_00, 12000_00, 5000_00, 1600_00]);
    expect([slip.pf, slip.pt, slip.tds, slip.other]).toEqual([3600_00, 200_00, 1000_00, 5000_00]);
    expect(slip.source).toBe("tally");
    expect(payslipLines(slip)[3]).toEqual({ name: "Conveyance", kind: "earning", amount: 1600_00 });
  });

  it("add up by pay head on quarterly statements, alongside months the app calculated", () => {
    const tally = payslipFromTally("2026-11", [
      { name: "Basic", kind: "earning", amount: 30000_00 },
      { name: "Conveyance", kind: "earning", amount: 1600_00 },
    ]);
    const calculated = { basic: 30000_00, hra: 12000_00, special: 18000_00, commission: 0, incentive: 0, pf: 3600_00, pt: 200_00, tds: 0, other: 0, daysInMonth: 31, daysPaid: 31 };
    const sum = sumComponents([calculated, tally]);
    expect(sum.lines?.find((l) => l.name === "Basic")?.amount).toBe(60000_00);
    expect(sum.lines?.find((l) => l.name === "Conveyance")?.amount).toBe(1600_00);
    expect(sum.lines?.find((l) => l.name === "House rent allowance")?.amount).toBe(12000_00);
    expect(sum.gross).toBe(60000_00 + 12000_00 + 18000_00 + 1600_00);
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
      TALLY_PAYROLL_VOUCHER_TYPES: "Payroll, Salary",
    });
  });

  it("is read-only exports of the pay heads and three months of each payroll voucher type, uploaded together", async () => {
    const { requestsFor, periodsOfRequest, reportOfRequest } = await import("@/server/tally/requests");
    const requests = requestsFor("payroll", "2026-12-16");
    expect(requests.map((r) => r.id)).toEqual(["payheads", "vouchers|Payroll|2026-10|2026-12", "vouchers|Salary|2026-10|2026-12"]);
    for (const r of requests) {
      expect(r.body).toMatch(/<TALLYREQUEST>Export/);
      expect(r.body).not.toMatch(/Import|ACTION=|<FUNCTION|ISMODIFY="Yes"/);
      expect(r.body).toContain("<SVCURRENTCOMPANY>Pat Michaels Developers LLP &amp; Co</SVCURRENTCOMPANY>");
      expect(r.batch).toBe("payroll");
      expect(r.timeoutSec).toBeGreaterThan(0);
      expect(reportOfRequest(r.id)).toBe("payroll");
    }
    expect(requests[1]!.label).toBe("Payroll vouchers, Oct 2026 – Dec 2026");
    expect(requests[1]!.body).toContain("<SVFROMDATE>20261001</SVFROMDATE>");
    expect(requests[1]!.body).toContain("<SVTODATE>20261231</SVTODATE>");
    expect(periodsOfRequest("vouchers|Payroll|2026-11|2027-01")).toEqual(["2026-11", "2026-12", "2027-01"]);
    expect(periodsOfRequest("payheads")).toBeNull();
    expect(reportOfRequest("something else")).toBeNull();
  });
});
