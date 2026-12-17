import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { longMonthLabel } from "@/lib/payroll";
import { writeAudit } from "../audit";
import { db, type Tx } from "../db";
import { logger } from "../logger";
import { tallyBooksState } from "../services/finance-tally";
import { generatePayslips, TALLY_SYNC_SETTING, tallySyncState, type TallySyncState } from "../services/payroll";
import { ingestMasters, ingestMonth, OFFLINE, updateBooksSummary, type BooksSummary, type ReportOutcome } from "./books-sync";
import { buildPayslips, errorText, normaliseName, outline, parsePayHeads, parseVouchers, parseXml, TALLY_OFFLINE, tallyError, type PayHead, type Voucher } from "./parse";
import { periodsOfRequest, reportOfRequest, type TallyResult } from "./requests";
import { MASTERS_KEY, monthOfKey, PAYROLL_KEY } from "./schedule";
import { noteAgent, recordOutcome, savePayHeads, storedPayHeads } from "./state";

export type { TallyResult } from "./requests";

export interface TallySyncSummary {
  ok: boolean;
  message: string;
  periods?: string[];
  payslips?: number;
  unlinked?: string[];
  warnings?: string[];
  /** When Tally's reply had no payroll the app could read: its layout (tag names only, no values). */
  layout?: string[];
  /** The books for the Finance page, when the sync included them. */
  books?: BooksSummary;
  /** How each report in the upload went ("payroll", "masters", "daybook|2026-04"), for the sync program's log. */
  reports?: { key: string; ok: boolean; message: string; offline?: boolean }[];
}

function failure(message: string, layout?: string[]): TallySyncSummary {
  return { ok: false, message, ...(layout ? { layout } : {}) };
}

/**
 * What the sync program uploaded: a single report (version 2 uploads each as soon as TallyPrime has answered) or a
 * whole run (older versions). Each report is read and stored on its own — the payroll, the group and ledger lists,
 * each month of the Day Book — so one failing holds none of the others back, and each records how it went.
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
  if (!byReport.size) return failure("The sync had nothing the app knows how to read");

  const reports: NonNullable<TallySyncSummary["reports"]> = [];
  // The payroll first: the pay head list it brings helps class the ledgers.
  const payrollResults = byReport.get(PAYROLL_KEY);
  const payroll = payrollResults ? await ingestPayroll(payrollResults, agent) : null;
  if (payroll) reports.push({ key: PAYROLL_KEY, ok: payroll.ok, message: payroll.message, ...(offlineIn(payrollResults!) ? { offline: true } : {}) });

  const outcomes: ReportOutcome[] = [];
  const mastersResults = byReport.get(MASTERS_KEY);
  if (mastersResults) outcomes.push(await ingestMasters(mastersResults, payHeadsOf(results).heads ?? (await storedPayHeads())));
  const months = [...byReport.keys()].filter((k) => monthOfKey(k)).sort();
  if (months.length) {
    const legacy = (await tallyBooksState()).hashes;
    for (const key of months) outcomes.push(await ingestMonth(byReport.get(key)![0]!, legacy[monthOfKey(key)!]));
  }
  const books = outcomes.length ? await updateBooksSummary(outcomes) : null;
  reports.push(...outcomes.map((o) => ({ key: o.key, ok: o.ok, message: o.message, ...(o.offline ? { offline: true } : {}) })));

  if (!books) return { ...payroll!, reports };
  if (!payroll) return { ok: books.ok, message: books.message, warnings: books.warnings, layout: books.layout, books, reports };
  return {
    ...payroll,
    ok: payroll.ok && books.ok,
    // When TallyPrime wasn't answering, both say so: once is enough.
    message: [...new Set([payroll.message, books.message])].join(" · "),
    warnings: [...(payroll.warnings ?? []), ...(books.warnings ?? []).map((w) => `Books: ${w}`)],
    layout: payroll.layout ?? books.layout,
    books,
    reports,
  };
}

const offlineIn = (results: TallyResult[]) => results.some((r) => !r.ok && TALLY_OFFLINE.test(r.error ?? ""));

/** Tally's pay heads (which ledgers are earnings, deductions or employer costs), if the sync could read them. */
function payHeadsOf(results: TallyResult[]): { heads: Map<string, PayHead> | null; warning?: string } {
  const r = results.find((x) => x.id === "payheads");
  if (!r?.ok || !r.xml) return { heads: null };
  try {
    const root = parseXml(r.xml);
    const err = tallyError(root);
    if (err) return { heads: null, warning: `Tally's pay head list: ${err}` };
    const heads = parsePayHeads(root);
    return { heads: heads.size ? heads : null };
  } catch {
    return { heads: null };
  }
}

