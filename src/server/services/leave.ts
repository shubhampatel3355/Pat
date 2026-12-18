import "server-only";
import type { LeaveRequest as LeaveRequestRow, LeaveType as LeaveTypeRow, Role } from "@/generated/prisma/client";
import { dateToIso, formatDateTime, isoDateIST } from "@/lib/dates";
import { dueCredits, type Gender, type LeaveCredit, type LeaveStatus, type LeaveTypeRule, MONTH_NAMES, PAID_CODE, UNPAID_CODE } from "@/lib/leave";
import { writeAudit } from "../audit";
import { initialsOf } from "../auth/session";
import { db, type Tx } from "../db";
import { permissionsForRole } from "../policy/permissions";

export interface LeaveEmployeeDto {
  id: string;
  name: string;
  initials: string;
  title: string;
  email: string;
  gender: Gender | null;
  department: string | null;
}

export interface LeaveTypeDto extends LeaveTypeRule {
  paid: boolean;
  color: string;
  /** Requests use it, so it can't be deleted. */
  used: boolean;
}

export interface HolidayDto {
  id: string;
  date: string;
  name: string;
  source: string | null;
}

export interface LeaveRequestDto {
  id: string;
  userId: string;
  typeId: string;
  from: string;
  to: string;
  reason: string | null;
  status: LeaveStatus;
  appliedOn: string;
  createdAt: string;
  addedBy: string;
  /** Null when nobody had to decide: an employee's own Menstrual Leave is approved at once. */
  decidedBy: string | null;
  decidedAt: string | null;
  /** The approver's remarks, on approval or rejection. */
  remarks: string | null;
}

export interface LeaveData {
  today: string;
  employees: LeaveEmployeeDto[];
  types: LeaveTypeDto[];
  holidays: HolidayDto[];
  requests: LeaveRequestDto[];
  /** Paid Leave credited this year. */
  credits: LeaveCredit[];
}

/** "Partner" for owners without a title, otherwise the person's title (as on Vehicle Management). */
export const roleLabel = (u: { role: Role; title: string | null }) => u.title ?? (u.role === "OWNER" ? "Partner" : u.role === "ADMIN" ? "Admin" : "Team member");

/** People whose leave is managed here: everyone active except the partners (owners), as on Teams. */
export const LEAVE_PEOPLE = { active: true, deletedAt: null, role: { not: "OWNER" as const } };

export const typeRule = (t: LeaveTypeRow): LeaveTypeRule => ({
  id: t.id,
  code: t.code,
  name: t.name,
  quota: Number(t.annualQuota),
  credit: Number(t.monthlyCredit),
  carry: t.carryForward,
  gender: t.gender,
  sinceYear: Number(isoDateIST(t.createdAt).slice(0, 4)),
  active: t.active,
});

/** Paid Leave first, then Unpaid Leave, then Menstrual Leave, then the rest in the order they were added (sortTypes). */
export const LEAVE_TYPE_ORDER = [{ createdAt: "asc" as const }];
const rank = (code: string | null) => (code === PAID_CODE ? 0 : code === UNPAID_CODE ? 1 : code ? 2 : 3);
export const sortTypes = <T extends { code: string | null }>(types: T[]): T[] => types.sort((a, b) => rank(a.code) - rank(b.code));

/**
 * Credits Paid Leave that's due and not yet written: this year's months up to today's, for everyone whose leave is
 * managed here (from the month they joined). Run by the nightly leave-credit job, and before leave is shown or
 * changed, so a missed night never leaves a balance short. One row per person and month, so it never credits twice.
 * Returns how many months it credited.
 */
