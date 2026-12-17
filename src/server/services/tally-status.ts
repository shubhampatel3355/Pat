import "server-only";
import { isoDateIST } from "@/lib/dates";
import { shortMonthLabel } from "@/lib/payroll";
import { bookRange, dayBookKey, freshness, isDue, MASTERS_KEY, monthOfKey, monthsStored, PAYROLL_KEY, RUN_EVERY, SCHEDULE, streamOf, type Freshness, type Stream } from "../tally/schedule";
import { agentState, reportStates, type StoredReport } from "../tally/state";
import { tallyBooksState } from "./finance-tally";
import { tallySyncState } from "./payroll";

/**
 * The TallyPrime sync as the integration panel in Settings shows it: whether the Tally PC is in touch, how fresh each
 * kind of report is, how far the history has been copied, and what failed. Times and counts only, never amounts.
 */

export type { Freshness } from "../tally/schedule";

export interface TallyStreamDto {
  stream: Stream;
  label: string;
  schedule: string;
  lastSuccessAt: string | null;
  freshness: Freshness;
  /** The latest attempt failed (Failed reports says why). */
  failing: boolean;
  /** Earlier months, until each has been read once: how many have. */
  partly?: { done: number; total: number };
}

export interface TallyFailedReportDto {
  key: string;
  label: string;
  failures: number;
  error: string;
  at: string | null;
  /** Asked for again at the first run after this (unless Retry is pressed). */
  retryAt: string | null;
}

export interface TallyStatusDto {
  connection: {
    /** waiting: never heard from; silent: not for over an hour; tally-offline: the PC is, but TallyPrime isn't answering it. */
    state: "waiting" | "connected" | "tally-offline" | "silent";
    lastSeenAt: string | null;
    version: string | null;
    host: string | null;
    /** The Tally PC still runs a sync program from before version 2 (it can't upload as it goes). */
    outdated: boolean;
  };
  payrollSyncedAt: string | null;
  accountsSyncedAt: string | null;
  streams: TallyStreamDto[];
  /** Day Book months from April of last financial year to this month, and how many are in. */
  backfill: { done: number; total: number; from: string; to: string };
  reports: { total: number; upToDate: number; due: number; failed: number };
  failed: TallyFailedReportDto[];
  lastError: { label: string; message: string; at: string } | null;
  /** Sync now or Retry was pressed and the Tally PC hasn't picked it up yet. */
  requestedAt: string | null;
  /** The program runs every 30 minutes: when it is next expected. */
  nextRunBy: string | null;
}