/**
 * Reads the payroll TallyPrime sent, keeps each month's payslips, links Tally's employees to people in the app by
 * name, and refreshes the payroll run that's open for review. Months that synced replace what was kept for them.
 */
async function ingestPayroll(results: TallyResult[], agent: { version?: string; host?: string }): Promise<TallySyncSummary> {
  const failed = async (summary: TallySyncSummary) => {
    await saveState({ attempt: { at: new Date().toISOString(), ok: false, message: summary.message } });
    // A closed TallyPrime isn't the payroll's fault: it stays due without backing off.
    if (!offlineIn(results)) await recordOutcome(PAYROLL_KEY, { ok: false, error: summary.message });
    logger.warn({ agent, message: summary.message, layout: summary.layout }, "tally sync failed");
    return summary;
  };
  const summary = await read(results).catch((err: unknown) => failure(`The app couldn't read TallyPrime's reply: ${errorText(err)}`));
  if (!summary.ok || !("drafts" in summary)) return failed(summary);
  const { drafts, periods, requested, warnings } = summary;
  let result: Awaited<ReturnType<typeof store>>;
  try {
    const { heads } = payHeadsOf(results);
    if (heads) await savePayHeads(heads);
    result = await db.$transaction(async (tx) => store(tx, drafts, periods), { timeout: 60_000, maxWait: 30_000 });
  } catch (err) {
    // Recorded rather than thrown: the payroll comes first in a run, and mustn't hold the books back.
    return failed(failure(`The app couldn't store TallyPrime's payroll: ${errorText(err)}`));
  }
  const message = !drafts.length
    ? `TallyPrime has no payroll for ${requested.map(longMonthLabel).join(", ")} yet`
    : `Read ${drafts.length} payslip${drafts.length === 1 ? "" : "s"} for ${periods.map(longMonthLabel).join(", ")}` +
    (result.unlinked.length ? ` · ${result.unlinked.length} employee${result.unlinked.length === 1 ? "" : "s"} to link in the app` : "") +
    (result.refreshed ? ` · ${longMonthLabel(result.refreshed)} run updated` : "");
  const now = new Date().toISOString();
  await saveState({ attempt: { at: now, ok: true, message }, success: { at: now, periods, payslips: drafts.length, warnings } });
  await recordOutcome(PAYROLL_KEY, { ok: true, records: drafts.length, warnings });
  logger.info({ agent, periods, payslips: drafts.length, unlinked: result.unlinked.length }, "tally sync");
  return { ok: true, message, periods, payslips: drafts.length, unlinked: result.unlinked, warnings };
}

type Read = TallySyncSummary | { ok: true; message: string; drafts: ReturnType<typeof buildPayslips>["payslips"]; periods: string[]; requested: string[]; warnings: string[] };

async function read(results: TallyResult[]): Promise<Read> {
  // The sync program stops asking at the first request TallyPrime doesn't answer, so the rest may be missing.
  if (offlineIn(results)) return failure(OFFLINE);
  const voucherResults = results.filter((r) => periodsOfRequest(r.id));
  if (!voucherResults.length) return failure("TallyPrime's payroll vouchers weren't in the sync");
  const warnings: string[] = [];

  const { heads: payHeads, warning } = payHeadsOf(results);
  if (warning) warnings.push(warning);
  if (!payHeads) warnings.push("Tally's pay head list couldn't be read, so earnings and deductions were told apart by how they're posted");

  const vouchers: Voucher[] = [];
  const periods = new Set<string>();
  let layout: string[] | undefined;
  for (const r of voucherResults) {
    const type = r.id.split("|")[1]!;
    if (!r.ok || !r.xml) {
      const reason = r.error ?? "no reply";
      return failure(TALLY_OFFLINE.test(reason) ? OFFLINE : `TallyPrime didn't send the ${type} vouchers: ${reason}`);
    }
    const root = parseXml(r.xml);
    const err = tallyError(root);
    if (err) return failure(`TallyPrime refused the ${type} vouchers: ${err}`);
    const parsed = parseVouchers(root);
    if (parsed.vouchers.length && !parsed.vouchers.some((v) => v.lines.length)) layout = outline(root);
    vouchers.push(...parsed.vouchers);
    for (const p of periodsOfRequest(r.id)!) periods.add(p);
  }
  const { payslips, warnings: more } = buildPayslips(vouchers, payHeads);
  if (vouchers.length && !payslips.length) {
    return failure("TallyPrime sent payroll vouchers, but the app couldn't find employees' pay in them. Their layout is in the server log; nothing was changed.", layout);
  }
  // Only months that have payroll in Tally replace what the app holds; a month Tally hasn't processed yet stays as it was.
  const synced = [...periods].filter((p) => payslips.some((s) => s.period === p)).sort();
  return { ok: true, message: "", drafts: payslips, periods: synced, requested: [...periods].sort(), warnings: [...warnings, ...more] };
}

