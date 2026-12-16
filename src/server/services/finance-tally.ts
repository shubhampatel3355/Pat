import "server-only";
import type { TallyLedgerKind } from "@/generated/prisma/enums";
import { dateToIso, financialYear, fyMonths, fyOfIso, isoToDate, monthLabel, type FinancialYear } from "@/lib/dates";
import { financePeriod, PAYROLL_CATEGORY, sharePct } from "@/lib/finance";
import { toPaise } from "@/lib/money";
import { db } from "../db";
import { env } from "../env";
import type { FinanceOverview, LedgerRowDto, MonthPoint, Receivables } from "./finance";

/**
 * The Finance page from TallyPrime's books (synced by the program on the Tally PC; see src/server/tally/books-sync.ts).
 *
 * Revenue  = Sales Accounts and Direct Incomes in the period (excl. GST, net of credit notes, as Tally posts them).
 * Other income = Indirect Incomes. Expenses = Direct and Indirect Expenses and Purchase Accounts.
 * Profit   = revenue + other income − expenses (Tally's profit and loss, before stock).
 * Collections = money into bank and cash (transfers between them left out). Payroll = salary and pay head expenses.
 * Receivables = what Sundry Debtors owe today.
 */

export const TALLY_BOOKS_SETTING = "tally.books";

export interface TallyBooksState {
  /** The latest time the Tally PC sent the books, successful or not. */
  attempt: { at: string; ok: boolean; message: string } | null;
  /** The latest sync that stored the books. */
  success: { at: string; months: string[]; vouchers: number; ledgers: number; warnings: string[] } | null;
  /** Last financial year's months are read once a day: when they last were. */
  previousYear: { fy: string; at: string } | null;
  /** A fingerprint of each month's vouchers as stored, so a month that hasn't changed isn't rewritten. */
  hashes: Record<string, string>;
}

export async function tallyBooksState(): Promise<TallyBooksState> {
  const row = await db.setting.findUnique({ where: { key: TALLY_BOOKS_SETTING } });
  const v = (row?.value ?? {}) as Partial<TallyBooksState>;
  return { attempt: v.attempt ?? null, success: v.success ?? null, previousYear: v.previousYear ?? null, hashes: v.hashes ?? {} };
}

/** Finance shows TallyPrime's books once the Tally PC has sent them (and the sync is turned on); until then, the app's own. */
export async function financeFromTally(): Promise<boolean> {
  if (!env().TALLY_SYNC_TOKEN) return false;
  return Boolean((await tallyBooksState()).success);
}

/** Whether this sync should also read last year's months (once a day, and whenever the year has turned). */
export async function booksNeedPreviousYear(today: string): Promise<boolean> {
  const prev = (await tallyBooksState()).previousYear;
  const fy = financialYear(fyOfIso(today).startYear - 1).key;
  return !prev || prev.fy !== fy || Date.now() - Date.parse(prev.at) > 24 * 3600 * 1000;
}

// ── Figures ───────────────────────────────────────────────────────────────────

interface BookSums {
  revenue: number;
  otherIncome: number;
  expenses: number;
  payroll: number;
  expenseByCategory: Map<string, number>;
  incomeByCategory: Map<string, number>;
  months: Map<string, { revenue: number; expense: number; payroll: number; collections: number }>;
  collections: number;
  /** Sundry Debtors debited (billed) and credited (collected) in the period. */
  billed: number;
  collected: number;
}

