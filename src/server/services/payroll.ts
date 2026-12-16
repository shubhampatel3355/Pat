import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import type { PayrollRunStatus } from "@/generated/prisma/enums";
import { dateToIso, isoDateIST } from "@/lib/dates";
import { toPaise } from "@/lib/money";
import { computePayslip, daysPaidFor, longMonthLabel, monthEnd, payslipFromTally, statementOptions, statementPeriod, sumComponents, type PayslipComponents, type PayslipLine, type PayslipTotals, type StatementPeriod, type StatementType } from "@/lib/payroll";
import { initialsOf } from "../auth/session";
import { db, type Tx } from "../db";
import { payrollFromTally } from "../env";
import { has, type SessionUser } from "../policy";

/** Partners draw from the LLP, not through payroll. */
const ON_PAYROLL: Prisma.UserWhereInput = { active: true, deletedAt: null, role: { not: "OWNER" } };

interface Person {
  id: string;
  name: string;
  initials: string;
  title: string;
}

const person = (u: { id: string; name: string; title: string | null }): Person => ({ id: u.id, name: u.name, initials: initialsOf(u.name), title: u.title ?? "Team member" });

export interface PayslipRowDto {
  id: string;
  user: Person;
  components: PayslipComponents;
  totals: PayslipTotals;
  onHold: boolean;
}

export interface RunDto {
  id: string;
  period: string;
  label: string;
  status: PayrollRunStatus;
  payDate: string;
  openedOn: string;
  approved: { on: string; by: string } | null;
  disbursed: { on: string; by: string } | null;
  payslips: PayslipRowDto[];
  totals: { net: number; commission: number; deductions: number; live: number; held: number };
}

export interface PayrollEmployeeDto extends Person {
  dateOfJoining: string | null;
  ctcAnnualPaise: number | null;
  statements: Record<StatementType, { key: string; label: string }[]>;
}

/** Stored JSON → components (older rows may miss newer keys). */
export function componentsOf(json: Prisma.JsonValue): PayslipComponents {
  const c = (json ?? {}) as Partial<PayslipComponents>;
  const n = (v: unknown) => (typeof v === "number" ? v : 0);
  return {
    basic: n(c.basic), hra: n(c.hra), special: n(c.special), commission: n(c.commission), incentive: n(c.incentive),
    pf: n(c.pf), pt: n(c.pt), tds: n(c.tds), other: n(c.other), daysInMonth: n(c.daysInMonth), daysPaid: n(c.daysPaid),
    tdsOverridden: c.tdsOverridden || undefined, note: c.note || undefined,
    ...(c.source === "tally" ? { source: "tally" as const } : {}),
    ...(Array.isArray(c.lines) ? { lines: linesOf(c.lines) } : {}),
  };
}

/** Stored pay head lines (TallyPrime payslips) → typed, dropping anything malformed. */
export function linesOf(json: unknown): PayslipLine[] {
  if (!Array.isArray(json)) return [];
  return json.flatMap((l: Partial<PayslipLine>) =>
    l && typeof l.name === "string" && (l.kind === "earning" || l.kind === "deduction") && typeof l.amount === "number" ? [{ name: l.name, kind: l.kind, amount: l.amount }] : [],
  );
}

const runInclude = {
  payslips: { include: { user: { select: { id: true, name: true, title: true } } }, orderBy: { user: { name: "asc" as const } } },
  approvedBy: { select: { name: true } },
  disbursedBy: { select: { name: true } },
} satisfies Prisma.PayrollRunInclude;

function toRunDto(run: Prisma.PayrollRunGetPayload<{ include: typeof runInclude }>): RunDto {
  const payslips = run.payslips.map((p) => ({
    id: p.id,
    user: person(p.user),
    components: componentsOf(p.components),
    totals: { gross: toPaise(p.grossPaise), deductions: toPaise(p.deductionsPaise), net: toPaise(p.netPaise) },
    onHold: p.onHold,
  }));
  const live = payslips.filter((p) => !p.onHold);
  return {
    id: run.id,
    period: run.period,
    label: longMonthLabel(run.period),
    status: run.status,
    payDate: dateToIso(run.payDate),
    openedOn: isoDateIST(run.createdAt),
    approved: run.approvedAt ? { on: isoDateIST(run.approvedAt), by: run.approvedBy?.name ?? "" } : null,
    disbursed: run.disbursedAt ? { on: isoDateIST(run.disbursedAt), by: run.disbursedBy?.name ?? "" } : null,
    payslips,
    totals: {
      net: live.reduce((a, p) => a + p.totals.net, 0),
      commission: live.reduce((a, p) => a + p.components.commission, 0),
      deductions: live.reduce((a, p) => a + p.totals.deductions, 0),
      live: live.length,
      held: payslips.length - live.length,
    },
  };
}

