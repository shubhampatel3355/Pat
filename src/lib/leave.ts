/**
 * Leave Management rules, shared by the page (live previews) and the server actions (the checks that count).
 *
 * - A leave day is any day in the range except Sundays and company holidays.
 * - Balances accrue monthly: min(annual quota, monthly credit × months so far this year), plus what carried in
 *   from last year for carry-forward types. Pending days are held against the balance.
 * - Menstrual Leave (code MENSTRUAL) is 1 paid day a calendar month: it can't span two months, unused days lapse
 *   at month end, it needs no reason, and approvers only ever see it as "Menstrual Leave".
 */
import { addDaysIso, formatDate } from "./dates";

export type Gender = "FEMALE" | "MALE";
export type LeaveStatus = "PENDING" | "APPROVED" | "REJECTED";

export const MENSTRUAL_CODE = "MENSTRUAL";
export const MENSTRUAL_RULE =
  "Paid, 1 day credited per month. Unused days lapse at month end and do not carry into the next year. Approvers see this only as “Menstrual Leave”.";

/** Colours for new leave types, in order (Menstrual Leave keeps its own purple). */
export const LEAVE_PALETTE = ["#0E7C86", "#B5446E", "#7A6A1C", "#4B5FBF", "#A8641B", "#2C7A5F"] as const;

export const GENDER_LABEL: Record<Gender, string> = { FEMALE: "Female", MALE: "Male" };

export const LEAVE_STATUS: Record<LeaveStatus, { label: string; color: string }> = {
  PENDING: { label: "Pending", color: "#F5B73B" },
  APPROVED: { label: "Approved", color: "#3E9B52" },
  REJECTED: { label: "Rejected", color: "#8A8A90" },
};

export const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

export interface LeaveTypeRule {
  id: string;
  code: string | null;
  name: string;
  quota: number;
  credit: number;
  carry: boolean;
  gender: Gender | null;
  /** The year the type was added: carry-forward is counted from then. */
  sinceYear: number;
}

export interface LeaveSpan {
  id?: string;
  userId: string;
  typeId: string;
  from: string;
  to: string;
  status: LeaveStatus;
}

export const isMenstrual = (t: { code: string | null } | null | undefined) => t?.code === MENSTRUAL_CODE;

export const isSunday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay() === 0;

/** "3" or "1.5": days are whole, quotas and credits can be halves. */
export const fmtDays = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
export const dayWord = (n: number) => `${fmtDays(n)} ${n === 1 ? "day" : "days"}`;

/** The leave days in a range: every day except Sundays and holidays. Empty when the range is backwards. */
export function leaveDays(from: string, to: string, holidays: ReadonlySet<string>): string[] {
  const out: string[] = [];
  if (!from || !to || to < from) return out;
  for (let d = from, n = 0; d <= to && n < 400; d = addDaysIso(d, 1), n++) if (!isSunday(d) && !holidays.has(d)) out.push(d);
  return out;
}

/** "12 Dec 2026" or "12 Dec 2026 – 14 Dec 2026". */
export const formatRange = (from: string, to: string) => (from === to ? formatDate(from) : `${formatDate(from)} – ${formatDate(to)}`);

/** The first working day after the leave ends (skips Sundays and holidays). */
export function backOn(to: string, holidays: ReadonlySet<string>): string {
  let d = addDaysIso(to, 1);
  for (let n = 0; n < 30 && (isSunday(d) || holidays.has(d)); n++) d = addDaysIso(d, 1);
  return d;
}

export interface Balance {
  left: number;
  of: number;
  unit: "this month" | "this year";
}

/** Everyone's leave, with the counting rules: what's been taken, what's on hold and what's left. */
export class LeaveBook {
  private readonly days = new Map<LeaveSpan, string[]>();
  readonly year: number;
  readonly month: string;

  constructor(
    readonly spans: readonly LeaveSpan[],
    readonly holidays: ReadonlySet<string>,
    readonly today: string,
  ) {
    this.year = Number(today.slice(0, 4));
    this.month = today.slice(0, 7);
  }

