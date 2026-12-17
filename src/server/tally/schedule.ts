import { financialYear, fyMonths, fyOfIso } from "@/lib/dates";

/**
 * What the sync program on the Tally PC is asked for on each run (pure: no database, so it can be tested). It runs every
 * 30 minutes; each report has its own schedule, and only what's due is asked for:
 *
 *   payroll   pay heads and payroll vouchers      every 30 minutes
 *   masters   groups and ledgers                  daily (and as soon as a voucher names a ledger the app doesn't know)
 *   current   this month's Day Book               every 30 minutes
 *   previous  last month's Day Book               daily
 *   history   earlier months, back to April of    once, as the initial backfill (newest first), then checked again
 *             last financial year                 weekly, which brings across changes, cancellations and deletions
 *
 * A report that fails is retried with a growing pause (a closed TallyPrime isn't a failure of the report: it is asked
 * for again at the next run). "Sync now" and "Retry" in the app make reports due at the next run, whatever the schedule.
 */

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export type Stream = "payroll" | "masters" | "current" | "previous" | "history";

/** How often each kind of report is read, and the leeway for a program that runs every 30 minutes give or take. */
export const SCHEDULE: Record<Stream, { every: number; slack: number; label: string }> = {
  payroll: { every: 30 * MINUTE, slack: 5 * MINUTE, label: "Every 30 minutes" },
  masters: { every: DAY, slack: 30 * MINUTE, label: "Daily" },
  current: { every: 30 * MINUTE, slack: 5 * MINUTE, label: "Every 30 minutes" },
  previous: { every: DAY, slack: 30 * MINUTE, label: "Daily" },
  history: { every: 7 * DAY, slack: HOUR, label: "Weekly check" },
};

/** Where a report stands (a row of tally_sync_reports). */
export interface ReportState {
  key: string;
  lastAttemptAt: Date | null;
  lastSuccessAt: Date | null;
  lastError: string | null;
  failures: number;
  retryAt: Date | null;
  requestedAt: Date | null;
}

export const PAYROLL_KEY = "payroll";
export const MASTERS_KEY = "masters";
export const dayBookKey = (month: string) => `daybook|${month}`;
export const monthOfKey = (key: string) => /^daybook\|(\d{4}-\d{2})$/.exec(key)?.[1] ?? null;

const addMonths = (month: string, n: number) => {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y!, m! - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};

/** The Day Book months kept in step with Tally: from April of last financial year to this month. */
export function bookRange(today: string): string[] {
  const fy = fyOfIso(today);
  return [...fyMonths(financialYear(fy.startYear - 1)), ...fyMonths(fy).filter((m) => m <= today.slice(0, 7))];
}

/** This financial year's months so far: the Finance page switches to Tally's books once all of them are in. */
export function currentYearMonths(today: string): string[] {
  return fyMonths(fyOfIso(today)).filter((m) => m <= today.slice(0, 7));
}

/**
 * Which of these Day Book months the app has: read since reports have been tracked one by one, or stored before then
 * (`legacy`, the fingerprints kept at the time).
 */
export function monthsStored(months: string[], states: Map<string, ReportState>, legacy: Record<string, string>): string[] {
  return months.filter((m) => Boolean(states.get(dayBookKey(m))?.lastSuccessAt || legacy[m]));
}

export function streamOf(key: string, today: string): Stream {
  if (key === PAYROLL_KEY) return "payroll";
  if (key === MASTERS_KEY) return "masters";
  const month = monthOfKey(key);
  const current = today.slice(0, 7);
  if (month === current) return "current";
  if (month === addMonths(current, -1)) return "previous";
  return "history";
}

/** Whether a report is due: never read, asked for from the app, or older than its schedule (and not backing off). */
export function isDue(state: ReportState | undefined, stream: Stream, now: Date): boolean {
  if (!state) return true;
  if (state.requestedAt && (!state.lastAttemptAt || state.requestedAt > state.lastAttemptAt)) return true;
  if (state.retryAt && now < state.retryAt) return false;
  if (!state.lastSuccessAt) return true;
  const { every, slack } = SCHEDULE[stream];
  return now.getTime() - state.lastSuccessAt.getTime() >= every - slack;
}

export type Freshness = "fresh" | "due" | "stale" | "never";

/** The program runs every 30 minutes. */
export const RUN_EVERY = 30 * MINUTE;

/** For the integration panel: up to date within its schedule and one run; due within three schedules; out of date after. */
export function freshness(lastSuccessAt: Date | null, stream: Stream, now: Date): Freshness {
  if (!lastSuccessAt) return "never";
  const age = now.getTime() - lastSuccessAt.getTime();
  const { every, slack } = SCHEDULE[stream];
  if (age <= every + RUN_EVERY + slack) return "fresh";
  if (age <= 3 * every + slack) return "due";
  return "stale";
}

/** The pause before a report that failed `failures` times in a row is asked for again: 15 min, 30, 1 h… up to 6 h. */
export function retryDelay(failures: number): number {
  return Math.min(15 * MINUTE * 2 ** Math.max(0, failures - 1), 6 * HOUR);
}

/** Earlier months a run may take on: enough to finish a backfill in an hour or two, small enough to keep runs short. */
export const HISTORY_PER_RUN = 12;
/** Programs before version 2 upload everything at the end of the run and are stopped after 10 minutes: ask for less. */
export const HISTORY_PER_RUN_V1 = 2;

/**
 * The reports due now, in the order they're asked for: the payroll, the ledgers, this month, last month, then earlier
 * months (those never read first, newest first; then the longest unchecked), at most `historyLimit` of them.
 */
export function dueReports(states: Map<string, ReportState>, today: string, now: Date, historyLimit = HISTORY_PER_RUN): { key: string; stream: Stream }[] {
  const due = (key: string) => isDue(states.get(key), streamOf(key, today), now);
  const out: { key: string; stream: Stream }[] = [];
  for (const key of [PAYROLL_KEY, MASTERS_KEY]) if (due(key)) out.push({ key, stream: streamOf(key, today) });
  const months = bookRange(today);
  const recent = months.slice(-2).reverse();
  for (const m of recent) if (due(dayBookKey(m))) out.push({ key: dayBookKey(m), stream: streamOf(dayBookKey(m), today) });
  const older = months
    .slice(0, -2)
    .map((m) => dayBookKey(m))
    .filter(due);
  const never = older.filter((k) => !states.get(k)?.lastSuccessAt).reverse();
  const recheck = older.filter((k) => states.get(k)?.lastSuccessAt).sort((a, b) => states.get(a)!.lastSuccessAt!.getTime() - states.get(b)!.lastSuccessAt!.getTime());
  for (const key of [...never, ...recheck].slice(0, historyLimit)) out.push({ key, stream: "history" });
  return out;
}