async function bookSums(fromIso: string, toIso: string): Promise<BookSums> {
  const from = isoToDate(fromIso);
  const to = isoToDate(toIso);
  const [rows, money, debtors] = await Promise.all([
    db.$queryRaw<{ kind: TallyLedgerKind | null; payroll: boolean | null; ledger: string; month: string; total: bigint }[]>`
      SELECT l.kind::text AS kind, l.payroll, v.ledger, to_char(v.date, 'YYYY-MM') AS month, SUM(v.amount_paise)::bigint AS total
      FROM tally_voucher_lines v LEFT JOIN tally_ledgers l ON l.name = v.ledger
      WHERE v.date BETWEEN ${from} AND ${to} AND l.kind IN ('REVENUE', 'OTHER_INCOME', 'EXPENSE')
      GROUP BY 1, 2, 3, 4`,
    // Money in: bank and cash debited, in vouchers that aren't only a transfer between bank and cash.
    db.$queryRaw<{ month: string; total: bigint }[]>`
      SELECT to_char(v.date, 'YYYY-MM') AS month, SUM(-v.amount_paise)::bigint AS total
      FROM tally_voucher_lines v JOIN tally_ledgers l ON l.name = v.ledger AND l.kind = 'CASH'
      WHERE v.date BETWEEN ${from} AND ${to} AND v.amount_paise < 0
        AND EXISTS (
          SELECT 1 FROM tally_voucher_lines o LEFT JOIN tally_ledgers ol ON ol.name = o.ledger
          WHERE o.voucher_id = v.voucher_id AND ol.kind IS DISTINCT FROM 'CASH'
        )
      GROUP BY 1`,
    db.$queryRaw<{ billed: bigint | null; collected: bigint | null }[]>`
      SELECT SUM(CASE WHEN v.amount_paise < 0 THEN -v.amount_paise ELSE 0 END)::bigint AS billed,
             SUM(CASE WHEN v.amount_paise > 0 THEN v.amount_paise ELSE 0 END)::bigint AS collected
      FROM tally_voucher_lines v JOIN tally_ledgers l ON l.name = v.ledger AND l.kind = 'DEBTOR'
      WHERE v.date BETWEEN ${from} AND ${to}`,
  ]);
  const sums: BookSums = {
    revenue: 0,
    otherIncome: 0,
    expenses: 0,
    payroll: 0,
    expenseByCategory: new Map(),
    incomeByCategory: new Map(),
    months: new Map(),
    collections: 0,
    billed: Number(debtors[0]?.billed ?? 0),
    collected: Number(debtors[0]?.collected ?? 0),
  };
  const month = (m: string) => {
    const point = sums.months.get(m) ?? { revenue: 0, expense: 0, payroll: 0, collections: 0 };
    sums.months.set(m, point);
    return point;
  };
  const add = (map: Map<string, number>, key: string, paise: number) => map.set(key, (map.get(key) ?? 0) + paise);
  for (const r of rows) {
    // Tally writes credits as positive amounts: income is credited, expenses debited.
    const paise = Number(r.total);
    if (r.kind === "REVENUE" || r.kind === "OTHER_INCOME") {
      if (r.kind === "REVENUE") {
        sums.revenue += paise;
        month(r.month).revenue += paise;
      } else sums.otherIncome += paise;
      add(sums.incomeByCategory, r.ledger, paise);
    } else {
      sums.expenses -= paise;
      month(r.month).expense -= paise;
      add(sums.expenseByCategory, r.payroll ? PAYROLL_CATEGORY : r.ledger, -paise);
      if (r.payroll) {
        sums.payroll -= paise;
        month(r.month).payroll -= paise;
      }
    }
  }
  for (const r of money) {
    sums.collections += Number(r.total);
    month(r.month).collections += Number(r.total);
  }
  return sums;
}

const sorted = (m: Map<string, number>) =>
  [...m]
    .filter(([, paise]) => paise !== 0)
    .map(([category, paise]) => ({ category, paise }))
    .sort((a, b) => b.paise - a.paise);

/** What Sundry Debtors owe today (debit balances), biggest first. Tally keeps no due dates here, so there's no ageing. */
async function tallyReceivables(billed: number, collected: number): Promise<Receivables> {
  const debtors = await db.tallyLedger.findMany({ where: { kind: "DEBTOR", balancePaise: { lt: 0 } }, orderBy: { balancePaise: "asc" } });
  const open = debtors.map((d) => {
    const owed = -toPaise(d.balancePaise);
    return { id: `tally:${d.name}`, number: "", payeeName: d.name, issueDate: "", dueDate: null, totalPaise: owed, paidPaise: 0, creditedPaise: 0, outstandingPaise: owed, daysOverdue: 0, bucket: 0 as const };
  });
  const collectedOfBilled = Math.min(collected, billed);
  return {
    open,
    outstandingPaise: open.reduce((a, r) => a + r.outstandingPaise, 0),
    overduePaise: 0,
    overdueCount: 0,
    ageing: [],
    billedPaise: billed,
    collectedPaise: collectedOfBilled,
    collectedPct: sharePct(collectedOfBilled, billed),
  };
}

