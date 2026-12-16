/**
 * TallyPrime's replies for the books (groups, ledgers, a day of the Day Book), in Tally's XML layout, for the unit
 * tests and the end-to-end sync test. One day's figures, all on `date` ("YYYYMMDD"):
 *
 *   Sales PM/0012       Acme Realty Dr 3,54,000 · Brokerage Income Cr 3,00,000 · CGST Cr 27,000 · SGST Cr 27,000
 *   Sales PM/0013       (item invoice) Brigade Estates Dr 23,600 · Sales – Services Cr 20,000 · IGST Cr 3,600
 *   Receipt 7           HDFC Bank Dr 2,00,000 · Acme Realty Cr 2,00,000
 *   Receipt 8           HDFC Bank Dr 1,500 · Interest Received Cr 1,500
 *   Payment 31          Office Rent Dr 50,000 · HDFC Bank Cr 50,000
 *   Payment 32          Advertisement Dr 20,000 · HDFC Bank Cr 20,000
 *   Contra 3            Cash Dr 10,000 · HDFC Bank Cr 10,000            (a transfer: not income, not an expense)
 *   Payroll 9           Basic Pay Dr 60,000 · Salary Payable Cr 60,000
 *   Payment 33          cancelled
 *
 * Revenue 3,20,000 · other income 1,500 · expenses 1,30,000 (payroll 60,000) · profit 1,91,500 · collections 2,01,500.
 * Receivables (balances today): Acme 1,54,000 + Brigade 23,600 = 1,77,600; Sobha's advance isn't owed to us.
 */

export const TALLY_GROUPS = `<ENVELOPE><HEADER><VERSION>1</VERSION><STATUS>1</STATUS></HEADER><BODY><DESC></DESC><DATA><COLLECTION>
<GROUP NAME="Income Accounts" RESERVEDNAME="Sales Accounts"><PARENT>&#4; Primary</PARENT><ISREVENUE>Yes</ISREVENUE><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AFFECTSGROSSPROFIT>Yes</AFFECTSGROSSPROFIT></GROUP>
<GROUP NAME="Indirect Incomes" RESERVEDNAME="Indirect Incomes"><PARENT>&#4; Primary</PARENT><ISREVENUE>Yes</ISREVENUE><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AFFECTSGROSSPROFIT>No</AFFECTSGROSSPROFIT></GROUP>
<GROUP NAME="Indirect Expenses" RESERVEDNAME="Indirect Expenses"><PARENT>&#4; Primary</PARENT><ISREVENUE>Yes</ISREVENUE><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AFFECTSGROSSPROFIT>No</AFFECTSGROSSPROFIT></GROUP>
<GROUP NAME="Salary Expenses" RESERVEDNAME=""><PARENT>Indirect Expenses</PARENT><ISREVENUE>Yes</ISREVENUE><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE></GROUP>
<GROUP NAME="Office Expenses" RESERVEDNAME=""><PARENT>Indirect Expenses</PARENT></GROUP>
<GROUP NAME="Current Assets" RESERVEDNAME="Current Assets"><PARENT>&#4; Primary</PARENT><ISREVENUE>No</ISREVENUE><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE></GROUP>
<GROUP NAME="Sundry Debtors" RESERVEDNAME="Sundry Debtors"><PARENT>Current Assets</PARENT></GROUP>
<GROUP NAME="Bank Accounts" RESERVEDNAME="Bank Accounts"><PARENT>Current Assets</PARENT></GROUP>
<GROUP NAME="Cash-in-Hand" RESERVEDNAME="Cash-in-Hand"><PARENT>Current Assets</PARENT></GROUP>
<GROUP NAME="Current Liabilities" RESERVEDNAME="Current Liabilities"><PARENT>&#4; Primary</PARENT><ISREVENUE>No</ISREVENUE><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE></GROUP>
<GROUP NAME="Duties &amp; Taxes" RESERVEDNAME="Duties &amp; Taxes"><PARENT>Current Liabilities</PARENT></GROUP>
</COLLECTION></DATA></BODY></ENVELOPE>`;

const ledger = (name: string, parent: string, balance: string) => `<LEDGER NAME="${name}" RESERVEDNAME=""><PARENT>${parent}</PARENT><CLOSINGBALANCE>${balance}</CLOSINGBALANCE></LEDGER>`;