export function reportLabel(key: string): string {
  if (key === PAYROLL_KEY) return "Payroll and pay heads";
  if (key === MASTERS_KEY) return "Groups and ledgers";
  const month = monthOfKey(key);
  return month ? `Day Book, ${shortMonthLabel(month)}` : key;
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const latest = (...ds: (Date | null | undefined)[]) => ds.reduce<Date | null>((a, d) => (d && (!a || d > a) ? d : a), null);

export async function tallyStatus(now = new Date(), today = isoDateIST(now)): Promise<TallyStatusDto> {
  const [rows, agent, payrollState, booksState] = await Promise.all([reportStates(), agentState(), tallySyncState(), tallyBooksState()]);
  const range = bookRange(today);
  const keys = [PAYROLL_KEY, MASTERS_KEY, ...range.map(dayBookKey)];
  const row = (key: string): StoredReport | undefined => rows.get(key);

  // The connection: when the PC last got in touch, and whether TallyPrime answered it then.
  const seen = agent.lastSeenAt ? new Date(agent.lastSeenAt) : null;
  const offline = agent.tallyOfflineAt && (!agent.tallyAnsweredAt || agent.tallyOfflineAt > agent.tallyAnsweredAt);
  const state = !seen ? "waiting" : now.getTime() - seen.getTime() > 2.5 * RUN_EVERY ? "silent" : offline ? "tally-offline" : "connected";

  const stream = (s: Stream, key: string, label: string): TallyStreamDto => {
    const r = row(key);
    return { stream: s, label, schedule: SCHEDULE[s].label, lastSuccessAt: iso(r?.lastSuccessAt), freshness: freshness(r?.lastSuccessAt ?? null, s, now), failing: Boolean(r?.lastError) };
  };
  const current = range[range.length - 1]!;
  const previous = range[range.length - 2]!;
  const older = range.slice(0, -2).map(dayBookKey);
  const olderRows = older.map(row);
  // History is as fresh as its least recently checked month (and never, until every month has been read once).
  const olderDone = olderRows.filter((r) => r?.lastSuccessAt).length;
  const oldestCheck = olderDone === older.length ? olderRows.reduce<Date | null>((a, r) => (!a || r!.lastSuccessAt! < a ? r!.lastSuccessAt! : a), null) : null;
  const streams: TallyStreamDto[] = [
    stream("payroll", PAYROLL_KEY, "Payroll and pay heads"),
    stream("masters", MASTERS_KEY, "Groups and ledgers"),
    stream("current", dayBookKey(current), `This month's vouchers (${shortMonthLabel(current)})`),
    stream("previous", dayBookKey(previous), `Last month's vouchers (${shortMonthLabel(previous)})`),
    {
      stream: "history",
      label: `Earlier months (${shortMonthLabel(range[0]!)} – ${shortMonthLabel(range[range.length - 3]!)})`,
      schedule: SCHEDULE.history.label,
      lastSuccessAt: iso(oldestCheck),
      freshness: olderDone && !oldestCheck ? "due" : freshness(oldestCheck, "history", now),
      failing: olderRows.some((r) => r?.lastError),
      ...(olderDone && !oldestCheck ? { partly: { done: olderDone, total: older.length } } : {}),
    },
  ];

  let upToDate = 0;
  let due = 0;
  for (const key of keys) {
    const r = row(key);
    if (r?.lastError) continue;
    if (isDue(r, streamOf(key, today), now)) due++;
    else upToDate++;
  }
  const failedRows = keys
    .map(row)
    .filter((r): r is StoredReport => Boolean(r?.lastError))
    .sort((a, b) => (b.lastAttemptAt?.getTime() ?? 0) - (a.lastAttemptAt?.getTime() ?? 0));
  const failed = failedRows.map((r) => ({ key: r.key, label: reportLabel(r.key), failures: r.failures, error: r.lastError!, at: iso(r.lastAttemptAt), retryAt: iso(r.retryAt) }));
  const pending = keys.map(row).filter((r) => r?.requestedAt && (!r.lastAttemptAt || r.requestedAt > r.lastAttemptAt));

  const bookKeys = [MASTERS_KEY, ...range.map(dayBookKey)];
  return {
    connection: { state, lastSeenAt: iso(seen), version: agent.version, host: agent.host, outdated: Boolean(seen) && !(Number(agent.version?.split(".")[0]) >= 2) },
    // Before reports were tracked one by one, the payroll and the books kept their own "last synced".
    payrollSyncedAt: iso(latest(row(PAYROLL_KEY)?.lastSuccessAt, payrollState.success ? new Date(payrollState.success.at) : null)),
    accountsSyncedAt: iso(latest(...bookKeys.map((k) => row(k)?.lastSuccessAt), booksState.success ? new Date(booksState.success.at) : null)),
    streams,
    backfill: { done: monthsStored(range, rows, booksState.hashes).length, total: range.length, from: range[0]!, to: current },
    reports: { total: keys.length, upToDate, due, failed: failed.length },
    failed,
    lastError: failed[0] ? { label: failed[0].label, message: failed[0].error, at: failed[0].at! } : null,
    requestedAt: iso(latest(...pending.map((r) => r!.requestedAt))),
    nextRunBy: seen ? new Date(seen.getTime() + RUN_EVERY).toISOString() : null,
  };
}