export async function tallyFinanceOverview(fy: FinancialYear, today: string): Promise<FinanceOverview> {
  const period = financePeriod(fy, today);
  const [now, prev, state] = await Promise.all([bookSums(period.from, period.to), bookSums(period.prevFrom, period.prevTo), tallyBooksState()]);
  const receivables = await tallyReceivables(now.billed, now.collected);
  const series = (value: (m: string) => number): MonthPoint[] => fyMonths(fy).map((m) => ({ month: m, label: monthLabel(Number(m.slice(5))), paise: value(m) }));
  const point = (m: string) => now.months.get(m);
  const profit = now.revenue + now.otherIncome - now.expenses;
  return {
    source: "tally",
    syncedAt: state.success?.at ?? null,
    period,
    billing: { invoiceCount: 0, invoiceFeesPaise: 0, invoiceTotalPaise: 0, creditCount: 0, creditFeesPaise: 0, creditTotalPaise: 0 },
    revenue: { paise: now.revenue, prevPaise: prev.revenue, months: series((m) => point(m)?.revenue ?? 0) },
    otherIncomePaise: now.otherIncome,
    incomeByCategory: sorted(now.incomeByCategory),
    expenses: { paise: now.expenses, prevPaise: prev.expenses, byCategory: sorted(now.expenseByCategory), months: series((m) => point(m)?.expense ?? 0) },
    profit: { paise: profit, prevPaise: prev.revenue + prev.otherIncome - prev.expenses, marginPct: sharePct(profit, now.revenue + now.otherIncome) },
    collections: { paise: now.collections, prevPaise: prev.collections, months: series((m) => point(m)?.collections ?? 0) },
    payroll: { paise: now.payroll, prevPaise: prev.payroll, months: series((m) => point(m)?.payroll ?? 0), pctOfRevenue: sharePct(now.payroll, now.revenue) },
    receivables,
  };
}

// ── Vouchers ──────────────────────────────────────────────────────────────────

/** Financial years that have Tally vouchers, newest first (always includes the current one). */
export async function tallyFinanceYears(today: string): Promise<FinancialYear[]> {
  const current = fyOfIso(today).startYear;
  const first = await db.tallyVoucher.findFirst({ orderBy: { date: "asc" }, select: { date: true } });
  const start = first ? Math.max(current - 9, Math.min(current, fyOfIso(dateToIso(first.date)).startYear)) : current;
  return Array.from({ length: current - start + 1 }, (_, i) => financialYear(current - i));
}

type VoucherWithLines = Awaited<ReturnType<typeof voucherPage>>[number];

function voucherPage(from: Date, to: Date, skip: number, take: number) {
  return db.tallyVoucher.findMany({
    where: { date: { gte: from, lte: to } },
    orderBy: [{ date: "desc" }, { type: "asc" }, { number: "desc" }],
    skip,
    take,
    include: { lines: { select: { ledger: true, amountPaise: true } } },
  });
}

/**
 * A voucher as a row of Recent entries: money in or out of bank and cash when it moves any, otherwise its effect on
 * profit (a sales invoice, an expense booked to a supplier). Transfers between bank and cash, and adjustments between
 * balance-sheet ledgers, aren't income or expenses, so they aren't listed.
 */
export function entryOfVoucher(v: VoucherWithLines, kinds: Map<string, TallyLedgerKind>): LedgerRowDto | null {
  let moneyIn = 0;
  let moneyOut = 0;
  let pnl = 0;
  let debits = 0;
  let other = false;
  const cash = new Set<string>();
  for (const l of v.lines) {
    const amount = toPaise(l.amountPaise);
    const kind = kinds.get(l.ledger) ?? "OTHER";
    if (amount < 0) debits -= amount;
    if (kind === "CASH") {
      if (amount < 0) moneyIn -= amount;
      else moneyOut += amount;
      cash.add(l.ledger);
    } else other = true;
    if (kind === "REVENUE" || kind === "OTHER_INCOME" || kind === "EXPENSE") pnl += amount;
  }
  const money = other && (moneyIn > 0 || moneyOut > 0);
  if (!money && pnl === 0) return null;
  const net = money ? moneyIn - moneyOut : pnl;
  return {
    id: v.id,
    type: net >= 0 ? "INCOME" : "EXPENSE",
    date: dateToIso(v.date),
    description: v.narration || [v.type, v.number].filter(Boolean).join(" "),
    category: v.type,
    party: v.party,
    mode: money ? [...cash].join(", ") : "",
    amountPaise: money ? Math.abs(net) : debits,
    source: "tally",
    recordedBy: "TallyPrime",
  };
}

/** Tally's vouchers in the period as ledger rows, newest first (all of them when `take` isn't given). */
export async function tallyEntries(fromIso: string, toIso: string, take?: number): Promise<LedgerRowDto[]> {
  const kinds = new Map((await db.tallyLedger.findMany({ select: { name: true, kind: true } })).map((l) => [l.name, l.kind]));
  const from = isoToDate(fromIso);
  const to = isoToDate(toIso);
  const size = take ? Math.max(take * 3, 60) : 2000;
  const out: LedgerRowDto[] = [];
  for (let skip = 0; ; skip += size) {
    const page = await voucherPage(from, to, skip, size);
    for (const v of page) {
      const row = entryOfVoucher(v, kinds);
      if (row) out.push(row);
      if (take && out.length >= take) return out;
    }
    if (page.length < size) return out;
  }
}