export const TALLY_LEDGERS = `<ENVELOPE><HEADER><VERSION>1</VERSION><STATUS>1</STATUS></HEADER><BODY><DESC></DESC><DATA><COLLECTION>
${ledger("Brokerage Income", "Income Accounts", "300000.00")}
${ledger("Sales &#8211; Services", "Income Accounts", "20000.00")}
${ledger("Interest Received", "Indirect Incomes", "1500.00")}
${ledger("Office Rent", "Office Expenses", "-50000.00")}
${ledger("Advertisement", "Indirect Expenses", "-20000.00")}
${ledger("Basic Pay", "Salary Expenses", "-60000.00")}
${ledger("Acme Realty Pvt Ltd", "Sundry Debtors", "-154000.00")}
${ledger("Brigade Estates", "Sundry Debtors", "-23600.00")}
${ledger("Sobha Ltd", "Sundry Debtors", "5000.00")}
${ledger("HDFC Bank", "Bank Accounts", "-121500.00")}
${ledger("Cash", "Cash-in-Hand", "-10000.00")}
${ledger("Output CGST", "Duties &amp; Taxes", "27000.00")}
${ledger("Output SGST", "Duties &amp; Taxes", "27000.00")}
${ledger("Output IGST", "Duties &amp; Taxes", "3600.00")}
${ledger("Salary Payable", "Current Liabilities", "60000.00")}
</COLLECTION></DATA></BODY></ENVELOPE>`;

const entry = (name: string, amount: string, tag = "ALLLEDGERENTRIES.LIST") =>
  `<${tag}><LEDGERNAME>${name}</LEDGERNAME><ISDEEMEDPOSITIVE>${amount.startsWith("-") ? "Yes" : "No"}</ISDEEMEDPOSITIVE><AMOUNT>${amount}</AMOUNT>` +
  (amount.startsWith("-") ? `<BILLALLOCATIONS.LIST><NAME>Bill</NAME><AMOUNT>${amount}</AMOUNT></BILLALLOCATIONS.LIST>` : "") +
  `</${tag}>`;

const voucher = (date: string, type: string, number: string, party: string, narration: string, body: string, cancelled = false) =>
  `<TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER REMOTEID="r-${type}-${number}" VCHTYPE="${type}" ACTION="Create" OBJVIEW="Accounting Voucher View">
<DATE>${date}</DATE><GUID>g-${type}-${number}</GUID><NARRATION>${narration}</NARRATION><VOUCHERTYPENAME>${type}</VOUCHERTYPENAME><VOUCHERNUMBER>${number}</VOUCHERNUMBER>
<PARTYLEDGERNAME>${party}</PARTYLEDGERNAME><ISCANCELLED>${cancelled ? "Yes" : "No"}</ISCANCELLED><ISOPTIONAL>No</ISOPTIONAL>
${body}</VOUCHER></TALLYMESSAGE>`;

/** One day's Day Book (see the table above). */
export function tallyDayBook(date: string): string {
  return `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME></REQUESTDESC><REQUESTDATA>
${voucher(date, "Sales", "PM/0012", "Acme Realty Pvt Ltd", "Brokerage for the Prestige lease", entry("Acme Realty Pvt Ltd", "-354000.00") + entry("Brokerage Income", "300000.00") + entry("Output CGST", "27000.00") + entry("Output SGST", "27000.00"))}
${voucher(
  date,
  "Sales",
  "PM/0013",
  "Brigade Estates",
  "",
  `<ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>Advisory</STOCKITEMNAME><AMOUNT>20000.00</AMOUNT><ACCOUNTINGALLOCATIONS.LIST><LEDGERNAME>Sales &#8211; Services</LEDGERNAME><AMOUNT>20000.00</AMOUNT></ACCOUNTINGALLOCATIONS.LIST></ALLINVENTORYENTRIES.LIST>` +
    entry("Brigade Estates", "-23600.00", "LEDGERENTRIES.LIST") +
    entry("Output IGST", "3600.00", "LEDGERENTRIES.LIST"),
)}
${voucher(date, "Receipt", "7", "Acme Realty Pvt Ltd", "Part payment\n  for PM/0012", entry("HDFC Bank", "-200000.00") + entry("Acme Realty Pvt Ltd", "200000.00"))}
${voucher(date, "Receipt", "8", "", "FD interest", entry("HDFC Bank", "-1500.00") + entry("Interest Received", "1500.00"))}
${voucher(date, "Payment", "31", "Office Rent", "December office rent", entry("Office Rent", "-50000.00") + entry("HDFC Bank", "50000.00"))}
${voucher(date, "Payment", "32", "Advertisement", "Listing ads", entry("Advertisement", "-20000.00") + entry("HDFC Bank", "20000.00"))}
${voucher(date, "Contra", "3", "", "Cash withdrawal", entry("Cash", "-10000.00") + entry("HDFC Bank", "10000.00"))}
${voucher(date, "Payroll", "9", "", "Salaries", entry("Basic Pay", "-60000.00") + entry("Salary Payable", "60000.00"))}
${voucher(date, "Payment", "33", "Office Rent", "Entered twice", entry("Office Rent", "-50000.00") + entry("HDFC Bank", "50000.00"), true)}
</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
}

/** A Day Book month with nothing in it. */
export const TALLY_EMPTY_DAY_BOOK = `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME></REQUESTDESC><REQUESTDATA></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
