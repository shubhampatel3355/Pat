"use client";

import { useMemo } from "react";
import { addDaysIso, formatDate } from "@/lib/dates";
import { LeaveBook, type LeaveSpan } from "@/lib/leave";
import type { LeaveData, LeaveEmployeeDto, LeaveRequestDto, LeaveTypeDto } from "@/server/services/leave";

/** Everything the tabs share: the data, lookups, and the leave book that does the counting. */
export interface LeaveModel {
  data: LeaveData;
  me: string;
  today: string;
  holidays: ReadonlySet<string>;
  holidayName: ReadonlyMap<string, string>;
  book: LeaveBook;
  /** Request id → its span in the book (so days are counted once). */
  span: ReadonlyMap<string, LeaveSpan>;
  emp: ReadonlyMap<string, LeaveEmployeeDto>;
  type: ReadonlyMap<string, LeaveTypeDto>;
  /** Monday and Sunday of this week. */
  week: [string, string];
  /** Approved requests someone is away on for `date` (never on Sundays or holidays). */
  onLeave: (date: string) => LeaveRequestDto[];
  /** Approved requests with at least one leave day between the two dates. */
  onLeaveBetween: (from: string, to: string) => LeaveRequestDto[];
}

/** Monday of the week `iso` falls in. */
export const mondayOf = (iso: string) => addDaysIso(iso, -((new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7));

export function useLeaveModel(data: LeaveData, me: string): LeaveModel {
  return useMemo(() => {
    const holidays = new Set(data.holidays.map((h) => h.date));
    const holidayName = new Map(data.holidays.map((h) => [h.date, h.name]));
    const span = new Map<string, LeaveSpan>(data.requests.map((r) => [r.id, { id: r.id, userId: r.userId, typeId: r.typeId, from: r.from, to: r.to, status: r.status }]));
    const book = new LeaveBook([...span.values()], holidays, data.today, data.credits);
    const approved = data.requests.filter((r) => r.status === "APPROVED");
    const daysOf = (r: LeaveRequestDto) => book.daysOf(span.get(r.id)!);
    const monday = mondayOf(data.today);
    return {
      data,
      me,
      today: data.today,
      holidays,
      holidayName,
      book,
      span,
      emp: new Map(data.employees.map((e) => [e.id, e])),
      type: new Map(data.types.map((t) => [t.id, t])),
      week: [monday, addDaysIso(monday, 6)],
      onLeave: (date) => approved.filter((r) => r.from <= date && r.to >= date && daysOf(r).includes(date)),
      onLeaveBetween: (from, to) => approved.filter((r) => daysOf(r).some((d) => d >= from && d <= to)),
    };
  }, [data, me]);
}

/** Distinct people, in first-seen order. */
export const uniquePeople = (rows: { userId: string }[]) => [...new Set(rows.map((r) => r.userId))];

/** Who decided and when, or that it's still waiting: a line under a request in someone's history. */
export function decisionLine(r: Pick<LeaveRequestDto, "status" | "decidedBy" | "decidedAt" | "appliedOn">, label: string): string {
  if (r.status === "PENDING") return `Applied ${formatDate(r.appliedOn)} · waiting for an approver`;
  if (r.status === "APPROVED" && !r.decidedBy) return "Approved automatically";
  if (r.status === "CANCELLED") return `Cancelled${r.decidedAt ? ` · ${r.decidedAt}` : ""}`;
  return `${label} by ${r.decidedBy ?? "—"}${r.decidedAt ? ` · ${r.decidedAt}` : ""}`;
}
