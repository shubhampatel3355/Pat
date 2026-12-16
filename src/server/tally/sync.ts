import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { longMonthLabel } from "@/lib/payroll";
import { writeAudit } from "../audit";
import { db, type Tx } from "../db";
import { logger } from "../logger";
import { generatePayslips, TALLY_SYNC_SETTING, tallySyncState, type TallySyncState } from "../services/payroll";
import { buildPayslips, normaliseName, outline, parsePayHeads, parseVouchers, parseXml, tallyError, type PayHead, type Voucher } from "./parse";
import { periodsOfRequest } from "./requests";

/** One of TallyPrime's replies, as the sync program on the Tally PC relays it. */
export interface TallyResult {
  id: string;
  ok: boolean;
  xml?: string;
  error?: string;
}

export interface TallySyncSummary {
  ok: boolean;
  message: string;
  periods?: string[];
  payslips?: number;
  unlinked?: string[];
  warnings?: string[];
  /** When Tally's reply had no payroll the app could read: its layout (tag names only, no values). */
  layout?: string[];
}

const CONNECTION = /unable to connect|actively refused|no connection could be made|connection refused|timed out|ECONNREFUSED/i;

function failure(message: string, layout?: string[]): TallySyncSummary {
  return { ok: false, message, ...(layout ? { layout } : {}) };
}

/**
 * Reads what TallyPrime sent, keeps each month's payslips, links Tally's employees to people in the app by name, and
 * refreshes the payroll run that's open for review. Months that synced replace what was kept for them before.
 */
export async function ingestTallySync(results: TallyResult[], agent: { version?: string; host?: string }): Promise<TallySyncSummary> {
  const summary = await read(results).catch((err: unknown) => failure(`The app couldn't read TallyPrime's reply: ${(err as Error).message}`));
  if (!summary.ok || !("drafts" in summary)) {
    await saveState({ attempt: { at: new Date().toISOString(), ok: false, message: summary.message } });
    logger.warn({ agent, message: summary.message, layout: (summary as TallySyncSummary).layout }, "tally sync failed");
    return summary;
  }
  const { drafts, periods, requested, warnings } = summary;
  const result = await db.$transaction(async (tx) => store(tx, drafts, periods));
  const message = !drafts.length
    ? `TallyPrime has no payroll for ${requested.map(longMonthLabel).join(", ")} yet`
    : `Read ${drafts.length} payslip${drafts.length === 1 ? "" : "s"} for ${periods.map(longMonthLabel).join(", ")}` +
    (result.unlinked.length ? ` · ${result.unlinked.length} employee${result.unlinked.length === 1 ? "" : "s"} to link in the app` : "") +
    (result.refreshed ? ` · ${longMonthLabel(result.refreshed)} run updated` : "");
  const now = new Date().toISOString();
  await saveState({ attempt: { at: now, ok: true, message }, success: { at: now, periods, payslips: drafts.length, warnings } });
  logger.info({ agent, periods, payslips: drafts.length, unlinked: result.unlinked.length }, "tally sync");
  return { ok: true, message, periods, payslips: drafts.length, unlinked: result.unlinked, warnings };
}

type Read = TallySyncSummary | { ok: true; message: string; drafts: ReturnType<typeof buildPayslips>["payslips"]; periods: string[]; requested: string[]; warnings: string[] };

async function read(results: TallyResult[]): Promise<Read> {
  const voucherResults = results.filter((r) => periodsOfRequest(r.id));
  if (!voucherResults.length) return failure("TallyPrime's payroll vouchers weren't in the sync");
  const warnings: string[] = [];

  let payHeads: Map<string, PayHead> | null = null;
  const heads = results.find((r) => r.id === "payheads");
  if (heads?.ok && heads.xml) {
    const root = parseXml(heads.xml);
    const err = tallyError(root);
    if (err) warnings.push(`Tally's pay head list: ${err}`);
    else payHeads = parsePayHeads(root);
    if (payHeads && !payHeads.size) payHeads = null;
  }
  if (!payHeads) warnings.push("Tally's pay head list couldn't be read, so earnings and deductions were told apart by how they're posted");

  const vouchers: Voucher[] = [];
  const periods = new Set<string>();
  let layout: string[] | undefined;
  for (const r of voucherResults) {
    const type = r.id.split("|")[1]!;
    if (!r.ok || !r.xml) {
      const reason = r.error ?? "no reply";
      return failure(CONNECTION.test(reason) ? "TallyPrime wasn't answering on the Tally PC (is it open, with the company loaded and set to act as a server?)" : `TallyPrime didn't send the ${type} vouchers: ${reason}`);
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
