import "server-only";
import type { LeaveType as LeaveTypeRow, Role } from "@/generated/prisma/client";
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
  decidedBy: string | null;
  decidedAt: string | null;
  rejectionReason: string | null;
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
    requests: requests.map((r) => ({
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
      rejectionReason: r.rejectionReason,
    })),
  };
}

/** Everyone who may decide leave: the owners, and anyone whose role has "Manage leave". */
export async function leaveApprovers(tx: Tx | typeof db): Promise<{ id: string; name: string; email: string }[]> {
  const roles: Role[] = ["OWNER"];
  for (const role of ["ADMIN", "EMPLOYEE"] as const) if ((await permissionsForRole(role)).has("leave.manage")) roles.push(role);
  return tx.user.findMany({ where: { role: { in: roles }, active: true, deletedAt: null }, orderBy: { name: "asc" }, select: { id: true, name: true, email: true } });
}
