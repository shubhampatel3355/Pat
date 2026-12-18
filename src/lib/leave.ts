/**
 * Leave Management rules, shared by the page (live previews) and the server actions (the checks that count).
 *
 * - A leave day is any day in the range except Sundays and company holidays.
 * - Paid Leave (code PAID) is for everyone: 1 day is credited on the 1st of each month (from the month someone joins),
 *   recorded in leave_credits. Unused days carry from month to month, 12 a year at most, and lapse on 31 December:
 *   a year's balance is that year's credits less the days approved in it.
 * - Other types accrue monthly: min(annual quota, monthly credit × months so far this year), plus what carried in
 *   from last year for carry-forward types.
 * - A balance only goes down when leave is approved; days waiting for a decision are held, so they can't be asked
 *   for twice. Rejected and cancelled requests count for nothing.
 * - Menstrual Leave (code MENSTRUAL) is 1 paid day a calendar month, for women only: it's taken one day at a time in
 *   the current month, unused days lapse at month end (12 a year at most, none carried), it needs no reason, and
 *   approvers only ever see it as "Menstrual Leave".
 */
import { addDaysIso, formatDate } from "./dates";

export type Gender = "FEMALE" | "MALE";
export type LeaveStatus = "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";

export const PAID_CODE = "PAID";
export const PAID_RULE =
  "For everyone: 1 day is credited on the 1st of every month. Unused days carry to the next month, up to 12 a year, and lapse on 31 December; January starts again with 1.";
export const UNPAID_CODE = "UNPAID";
export const UNPAID_RULE = "For everyone: up to 20 unpaid days a year, all available from 1 January, each approved by management. They don't carry over: unused days lapse on 31 December.";
export const MENSTRUAL_CODE = "MENSTRUAL";
export const MENSTRUAL_RULE =
  "Paid, 1 day credited per month and taken one day at a time in that month. Unused days lapse at month end and do not carry into the next year. Approvers see this only as “Menstrual Leave”.";

/** The company's leave policy, on the employee's Leaves page and the approvers' Leave types tab. */
export const MONTHLY_LEAVE_LIMIT = 5;
export const PAID_DAYS_A_YEAR = 12;
export const UNPAID_DAYS_A_YEAR = 20;
export const NATIONAL_HOLIDAYS = 11;
/** Paid and unpaid days together: more than this in a year falls under the poor attendance policy. */
export const LEAVE_ALLOTMENT = PAID_DAYS_A_YEAR + UNPAID_DAYS_A_YEAR;
export const LEAVE_POLICY = [
  `${PAID_DAYS_A_YEAR} paid leaves a year: 1 day is credited on the 1st of each month, and unused days carry to the next month.`,
  `Up to ${UNPAID_DAYS_A_YEAR} unpaid leaves a year.`,
  `${NATIONAL_HOLIDAYS} national holidays on top of these. Sundays and holidays aren't counted as leave.`,
  `At most ${MONTHLY_LEAVE_LIMIT} days of leave a month, each approved by management. Menstrual Leave is separate.`,
  "No leave encashment: leave not taken by 31 December lapses.",
  `Taking more than the ${LEAVE_ALLOTMENT + NATIONAL_HOLIDAYS} days allotted (${PAID_DAYS_A_YEAR} paid + ${UNPAID_DAYS_A_YEAR} unpaid + ${NATIONAL_HOLIDAYS} holidays) can lead to termination under the poor attendance policy.`,
] as const;

/** Colours for new leave types, in order (Menstrual Leave keeps its own purple). */
export const LEAVE_PALETTE = ["#0E7C86", "#B5446E", "#7A6A1C", "#4B5FBF", "#A8641B", "#2C7A5F"] as const;

export const GENDER_LABEL: Record<Gender, string> = { FEMALE: "Female", MALE: "Male" };

export const LEAVE_STATUS: Record<LeaveStatus, { label: string; color: string }> = {
  PENDING: { label: "Pending", color: "#F5B73B" },
  APPROVED: { label: "Approved", color: "#3E9B52" },
  REJECTED: { label: "Rejected", color: "#8A8A90" },
  CANCELLED: { label: "Cancelled", color: "#B9B9BE" },
};

/** Requests that hold their dates and count against a balance (rejected and cancelled ones don't). */
export const isLive = (status: LeaveStatus) => status === "PENDING" || status === "APPROVED";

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
  /** Off: no new requests. Its history, balances and pending requests stay. */
  active: boolean;
}