  daysOf(span: LeaveSpan): string[] {
    let d = this.days.get(span);
    if (!d) this.days.set(span, (d = leaveDays(span.from, span.to, this.holidays)));
    return d;
  }

  private count(status: LeaveStatus, userId: string, typeId: string | null, prefix: string): number {
    let n = 0;
    for (const s of this.spans) {
      if (s.status !== status || s.userId !== userId || (typeId && s.typeId !== typeId)) continue;
      for (const d of this.daysOf(s)) if (d.startsWith(prefix)) n++;
    }
    return n;
  }

  /** Approved days whose date starts with `prefix` ("2026" or "2026-12"); every type when `typeId` is null. */
  taken(userId: string, typeId: string | null, prefix: string): number {
    return this.count("APPROVED", userId, typeId, prefix);
  }

  /** Pending days, held against the balance until someone decides. */
  held(userId: string, typeId: string, prefix: string): number {
    return this.count("PENDING", userId, typeId, prefix);
  }

  /** Unused days carried into `year` (carry-forward types only), counted from the year the type was added. */
  carryIn(type: LeaveTypeRule, userId: string, year: number): number {
    if (!type.carry) return 0;
    let carried = 0;
    for (let y = type.sinceYear; y < year; y++) carried = Math.max(0, Math.min(type.quota, type.credit * 12) + carried - this.taken(userId, type.id, String(y)));
    return carried;
  }

  /** What's left: of the month for Menstrual Leave (`ym` is that month), of the year so far for the rest. */
  balance(type: LeaveTypeRule, userId: string, ym = this.month): Balance {
    if (isMenstrual(type)) return { left: Math.max(0, type.credit - this.taken(userId, type.id, ym)), of: type.credit, unit: "this month" };
    const year = Number(ym.slice(0, 4));
    const months = ym === this.month ? Number(ym.slice(5, 7)) : 12;
    const of = Math.min(type.quota, type.credit * months) + this.carryIn(type, userId, year);
    return { left: of - this.taken(userId, type.id, String(year)), of, unit: "this year" };
  }

  /** The balance less what's waiting for a decision. `ym` is the month of the leave for Menstrual Leave. */
  available(type: LeaveTypeRule, userId: string, ym = this.month): { left: number; of: number; held: number; unit: Balance["unit"] } {
    const b = this.balance(type, userId, isMenstrual(type) ? ym : this.month);
    const held = this.held(userId, type.id, isMenstrual(type) ? ym : String(this.year));
    return { left: Math.max(0, b.left - held), of: b.of, held, unit: b.unit };
  }

  /** The last day on or before today someone was on approved leave, or "". */
  lastLeave(userId: string): string {
    let last = "";
    for (const s of this.spans) {
      if (s.status !== "APPROVED" || s.userId !== userId) continue;
      for (const d of this.daysOf(s)) if (d <= this.today && d > last) last = d;
    }
    return last;
  }
}

export interface RequestDraft {
  employee: { id: string; name: string; gender: Gender | null };
  type: LeaveTypeRule | null;
  from: string;
  to: string;
  reason: string;
}

/**
 * Who is filing: an approver adding leave for someone ("approver"), or an employee applying for their own ("self").
 * Employees may leave the reason out, and take Menstrual Leave one day at a time in the current month, where it is
 * approved at once. Approvers add a reason, and may record Menstrual Leave for any month of the year.
 */
export type FiledBy = "approver" | "self";

/**
 * Why a request can't go in, or null when it can. The same checks run on the page and on the server (with the
 * employee's row locked, so two requests can't both take the last day).
 */