export async function latestRun(): Promise<RunDto | null> {
  const run = await db.payrollRun.findFirst({ orderBy: { period: "desc" }, include: runInclude });
  return run ? toRunDto(run) : null;
}

/**
 * Creates or refreshes the payslips of a run from current CTCs. Reviewer inputs (commission, incentive,
 * other deductions, TDS overrides, holds, notes) on existing payslips are kept.
 */
export async function generatePayslips(tx: Tx, runId: string, period: string): Promise<number> {
  if (payrollFromTally()) return payslipsFromTally(tx, runId, period);
  // One connection per transaction: queries run one after another.
  const users = await tx.user.findMany({ where: { ...ON_PAYROLL, ctcAnnualPaise: { gt: 0 } }, select: { id: true, ctcAnnualPaise: true, dateOfJoining: true } });
  const existing = await tx.payslip.findMany({ where: { runId } });
  let count = 0;
  for (const u of users) {
    const joined = u.dateOfJoining ? dateToIso(u.dateOfJoining) : null;
    const daysPaid = daysPaidFor(period, joined);
    if (daysPaid === 0) continue;
    const prev = existing.find((p) => p.userId === u.id);
    const kept = prev ? componentsOf(prev.components) : null;
    const slip = computePayslip({
      period,
      ctcAnnualPaise: toPaise(u.ctcAnnualPaise),
      daysPaid,
      commission: kept?.commission,
      incentive: kept?.incentive,
      other: kept?.other,
      tdsOverride: kept?.tdsOverridden ? kept.tds : null,
      note: kept?.note,
    });
    const { gross, deductions, net, ...components } = slip;
    const data = { grossPaise: BigInt(gross), deductionsPaise: BigInt(deductions), netPaise: BigInt(net), components: components as unknown as Prisma.InputJsonValue };
    if (prev) await tx.payslip.update({ where: { id: prev.id }, data });
    else await tx.payslip.create({ data: { ...data, runId, userId: u.id, period, periodType: "MONTHLY" } });
    count++;
  }
  return count;
}

/**
 * Creates or refreshes a run's payslips from TallyPrime's figures for the month (synced by server/tally/sync.ts): one per
 * linked employee on payroll. Notes and holds on existing payslips are kept; payslips of people no longer in Tally's
 * payroll for the month are removed, so the run always matches Tally.
 */
async function payslipsFromTally(tx: Tx, runId: string, period: string): Promise<number> {
  const rows = await tx.tallyPayslip.findMany({ where: { period, employee: { user: { is: ON_PAYROLL } } }, include: { employee: { select: { userId: true } } } });
  const existing = await tx.payslip.findMany({ where: { runId } });
  const kept = new Set<string>();
  for (const row of rows) {
    const userId = row.employee.userId!;
    kept.add(userId);
    const prev = existing.find((p) => p.userId === userId);
    const slip = payslipFromTally(period, linesOf(row.lines), { note: prev ? componentsOf(prev.components).note : undefined });
    const { gross, deductions, net, ...components } = slip;
    const data = { grossPaise: BigInt(gross), deductionsPaise: BigInt(deductions), netPaise: BigInt(net), components: components as unknown as Prisma.InputJsonValue };
    if (prev) await tx.payslip.update({ where: { id: prev.id }, data });
    else await tx.payslip.create({ data: { ...data, runId, userId, period, periodType: "MONTHLY" } });
  }
  const gone = existing.filter((p) => !kept.has(p.userId)).map((p) => p.id);
  if (gone.length) await tx.payslip.deleteMany({ where: { id: { in: gone } } });
  return rows.length;
}

/** The Payroll table: everyone on payroll for managers, only themselves for others. */
export async function payrollEmployees(user: SessionUser): Promise<PayrollEmployeeDto[]> {
  const all = has(user, "payroll.view_all");
  const users = await db.user.findMany({
    where: all ? ON_PAYROLL : { id: user.id },
    orderBy: [{ role: "asc" }, { name: "asc" }],
    select: { id: true, name: true, title: true, dateOfJoining: true, ctcAnnualPaise: true },
  });
  const paid = await db.payslip.findMany({
    where: { userId: { in: users.map((u) => u.id) }, onHold: false, run: { status: "DISBURSED" } },
    select: { userId: true, period: true },
  });
  return users.map((u) => {
    const months = paid.filter((p) => p.userId === u.id).map((p) => p.period);
    return {
      ...person(u),
      dateOfJoining: u.dateOfJoining ? dateToIso(u.dateOfJoining) : null,
      ctcAnnualPaise: u.ctcAnnualPaise === null ? null : toPaise(u.ctcAnnualPaise),
      statements: { MONTHLY: statementOptions("MONTHLY", months), QUARTERLY: statementOptions("QUARTERLY", months), YEARLY: statementOptions("YEARLY", months) },
    };
  });
}

