import "server-only";
import { tallyBooksState } from "../services/finance-tally";
import { ingestMasters, ingestMonth, OFFLINE, updateBooksSummary, type BooksSummary, type ReportOutcome } from "./books-sync";
import { TALLY_OFFLINE } from "./parse";
import { reportOfRequest, type TallyResult } from "./requests";
import { MASTERS_KEY, monthOfKey } from "./schedule";
import { noteAgent } from "./state";

export type { TallyResult } from "./requests";

export interface TallySyncSummary {
  ok: boolean;
  message: string;
  warnings?: string[];
  /** When a reply had nothing the app could read: its layout (tag names only, no values). */
  layout?: string[];
  books?: BooksSummary;
  /** How each report in the upload went ("masters", "daybook|2026-04"), for the sync program's log. */
  reports?: { key: string; ok: boolean; message: string; offline?: boolean }[];
}

/**
 * What the sync program uploaded, for the Finance page: a single report (version 2 uploads each as soon as TallyPrime
 * has answered) or a whole run (older versions). Each report is read and stored on its own — the group, ledger and pay
 * head lists, each month of the Day Book — so one failing holds none of the others back, and each records how it went.
 * Payroll isn't read from Tally: payslips are calculated in the app.
 */
export async function ingestTallySync(results: TallyResult[], agent: { version?: string; host?: string }): Promise<TallySyncSummary> {
  const at = new Date().toISOString();
  const offline = results.some((r) => !r.ok && TALLY_OFFLINE.test(r.error ?? ""));
  await noteAgent({ lastSeenAt: at, version: agent.version, host: agent.host, ...(results.some((r) => r.ok) ? { tallyAnsweredAt: at } : {}), ...(offline ? { tallyOfflineAt: at } : {}) });
  if (!results.length) return { ok: true, message: "Nothing was due", reports: [] };

  const byReport = new Map<string, TallyResult[]>();
  for (const r of results) {
    const key = reportOfRequest(r.id);
    if (key) byReport.set(key, [...(byReport.get(key) ?? []), r]);
  }
  // A pay head list on its own is what an older plan asked for with the payroll, which isn't read any more.
  if (!byReport.get(MASTERS_KEY)?.some((r) => r.id === "groups" || r.id === "ledgers")) byReport.delete(MASTERS_KEY);
  if (!byReport.size) {
    if (offline) return { ok: false, message: OFFLINE, reports: [] };
    return { ok: true, message: "Payroll isn't read from TallyPrime any more: payslips are calculated in the app", reports: [] };
  }

  const outcomes: ReportOutcome[] = [];
  const masters = byReport.get(MASTERS_KEY);
  if (masters) outcomes.push(await ingestMasters(masters));
  const months = [...byReport.keys()].filter((k) => monthOfKey(k)).sort();
  if (months.length) {
    const legacy = (await tallyBooksState()).hashes;
    for (const key of months) outcomes.push(await ingestMonth(byReport.get(key)![0]!, legacy[monthOfKey(key)!]));
  }
  const books = await updateBooksSummary(outcomes);
  return {
    ok: books.ok,
    message: books.message,
    warnings: books.warnings,
    layout: books.layout,
    books,
    reports: outcomes.map((o) => ({ key: o.key, ok: o.ok, message: o.message, ...(o.offline ? { offline: true } : {}) })),
  };
}
