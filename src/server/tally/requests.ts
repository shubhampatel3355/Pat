import "server-only";
import { isoDateIST } from "@/lib/dates";
import { monthEnd } from "@/lib/payroll";
import { env } from "../env";

/**
 * What the sync program on the Tally PC asks TallyPrime for. The requests live here, not in the program, so they can
 * change with an app deploy; the program refuses anything that isn't an export (it only ever reads from Tally).
 */

export interface TallyRequest {
  /** "payheads", or "vouchers|<voucher type>|<first month>|<last month>". */
  id: string;
  body: string;
}

/** Months the sync reads: this month and the two before, as salaries are usually entered after the month ends. */
export const SYNC_MONTHS = 3;

export function syncPeriods(today = isoDateIST()): string[] {
  const [y, m] = today.slice(0, 7).split("-").map(Number);
  return Array.from({ length: SYNC_MONTHS }, (_, i) => {
    const d = new Date(Date.UTC(y!, m! - 1 - i, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  }).reverse();
}

const xmlText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const tallyDate = (iso: string) => iso.replace(/-/g, "");

function company(): string {
  const name = env().TALLY_COMPANY;
  return name ? `<SVCURRENTCOMPANY>${xmlText(name)}</SVCURRENTCOMPANY>` : "";
}

/** Pay heads (ledgers with a pay head type): which are earnings, deductions or employer costs, and their payslip names. */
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

/** Every voucher of one type between two dates, in Tally's full voucher XML (the Voucher Register report). */
function vouchersRequest(type: string, from: string, to: string): string {
  return `<ENVELOPE>
<HEADER><TALLYREQUEST>Export Data</TALLYREQUEST></HEADER>
<BODY><EXPORTDATA><REQUESTDESC>
<REPORTNAME>Voucher Register</REPORTNAME>
<STATICVARIABLES>
<SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
<SVFROMDATE>${tallyDate(from)}</SVFROMDATE>
<SVTODATE>${tallyDate(to)}</SVTODATE>
<VOUCHERTYPENAME>${xmlText(type)}</VOUCHERTYPENAME>
${company()}
</STATICVARIABLES>
</REQUESTDESC></EXPORTDATA></BODY>
</ENVELOPE>`;
}

export function voucherTypes(): string[] {
  return env()
    .TALLY_PAYROLL_VOUCHER_TYPES.split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}

export function tallyRequests(today = isoDateIST()): TallyRequest[] {
  const periods = syncPeriods(today);
  const first = periods[0]!;
  const last = periods[periods.length - 1]!;
  return [
    { id: "payheads", body: payHeadsRequest() },
    ...voucherTypes().map((type) => ({ id: `vouchers|${type}|${first}|${last}`, body: vouchersRequest(type, `${first}-01`, monthEnd(last)) })),
  ];
}

/** The months a vouchers request covered, from its id; null for other requests. */
export function periodsOfRequest(id: string): string[] | null {
  const m = /^vouchers\|.*\|(\d{4}-\d{2})\|(\d{4}-\d{2})$/.exec(id);
  if (!m) return null;
  const out: string[] = [];
  for (let p = m[1]!; p <= m[2]! && out.length < 24; ) {
    out.push(p);
    const [y, mo] = p.split("-").map(Number);
    p = mo === 12 ? `${y! + 1}-01` : `${y}-${String(mo! + 1).padStart(2, "0")}`;
  }
  return out;
}