interface Statement {
  period: StatementPeriod;
  user: Person & { dateOfJoining: string | null; email: string };
  months: string[];
  components: PayslipComponents & PayslipTotals;
  payDate: string | null;
  /** The single payslip behind a monthly statement (its PDF is cached). */
  payslipId: string | null;
}

/** Disbursed, unheld payslips of one person over a month, quarter or financial year. */
export async function statementFor(userId: string, type: StatementType, key: string): Promise<Statement | null> {
  const period = statementPeriod(type, key);
  if (!period) return null;
  const [user, slips] = await Promise.all([
    db.user.findUnique({ where: { id: userId }, select: { id: true, name: true, title: true, email: true, dateOfJoining: true } }),
    db.payslip.findMany({ where: { userId, period: { in: period.months }, onHold: false, run: { status: "DISBURSED" } }, include: { run: { select: { payDate: true } } }, orderBy: { period: "asc" } }),
  ]);
  if (!user || !slips.length) return null;
  const last = slips[slips.length - 1]!;
  return {
    period,
    user: { ...person(user), email: user.email, dateOfJoining: user.dateOfJoining ? dateToIso(user.dateOfJoining) : null },
    months: slips.map((s) => s.period),
    components: sumComponents(slips.map((s) => componentsOf(s.components))),
    payDate: dateToIso(last.run.payDate),
    payslipId: type === "MONTHLY" ? last.id : null,
  };
}

/**
 * Month a new run can be opened for: the month after the latest run, or the current month when there is none. With
 * TallyPrime, only once Tally's payroll for that month has synced (with no runs yet: the latest month Tally has).
 */
export async function nextRunPeriod(today = isoDateIST()): Promise<{ period: string; payDate: string } | null> {
  const period = await nextPeriod(today);
  if (!period) return null;
  if (payrollFromTally() && !(await db.tallyPayslip.count({ where: { period } }))) return null;
  return { period, payDate: monthEnd(period) };
}

async function nextPeriod(today: string): Promise<string | null> {
  const latest = await db.payrollRun.findFirst({ orderBy: { period: "desc" }, select: { period: true, status: true } });
  const current = today.slice(0, 7);
  if (latest) {
    if (latest.status !== "DISBURSED") return null;
    const [y, m] = latest.period.split("-").map(Number);
    const period = m === 12 ? `${y! + 1}-01` : `${y}-${String(m! + 1).padStart(2, "0")}`;
    return period > current ? null : period;
  }
  if (!payrollFromTally()) return current;
  const synced = await db.tallyPayslip.findFirst({ where: { period: { lte: current } }, orderBy: { period: "desc" }, select: { period: true } });
  return synced?.period ?? current;
}

// ── TallyPrime ────────────────────────────────────────────────────────────────

export interface TallySyncState {
  /** The latest time the Tally PC got in touch, successful or not. */
  attempt: { at: string; ok: boolean; message: string } | null;
  /** The latest sync that read Tally's payroll. */
  success: { at: string; periods: string[]; payslips: number; warnings: string[] } | null;
}

export const TALLY_SYNC_SETTING = "tally.sync";

export async function tallySyncState(): Promise<TallySyncState> {
  const row = await db.setting.findUnique({ where: { key: TALLY_SYNC_SETTING } });
  const v = (row?.value ?? {}) as Partial<TallySyncState>;
  return { attempt: v.attempt ?? null, success: v.success ?? null };
}

export interface TallyPanelDto extends TallySyncState {
  /** The month the next run waits for from Tally, when it hasn't synced yet. */
  waitingFor: string | null;
  employees: { id: string; name: string; periods: string[]; user: { id: string; name: string } | null }[];
  /** People on payroll not linked to anyone in Tally yet (for the link picker). */
  unlinkedPeople: { id: string; name: string }[];
}

export async function tallyPanel(today = isoDateIST()): Promise<TallyPanelDto> {
  const [state, employees, people, period] = await Promise.all([
    tallySyncState(),
    db.tallyEmployee.findMany({ orderBy: { name: "asc" }, include: { user: { select: { id: true, name: true } }, payslips: { select: { period: true }, orderBy: { period: "asc" } } } }),
    db.user.findMany({ where: { ...ON_PAYROLL, tallyEmployee: { is: null } }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    nextPeriod(today),
  ]);
  const waiting = period && !(await db.tallyPayslip.count({ where: { period } })) ? period : null;
  return {
    ...state,
    waitingFor: waiting,
    employees: employees.filter((e) => e.payslips.length || e.user).map((e) => ({ id: e.id, name: e.name, periods: e.payslips.map((p) => p.period), user: e.user })),
    unlinkedPeople: people,
  };
}