async function store(tx: Tx, drafts: ReturnType<typeof buildPayslips>["payslips"], periods: string[]) {
  // One payroll upload at a time: the same months sent twice at once mustn't both delete and re-add them.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('pm-tally-payroll'))`;
  const now = new Date();
  // Employees: one row per name Tally uses; link new ones to the single person on payroll with the same name.
  const names = [...new Set(drafts.map((d) => d.employee))];
  const known = await tx.tallyEmployee.findMany({ where: { name: { in: names } } });
  const people = await tx.user.findMany({ where: { active: true, deletedAt: null, role: { not: "OWNER" }, tallyEmployee: { is: null } }, select: { id: true, name: true } });
  const taken = new Set<string>();
  const ids = new Map<string, string>();
  for (const name of names) {
    let row = known.find((k) => k.name === name);
    if (!row) row = await tx.tallyEmployee.create({ data: { name } });
    if (!row.userId && !row.linkedManually) {
      const matches = people.filter((p) => !taken.has(p.id) && normaliseName(p.name) === normaliseName(name));
      if (matches.length === 1) {
        taken.add(matches[0]!.id);
        row = await tx.tallyEmployee.update({ where: { id: row.id }, data: { userId: matches[0]!.id } });
      }
    }
    ids.set(name, row.id);
  }

  await tx.tallyPayslip.deleteMany({ where: { period: { in: periods } } });
  await tx.tallyPayslip.createMany({
    data: drafts
      .filter((d) => periods.includes(d.period))
      .map((d) => ({
        period: d.period,
        employeeId: ids.get(d.employee)!,
        lines: d.lines as unknown as Prisma.InputJsonValue,
        grossPaise: BigInt(d.gross),
        deductionsPaise: BigInt(d.deductions),
        netPaise: BigInt(d.net),
        vouchers: d.vouchers,
        syncedAt: now,
      })),
  });

  const unlinked = (await tx.tallyEmployee.findMany({ where: { name: { in: names }, userId: null }, select: { name: true } })).map((e) => e.name);
  const refreshed = await refreshOpenRun(tx, periods, null);
  return { unlinked, refreshed };
}

/**
 * Brings the run that's open for review in line with Tally's figures, if its month is among `periods`. Records it in
 * the activity log when anything changed. Returns the month refreshed, or null.
 */
export async function refreshOpenRun(tx: Tx, periods: string[] | null, actor: Parameters<typeof writeAudit>[1]["actor"]): Promise<string | null> {
  const run = await tx.payrollRun.findFirst({ where: { status: "REVIEW", ...(periods ? { period: { in: periods } } : {}) } });
  if (!run) return null;
  const fingerprint = async () =>
    JSON.stringify((await tx.payslip.findMany({ where: { runId: run.id }, orderBy: { userId: "asc" }, select: { userId: true, netPaise: true, components: true } })).map((p) => [p.userId, String(p.netPaise), p.components]));
  const before = await fingerprint();
  const count = await generatePayslips(tx, run.id, run.period);
  if ((await fingerprint()) === before) return null;
  await writeAudit(tx, {
    actor,
    module: "Payroll",
    action: "update",
    text: `The ${longMonthLabel(run.period)} payroll was updated from TallyPrime (${count} payslip${count === 1 ? "" : "s"})`,
    entityType: "PayrollRun",
    entityId: run.id,
    visibility: "PRIVATE",
  });
  return run.period;
}

async function saveState(patch: Partial<TallySyncState>) {
  const value = { ...(await tallySyncState()), ...patch } as unknown as Prisma.InputJsonValue;
  await db.setting.upsert({ where: { key: TALLY_SYNC_SETTING }, create: { key: TALLY_SYNC_SETTING, value }, update: { value } });
}