export async function ensureLeaveCredits(tx: Tx | typeof db = db, today = isoDateIST()): Promise<number> {
  const type = await tx.leaveType.findUnique({ where: { code: PAID_CODE } });
  if (!type) return 0;
  // In id order, so two catch-ups at once insert in the same order and wait for each other instead of deadlocking.
  const people = await tx.user.findMany({ where: LEAVE_PEOPLE, orderBy: { id: "asc" }, select: { id: true, dateOfJoining: true } });
  const due = dueCredits(
    people.map((p) => ({ id: p.id, joinedOn: p.dateOfJoining ? dateToIso(p.dateOfJoining) : null })),
    typeRule(type),
    today,
  );
  if (!due.length) return 0;
  const have = await tx.leaveCredit.findMany({ where: { typeId: type.id, month: { startsWith: today.slice(0, 4) } }, select: { userId: true, month: true } });
  const known = new Set(have.map((c) => `${c.userId}|${c.month}`));
  const missing = due.filter((c) => !known.has(`${c.userId}|${c.month}`));
  if (!missing.length) return 0;
  const { count } = await tx.leaveCredit.createMany({ data: missing.map((c) => ({ userId: c.userId, typeId: c.typeId, month: c.month, days: c.days })), skipDuplicates: true });
  if (count) {
    const months = [...new Set(missing.map((c) => c.month))].sort();
    const name = (ym: string) => `${MONTH_NAMES[Number(ym.slice(5)) - 1]} ${ym.slice(0, 4)}`;
    const span = months.length === 1 ? name(months[0]!) : `${name(months[0]!)} – ${name(months[months.length - 1]!)}`;
    const heads = new Set(missing.map((c) => c.userId)).size;
    const days = missing.reduce((n, c) => n + c.days, 0);
    const lapsed = today.slice(5, 7) === "01" ? `. Unused ${type.name} from ${Number(today.slice(0, 4)) - 1} lapsed on 31 Dec` : "";
    await writeAudit(tx, {
      actor: null,
      module: "Leave",
      action: "create",
      text: `${type.name} credited for ${span}: ${days} day${days === 1 ? "" : "s"} for ${heads} ${heads === 1 ? "person" : "people"}${lapsed}`,
      entityType: "LeaveType",
      entityId: type.id,
    });
  }
  return count;
}

const creditDto = (c: { userId: string; typeId: string; month: string; days: unknown }): LeaveCredit => ({ userId: c.userId, typeId: c.typeId, month: c.month, days: Number(c.days) });

/** Everything the Leave Management page shows. Approvers see all of it. */
export async function leaveData(today = isoDateIST()): Promise<LeaveData> {
  await ensureLeaveCredits(db, today);
  const [people, types, holidays, requests, credits] = await Promise.all([
    db.user.findMany({
      where: LEAVE_PEOPLE,
      orderBy: { name: "asc" },
      select: { id: true, name: true, email: true, role: true, title: true, gender: true, department: true },
    }),
    db.leaveType.findMany({ orderBy: LEAVE_TYPE_ORDER, include: { _count: { select: { requests: true } } } }),
    db.holiday.findMany({ orderBy: { date: "asc" } }),
    db.leaveRequest.findMany({
      where: { user: LEAVE_PEOPLE },
      orderBy: { createdAt: "desc" },
      include: { createdBy: { select: { name: true } }, decidedBy: { select: { name: true } } },
    }),
    db.leaveCredit.findMany({ where: { month: { startsWith: today.slice(0, 4) }, user: LEAVE_PEOPLE } }),
  ]);
  return {
    today,
    employees: people.map((u) => ({ id: u.id, name: u.name, initials: initialsOf(u.name), title: roleLabel(u), email: u.email, gender: u.gender, department: u.department })),
    types: sortTypes(types.map((t) => ({ ...typeRule(t), paid: t.paid, color: t.color, used: t._count.requests > 0 }))),
    holidays: holidays.map((h) => ({ id: h.id, date: dateToIso(h.date), name: h.name, source: h.source })),
    requests: requests.map(requestDto),
    credits: credits.map(creditDto),
  };
}

type RequestRow = LeaveRequestRow & { createdBy: { name: string }; decidedBy: { name: string } | null };

