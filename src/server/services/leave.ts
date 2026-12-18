import "server-only";
import type { LeaveRequest as LeaveRequestRow, LeaveType as LeaveTypeRow, Role } from "@/generated/prisma/client";
import { dateToIso, formatDateTime, isoDateIST } from "@/lib/dates";
import type { Gender, LeaveStatus, LeaveTypeRule } from "@/lib/leave";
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

/** Built-in Menstrual Leave first, then the rest in the order they were added. */
export const LEAVE_TYPE_ORDER = [{ code: { sort: "asc" as const, nulls: "last" as const } }, { createdAt: "asc" as const }];

/** Everything the Leave Management page shows. Approvers see all of it. */
export async function leaveData(today = isoDateIST()): Promise<LeaveData> {
  const [people, types, holidays, requests] = await Promise.all([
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
  ]);
  return {
    today,
    employees: people.map((u) => ({ id: u.id, name: u.name, initials: initialsOf(u.name), title: roleLabel(u), email: u.email, gender: u.gender, department: u.department })),
    types: types.map((t) => ({ ...typeRule(t), paid: t.paid, color: t.color, used: t._count.requests > 0 })),
    holidays: holidays.map((h) => ({ id: h.id, date: dateToIso(h.date), name: h.name, source: h.source })),
    requests: requests.map(requestDto),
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
}

/** One person's own leave (Leaves, the Employee View): their balances, the types open to them and their history. */
export async function myLeaveData(userId: string, today = isoDateIST()): Promise<MyLeaveData | null> {
  const me = await db.user.findFirst({ where: { id: userId, ...LEAVE_PEOPLE }, select: { id: true, name: true, gender: true } });
  if (!me) return null;
  const [types, holidays, requests] = await Promise.all([
    db.leaveType.findMany({ orderBy: LEAVE_TYPE_ORDER }),
    db.holiday.findMany({ orderBy: { date: "asc" } }),
    db.leaveRequest.findMany({ where: { userId: me.id }, orderBy: { createdAt: "desc" }, include: { createdBy: { select: { name: true } }, decidedBy: { select: { name: true } } } }),
  ]);
  return {
    today,
    me,
    types: types
      .map((t) => ({ ...typeRule(t), paid: t.paid, color: t.color, used: false, open: t.active && (!t.gender || t.gender === me.gender) }))
      .filter((t) => t.open || requests.some((r) => r.typeId === t.id)),
    holidays: holidays.map((h) => ({ id: h.id, date: dateToIso(h.date), name: h.name, source: h.source })),
    requests: requests.map(requestDto),
  };
}

/**
 * Changes whenever anything someone's leave page shows changes: the requests they see (everyone's for approvers,
 * their own otherwise), the leave types and the holidays. Rides on the shell's live snapshot, so an open Leave
 * Management or Leaves page refreshes itself when the other side acts.
 */
export async function leaveStamp(userId: string, everyone: boolean): Promise<string> {
  const rows = await db.$queryRaw<{ stamp: string }[]>`
    SELECT concat_ws('|',
      (SELECT count(*) || ':' || coalesce(max(updated_at)::text, '') FROM leave_requests WHERE ${everyone}::boolean OR user_id = ${userId}::uuid),
      (SELECT count(*) || ':' || coalesce(max(updated_at)::text, '') FROM leave_types),
      (SELECT count(*) || ':' || coalesce(max(updated_at)::text, '') FROM holidays)) AS stamp`;
  return rows[0]?.stamp ?? "";
}