/** Paid Leave credited to someone for a month. */
export interface LeaveCredit {
  userId: string;
  typeId: string;
  /** "YYYY-MM" */
  month: string;
  days: number;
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
export const isPaidLeave = (t: { code: string | null } | null | undefined) => t?.code === PAID_CODE;
export const isUnpaidLeave = (t: { code: string | null } | null | undefined) => t?.code === UNPAID_CODE;
/** What a built-in type's "Rules locked" badge explains. */
export const builtInRule = (t: { code: string | null }) => (isPaidLeave(t) ? PAID_RULE : isUnpaidLeave(t) ? UNPAID_RULE : isMenstrual(t) ? MENSTRUAL_RULE : "");
/** The types the monthly limit and the yearly allotment leave out: Menstrual Leave, a separate policy. */
export const uncappedTypes = (types: readonly { id: string; code: string | null }[]): ReadonlySet<string> => new Set(types.filter(isMenstrual).map((t) => t.id));

export const isSunday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay() === 0;

/** "3" or "1.5": days are whole, quotas and credits can be halves. */
export const fmtDays = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
export const dayWord = (n: number) => `${fmtDays(n)} ${n === 1 ? "day" : "days"}`;

/** What an approver can do when a balance is too low to approve: Paid Leave's rules are fixed, so only time adds more. */
export const shortfallAdvice = (t: { code: string | null; credit: number }) =>
  isPaidLeave(t) ? `Reject it: Paid Leave builds up by ${dayWord(t.credit)} a month.` : "Reject it, or raise the leave type's quota first.";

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

/** The Paid Leave summary on someone's Leaves page. */
export interface PaidLeaveSummary {
  /** Credited this year less the days approved: what can still be taken (pending days not yet deducted). */
  available: number;
  /** Days in pending requests, held against `available`. */
  held: number;
  /** Of `available`, what built up in earlier months of this year (this month's credit is used last). */
  carried: number;
  /** Days of approved Paid Leave this year. */
  taken: number;
  /** Credited so far this year. */
  credited: number;
  /** Credited for this month (0 before it's credited, or before someone joins). */
  thisMonth: number;
  /** The most a year can credit. */
  quota: number;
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
    readonly credits: readonly LeaveCredit[] = [],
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