const requestDto = (r: RequestRow): LeaveRequestDto => ({
  id: r.id,
  userId: r.userId,
  typeId: r.typeId,
  from: dateToIso(r.fromDate),
  to: dateToIso(r.toDate),
  reason: r.reason,
  status: r.status,
  appliedOn: isoDateIST(r.createdAt),
  createdAt: r.createdAt.toISOString(),
  addedBy: r.createdBy.name,
  decidedBy: r.decidedBy?.name ?? null,
  decidedAt: r.decidedAt ? formatDateTime(r.decidedAt) : null,
  remarks: r.remarks,
});

/** Everyone who may decide leave: the owners, and anyone whose role has "Manage leave". */
export async function leaveApprovers(tx: Tx | typeof db): Promise<{ id: string; name: string; email: string }[]> {
  const roles: Role[] = ["OWNER"];
  for (const role of ["ADMIN", "EMPLOYEE"] as const) if ((await permissionsForRole(role)).has("leave.manage")) roles.push(role);
  return tx.user.findMany({ where: { role: { in: roles }, active: true, deletedAt: null }, orderBy: { name: "asc" }, select: { id: true, name: true, email: true } });
}

export interface MyLeaveData {
  today: string;
  me: { id: string; name: string; gender: Gender | null };
  /** Leave types this person can take (`open`: turned on, and some are for one gender only), plus any their requests use. */
  types: (LeaveTypeDto & { open: boolean })[];
  holidays: HolidayDto[];
  /** Their own requests, newest first. */
  requests: LeaveRequestDto[];
  /** Their Paid Leave credited this year. */
  credits: LeaveCredit[];
}

/** One person's own leave (Leaves, the Employee View): their balances, the types open to them and their history. */
export async function myLeaveData(userId: string, today = isoDateIST()): Promise<MyLeaveData | null> {
  const me = await db.user.findFirst({ where: { id: userId, ...LEAVE_PEOPLE }, select: { id: true, name: true, gender: true } });
  if (!me) return null;
  await ensureLeaveCredits(db, today);
  const [types, holidays, requests, credits] = await Promise.all([
    db.leaveType.findMany({ orderBy: LEAVE_TYPE_ORDER }),
    db.holiday.findMany({ orderBy: { date: "asc" } }),
    db.leaveRequest.findMany({ where: { userId: me.id }, orderBy: { createdAt: "desc" }, include: { createdBy: { select: { name: true } }, decidedBy: { select: { name: true } } } }),
    db.leaveCredit.findMany({ where: { userId: me.id, month: { startsWith: today.slice(0, 4) } } }),
  ]);
  return {
    today,
    me,
    types: sortTypes(
      types
        .map((t) => ({ ...typeRule(t), paid: t.paid, color: t.color, used: false, open: t.active && (!t.gender || t.gender === me.gender) }))
        .filter((t) => t.open || requests.some((r) => r.typeId === t.id)),
    ),
    holidays: holidays.map((h) => ({ id: h.id, date: dateToIso(h.date), name: h.name, source: h.source })),
    requests: requests.map(requestDto),
    credits: credits.map(creditDto),
  };
}

/**
 * Changes whenever anything someone's leave page shows changes: the requests and Paid Leave credits they see
 * (everyone's for approvers, their own otherwise), the leave types and the holidays. Rides on the shell's live snapshot, so an open Leave
 * Management or Leaves page refreshes itself when the other side acts.
 */
export async function leaveStamp(userId: string, everyone: boolean): Promise<string> {
  const rows = await db.$queryRaw<{ stamp: string }[]>`
    SELECT concat_ws('|',
      (SELECT count(*) || ':' || coalesce(max(updated_at)::text, '') FROM leave_requests WHERE ${everyone}::boolean OR user_id = ${userId}::uuid),
      (SELECT count(*) || ':' || coalesce(max(updated_at)::text, '') FROM leave_types),
      (SELECT count(*) || ':' || coalesce(max(updated_at)::text, '') FROM holidays),
      (SELECT count(*) FROM leave_credits WHERE ${everyone}::boolean OR user_id = ${userId}::uuid)) AS stamp`;
  return rows[0]?.stamp ?? "";
}
