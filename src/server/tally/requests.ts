import "server-only";
import { fyOfIso, isoDateIST } from "@/lib/dates";
import { monthEnd, shortMonthLabel } from "@/lib/payroll";
import { env } from "../env";
import { MASTERS_KEY, monthOfKey } from "./schedule";

/**
 * What the sync program on the Tally PC asks TallyPrime for: the books for the Finance page. The requests live here, not
 * in the program, so they can change with an app deploy; the program refuses anything that isn't an export (it only
 * ever reads from Tally). Payroll isn't read from Tally: payslips are calculated in the app.
 */

/** One of TallyPrime's replies, as the sync program on the Tally PC relays it. */
export interface TallyResult {
  id: string;
  ok: boolean;
  xml?: string;
  error?: string;
}

export interface TallyRequest {
  /** "groups", "ledgers", "payheads" or "daybook|<month>". */
  id: string;
  body: string;
}

/** A request as the sync program gets it (programs before version 2 read only `id` and `body`). */
export interface PlannedRequest extends TallyRequest {
  /** The report it belongs to ("masters" or "daybook|2026-04"): its replies are uploaded together, at once. */
  batch: string;
  /** What the program's progress lines call it. */
  label: string;
  /** How long TallyPrime may take to answer, in seconds. */
  timeoutSec: number;
}

const xmlText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const tallyDate = (iso: string) => iso.replace(/-/g, "");

function company(): string {
  const name = env().TALLY_COMPANY;
  return name ? `<SVCURRENTCOMPANY>${xmlText(name)}</SVCURRENTCOMPANY>` : "";
}

/** Pay heads (ledgers with a pay head type): which expense ledgers are salaries, for the Finance page's payroll figure. */
function payHeadsRequest(): string {
  return `<ENVELOPE>
<HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>PMOS Pay Heads</ID></HEADER>
<BODY><DESC>
<STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>${company()}</STATICVARIABLES>
<TDL><TDLMESSAGE>
<COLLECTION NAME="PMOS Pay Heads" ISMODIFY="No"><TYPE>Ledger</TYPE><FETCH>Name, PayHeadType, PaySlipName</FETCH><FILTER>PMOSIsPayHead</FILTER></COLLECTION>
<SYSTEM TYPE="Formulae" NAME="PMOSIsPayHead">NOT $$IsEmpty:$PayHeadType</SYSTEM>
</TDLMESSAGE></TDL>
</DESC></BODY>
</ENVELOPE>`;
}

/** Groups: which each sits under, and Tally's own name for the predefined ones (kept if a group is renamed). */
function groupsRequest(): string {
  return `<ENVELOPE>
<HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>PMOS Groups</ID></HEADER>
<BODY><DESC>
<STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>${company()}</STATICVARIABLES>
<TDL><TDLMESSAGE>
<COLLECTION NAME="PMOS Groups" ISMODIFY="No"><TYPE>Group</TYPE><FETCH>Name, Parent, IsRevenue, IsDeemedPositive, AffectsGrossProfit</FETCH></COLLECTION>
</TDLMESSAGE></TDL>
</DESC></BODY>
</ENVELOPE>`;
}

/** Every ledger, the group it's under, and its balance today (Tally's period ends today, so the closing balance is today's). */
function ledgersRequest(today: string): string {
  return `<ENVELOPE>
<HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>PMOS Ledgers</ID></HEADER>
<BODY><DESC>
<STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT><SVFROMDATE>${tallyDate(fyOfIso(today).start)}</SVFROMDATE><SVTODATE>${tallyDate(today)}</SVTODATE>${company()}</STATICVARIABLES>
<TDL><TDLMESSAGE>
<COLLECTION NAME="PMOS Ledgers" ISMODIFY="No"><TYPE>Ledger</TYPE><FETCH>Name, Parent, ClosingBalance</FETCH></COLLECTION>
</TDLMESSAGE></TDL>
</DESC></BODY>
</ENVELOPE>`;
}

/** One month of the Day Book: every voucher of every type, in Tally's full voucher XML. */
function dayBookRequest(month: string): string {
  return `<ENVELOPE>
<HEADER><TALLYREQUEST>Export Data</TALLYREQUEST></HEADER>
<BODY><EXPORTDATA><REQUESTDESC>
<REPORTNAME>Day Book</REPORTNAME>
<STATICVARIABLES>
<SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
<SVFROMDATE>${tallyDate(`${month}-01`)}</SVFROMDATE>
<SVTODATE>${tallyDate(monthEnd(month))}</SVTODATE>
${company()}
</STATICVARIABLES>
</REQUESTDESC></EXPORTDATA></BODY>
</ENVELOPE>`;
}

/** The month a Day Book request covered, from its id; null for other requests. */
export const monthOfDayBook = monthOfKey;

/**
 * The report a request belongs to: "masters" (the group, ledger and pay head lists) or a Day Book month. Anything else
 * (an older program's payroll vouchers) isn't read.
 */
export function reportOfRequest(id: string): string | null {
  if (id === "groups" || id === "ledgers" || id === "payheads") return MASTERS_KEY;
  return monthOfKey(id) ? id : null;
}

/** What TallyPrime is asked for to read a report ("masters" or "daybook|<month>"). */
export function requestsFor(report: string, today = isoDateIST()): PlannedRequest[] {
  if (report === MASTERS_KEY) {
    return [
      { id: "groups", body: groupsRequest(), batch: report, label: "Groups", timeoutSec: 120 },
      { id: "ledgers", body: ledgersRequest(today), batch: report, label: "Ledgers and balances", timeoutSec: 300 },
      { id: "payheads", body: payHeadsRequest(), batch: report, label: "Pay heads", timeoutSec: 120 },
    ];
  }
  const month = monthOfKey(report);
  if (!month) return [];
  // A busy month's Day Book is the slowest thing TallyPrime is asked for.
  return [{ id: report, body: dayBookRequest(month), batch: report, label: `Day Book, ${shortMonthLabel(month)}`, timeoutSec: 600 }];
}