export function requestProblem(d: RequestDraft, book: LeaveBook, by: FiledBy = "approver"): string | null {
  const t = d.type;
  const self = by === "self";
  if (!t) return self ? "No leave types are set up yet" : "Add a leave type first (Leave types tab)";
  if (t.gender && d.employee.gender !== t.gender) {
    if (!d.employee.gender && !self) return `${t.name} is for ${GENDER_LABEL[t.gender].toLowerCase()} employees only. Set ${d.employee.name}'s gender first (open their leave history)`;
    return `${t.name} is available to ${GENDER_LABEL[t.gender].toLowerCase()} employees only`;
  }
  if (!d.from || !d.to) return "Choose the from and to dates";
  if (d.to < d.from) return "The to date cannot be before the from date";
  const year = String(book.year);
  if (d.from.slice(0, 4) !== year || d.to.slice(0, 4) !== year) return `Choose dates within ${year}`;
  const days = leaveDays(d.from, d.to, book.holidays).length;
  if (!days) return "The selected dates fall only on Sundays or holidays";
  if (book.spans.some((s) => s.userId === d.employee.id && s.status !== "REJECTED" && s.from <= d.to && s.to >= d.from)) {
    return self ? "You already have leave on those dates" : `${d.employee.name} already has leave on those dates`;
  }
  if (isMenstrual(t)) {
    const ym = d.from.slice(0, 7);
    if (self) {
      const month = `${MONTH_NAMES[Number(book.month.slice(5)) - 1]} ${book.year}`;
      if (d.from !== d.to) return "Menstrual Leave is taken one day at a time";
      if (ym !== book.month) return `Menstrual Leave lapses at month end. Pick a date in ${month}`;
      if (book.available(t, d.employee.id, ym).left < 1) return `Menstrual Leave for ${MONTH_NAMES[Number(ym.slice(5)) - 1]} is already taken`;
      return null;
    }
    if (ym !== d.to.slice(0, 7)) return "Menstrual Leave cannot span two months, because unused days lapse at month end";
    if (days > book.available(t, d.employee.id, ym).left) return "Menstrual Leave is 1 paid day per month. Unused days lapse at month end.";
    return null;
  }
  const left = book.available(t, d.employee.id).left;
  if (days > left) return `Only ${dayWord(left)} of ${t.name} left`;
  if (!self && !d.reason.trim()) return "Add a short reason";
  return null;
}

/**
 * All-day events in an Outlook / iCalendar (.ics) file as [date, name] pairs: one per day for events that run
 * several days (up to 14). Timed events are skipped.
 */
export function parseIcsHolidays(ics: string): [string, string][] {
  const lines = ics.replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
  const events: { start?: string; end?: string; name?: string }[] = [];
  let ev: { start?: string; end?: string; name?: string } | null = null;
  const asIso = (v: string) => `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}`;
  for (const line of lines) {
    if (line === "BEGIN:VEVENT") ev = {};
    else if (line === "END:VEVENT") {
      if (ev?.start && ev.name) events.push(ev);
      ev = null;
    } else if (ev) {
      const i = line.indexOf(":");
      if (i < 0) continue;
      const head = line.slice(0, i);
      const key = head.split(";")[0];
      const value = line.slice(i + 1);
      // Only all-day events (a bare date, or VALUE=DATE): a meeting at 3 pm isn't a holiday.
      const allDay = /^\d{8}$/.test(value.trim()) || /VALUE=DATE(?!-)/.test(head);
      if (key === "SUMMARY") ev.name = value.replace(/\\([,;nN\\])/g, (_m, c: string) => (c === "n" || c === "N" ? " " : c)).trim();
      else if (key === "DTSTART" && allDay && /^\d{8}/.test(value)) ev.start = asIso(value);
      else if (key === "DTEND" && allDay && /^\d{8}/.test(value)) ev.end = asIso(value);
    }
  }
  const days: [string, string][] = [];
  for (const e of events) {
    let d = e.start!;
    let n = 0;
    do {
      days.push([d, e.name!.slice(0, 80)]);
      d = addDaysIso(d, 1);
      n++;
    } while (e.end && d < e.end && n < 14);
  }
  return days;
}

/** One CSV cell: quoted, and text that a spreadsheet would run as a formula starts with an apostrophe. */
export function csvCell(value: string | number): string {
  let v = String(value);
  if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
  return `"${v.replace(/"/g, '""')}"`;
}

/** A UTF-8 CSV (with the byte-order mark Excel needs to read ₹ and accents), CRLF line ends. */
export function toCsv(rows: (string | number)[][]): string {
  return `﻿${rows.map((r) => r.map(csvCell).join(",")).join("\r\n")}`;
}