  /** Paid Leave credited to someone in months starting with `prefix` ("2026" or "2026-12"). */
  credited(userId: string, typeId: string, prefix: string): number {
    let n = 0;
    for (const c of this.credits) if (c.userId === userId && c.typeId === typeId && c.month.startsWith(prefix)) n += c.days;
    return n;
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
    if (isPaidLeave(type)) {
      const of = this.credited(userId, type.id, String(year));
      return { left: of - this.taken(userId, type.id, String(year)), of, unit: "this year" };
    }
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

  /** Paid Leave at a glance, this year. Leave uses the oldest days first, so this month's credit is the last to go. */
  paidSummary(type: LeaveTypeRule, userId: string): PaidLeaveSummary {
    const year = String(this.year);
    const credited = this.credited(userId, type.id, year);
    const taken = this.taken(userId, type.id, year);
    const available = credited - taken;
    const thisMonth = this.credited(userId, type.id, this.month);
    return { available, held: this.held(userId, type.id, year), carried: Math.max(0, available - thisMonth), taken, credited, thisMonth, quota: type.quota };
  }

  /** Days pending or approved in month `ym`, of every type but `uncapped` ones: what the monthly limit counts. */
  monthDays(userId: string, ym: string, uncapped: ReadonlySet<string>): number {
    let n = 0;
    for (const s of this.spans) {
      if (!isLive(s.status) || s.userId !== userId || uncapped.has(s.typeId)) continue;
      for (const d of this.daysOf(s)) if (d.startsWith(ym)) n++;
    }
    return n;
  }

  /** Approved days in `year` of every type but `uncapped` ones: what the yearly allotment counts. */
  allotmentTaken(userId: string, year: string, uncapped: ReadonlySet<string>): number {
    let n = 0;
    for (const s of this.spans) {
      if (s.status !== "APPROVED" || s.userId !== userId || uncapped.has(s.typeId)) continue;
      for (const d of this.daysOf(s)) if (d.startsWith(year)) n++;
    }
    return n;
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
 * Employees may leave the reason out (their own Menstrual Leave is approved at once); approvers add one. Either way
 * Menstrual Leave is one day in the current month: a month that has ended has lapsed, and next month's isn't credited yet.
 */
export type FiledBy = "approver" | "self";

/**
 * Why a request can't go in, or null when it can. The same checks run on the page and on the server (with the
 * employee's row locked, so two requests can't both take the last day).
 */
export function requestProblem(d: RequestDraft, book: LeaveBook, by: FiledBy = "approver", uncapped: ReadonlySet<string> = new Set()): string | null {
  const t = d.type;
  const self = by === "self";
  if (!t) return self ? "No leave types are set up yet" : "Add a leave type first (Leave types tab)";
  if (!t.active) return `${t.name} is turned off, so it takes no new requests`;
  if (t.gender && d.employee.gender !== t.gender) {
    if (!d.employee.gender && !self) return `${t.name} is for ${GENDER_LABEL[t.gender].toLowerCase()} employees only. Set ${d.employee.name}'s gender first (in Teams, or in their leave history)`;
    return `${t.name} is available to ${GENDER_LABEL[t.gender].toLowerCase()} employees only`;
  }
  if (!d.from || !d.to) return "Choose the from and to dates";
  if (d.to < d.from) return "The to date cannot be before the from date";
  const year = String(book.year);
  if (d.from.slice(0, 4) !== year || d.to.slice(0, 4) !== year) return `Choose dates within ${year}`;
  const days = leaveDays(d.from, d.to, book.holidays).length;
  if (!days) return "The selected dates fall only on Sundays or holidays";
  if (book.spans.some((s) => s.userId === d.employee.id && isLive(s.status) && s.from <= d.to && s.to >= d.from)) {
    return self ? "You already have leave on those dates" : `${d.employee.name} already has leave on those dates`;
  }
  if (isMenstrual(t)) {
    const month = MONTH_NAMES[Number(book.month.slice(5)) - 1];
    if (d.from !== d.to) return "Menstrual Leave is taken one day at a time";
    if (d.from.slice(0, 7) !== book.month) return `Menstrual Leave lapses at month end. Pick a date in ${month} ${book.year}`;
    const avail = book.available(t, d.employee.id, book.month);
    if (avail.left < 1) return `${self ? "" : `${d.employee.name}'s `}Menstrual Leave for ${month} is already ${avail.held ? "requested" : "taken"}`;
    return null;
  }
  // Balances only go down once leave is approved, but days waiting for a decision can't be asked for twice.
  const { left, held } = book.available(t, d.employee.id);
  if (days > left) return held ? `Only ${dayWord(left)} of ${t.name} left to request: ${dayWord(held)} ${held === 1 ? "is" : "are"} waiting for approval` : `Only ${dayWord(left)} of ${t.name} left`;
  // Policy: at most 5 days of leave a month, counting what's approved or waiting in that month (Menstrual Leave aside).
  const byMonth = new Map<string, number>();
  for (const day of leaveDays(d.from, d.to, book.holidays)) byMonth.set(day.slice(0, 7), (byMonth.get(day.slice(0, 7)) ?? 0) + 1);
  for (const [ym, n] of byMonth) {
    const booked = book.monthDays(d.employee.id, ym, uncapped);
    if (booked + n > MONTHLY_LEAVE_LIMIT) {
      const month = `${MONTH_NAMES[Number(ym.slice(5)) - 1]} ${ym.slice(0, 4)}`;
      return `${self ? "You" : d.employee.name} can take up to ${MONTHLY_LEAVE_LIMIT} days of leave a month: ${booked ? `with the ${dayWord(booked)} already booked, ` : ""}this would make ${booked + n} in ${month}`;
    }
  }
  if (!self && !d.reason.trim()) return "Add a short reason";
  return null;
}

/**
 * Whether someone can still cancel their request: while it's pending, or before approved leave begins (`today` is
 * before its first day). Their balance gets the days back.
 */
export const canCancel = (r: { status: LeaveStatus; from: string }, today: string) => r.status === "PENDING" || (r.status === "APPROVED" && r.from > today);

/**
 * The Paid Leave credits due by `today`: for each person, one credit for every month of this year from the month they
 * joined (January if earlier, or not recorded), up to this month, never more than the annual quota in a year.
 * Writing them is idempotent (one row per person and month), so this can run as often as wanted.
 */
export function dueCredits(people: readonly { id: string; joinedOn: string | null }[], type: LeaveTypeRule, today: string): LeaveCredit[] {
  const year = today.slice(0, 4);
  const thisMonth = Number(today.slice(5, 7));
  const out: LeaveCredit[] = [];
  for (const p of people) {
    if (p.joinedOn && p.joinedOn > today) continue;
    const first = p.joinedOn && p.joinedOn.slice(0, 4) === year ? Number(p.joinedOn.slice(5, 7)) : 1;
    let total = 0;
    for (let m = first; m <= thisMonth; m++) {
      const days = Math.min(type.credit, type.quota - total);
      if (days <= 0) break;
      total += days;
      out.push({ userId: p.id, typeId: type.id, month: `${year}-${String(m).padStart(2, "0")}`, days });
    }
  }
  return out;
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

// CSV helpers moved to ./csv (shared with WIP import / export); still exported here for the leave report.
export { csvCell, toCsv } from "./csv";
