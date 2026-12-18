/**
 * Reading what people type into the app's date and time fields, and the calendar maths behind the pickers. Dates
 * are ISO "YYYY-MM-DD" and times "HH:MM" (24-hour), the same values the browser's own fields used to give.
 */
import { addDaysIso, formatDate, formatTime12 } from "./dates";

export const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
export const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;
/** The calendar's weeks start on Monday. */
export const WEEKDAYS_SHORT = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"] as const;
export const WEEKDAYS_LONG = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

const pad = (n: number) => String(n).padStart(2, "0");

/** ISO for a real date, or null (31 February, month 13, a three-digit year). */
export function isoOf(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1) return null;
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return `${year}-${pad(month)}-${pad(day)}`;
}

const monthFromName = (name: string): number | null => {
  const n = name.toLowerCase().replace(/\.$/, "");
  if (n.length < 3) return null;
  const i = MONTHS_LONG.findIndex((m) => m.toLowerCase().startsWith(n));
  return i < 0 ? null : i + 1;
};

/**
 * The date in what someone typed, or null if it isn't one (yet). Reads "2026-12-18", "18-12-2026", "18/12/2026",
 * "18.12.2026" (day first, as in India), "18 Dec 2026", "18 December 2026", "Dec 18, 2026", and "18 Dec" (this year,
 * from `today`). Years have four digits, so "18 Dec 20" isn't read as the year 20 while it's being typed.
 */
export function parseDateInput(text: string, today: string): string | null {
  const t = text.trim().toLowerCase().replace(/\s+/g, " ");
  if (!t) return null;
  const thisYear = Number(today.slice(0, 4));
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (m) return isoOf(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(t);
  if (m) return isoOf(Number(m[3]), Number(m[2]), Number(m[1]));
  m = /^(\d{1,2})(?:st|nd|rd|th)?[ ,/.-]*([a-z]{3,9}\.?)(?:[ ,/.-]+(\d{4}))?$/.exec(t);
  if (m) {
    const month = monthFromName(m[2]!);
    return month ? isoOf(m[3] ? Number(m[3]) : thisYear, month, Number(m[1])) : null;
  }
  m = /^([a-z]{3,9}\.?) (\d{1,2})(?:st|nd|rd|th)?(?:,? (\d{4}))?$/.exec(t);
  if (m) {
    const month = monthFromName(m[1]!);
    return month ? isoOf(m[3] ? Number(m[3]) : thisYear, month, Number(m[2])) : null;
  }
  return null;
}

/** "18 Dec 2026", the way dates read everywhere in the app. */
export const formatDateInput = (iso: string) => (iso ? formatDate(iso) : "");

/**
 * The time in what someone typed, as "HH:MM", or null. Reads "14:30", "2:30 pm", "2.30pm", "2 pm", "1430" and, once
 * they've finished typing (`complete`: on leaving the field), "2" or "930" too. While they type, a bare "1" isn't
 * taken for 1 o'clock on the way to "10:30".
 */
export function parseTimeInput(text: string, complete = false): string | null {
  const t = text.trim().toLowerCase().replace(/\s+/g, "");
  if (!t) return null;
  let h: number;
  let min: number;
  let period: string | undefined;
  let m = /^(\d{1,2})[:.](\d{2})(am|pm|a|p)?$/.exec(t);
  if (m) [h, min, period] = [Number(m[1]), Number(m[2]), m[3]];
  else if ((m = /^(\d{1,2})(am|pm|a|p)$/.exec(t))) [h, min, period] = [Number(m[1]), 0, m[2]];
  else if ((m = /^(\d{2})(\d{2})$/.exec(t))) [h, min] = [Number(m[1]), Number(m[2])];
  else if (complete && (m = /^(\d)(\d{2})$/.exec(t))) [h, min] = [Number(m[1]), Number(m[2])];
  else if (complete && (m = /^(\d{1,2})$/.exec(t))) [h, min] = [Number(m[1]), 0];
  else return null;
  if (min > 59) return null;
  if (period) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (period.startsWith("p") ? 12 : 0);
  } else if (h > 23) return null;
  return `${pad(h)}:${pad(min)}`;
}

/** "2:30 pm". */
export const formatTimeInput = (hhmm: string) => (hhmm ? formatTime12(hhmm) : "");

/** The 42 days (six weeks, Monday first) the calendar shows for a month (`month` 1–12). */
export function monthGrid(year: number, month: number): string[] {
  const first = `${year}-${pad(month)}-01`;
  const weekday = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday 0 … Sunday 6
  const start = addDaysIso(first, -weekday);
  return Array.from({ length: 42 }, (_, i) => addDaysIso(start, i));
}

/** Monday 0 … Sunday 6. */
export const weekdayOf = (iso: string) => (new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7;

/** The same day `n` months on, kept inside the month (31 Jan + 1 month is 28 or 29 Feb). */
export function addMonthsIso(iso: string, n: number): string {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7)) - 1 + n;
  const year = y + Math.floor(m / 12);
  const month = ((m % 12) + 12) % 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return `${year}-${pad(month + 1)}-${pad(Math.min(Number(iso.slice(8, 10)), last))}`;
}

/** Whether a date is outside [min, max] (either may be empty). */
export const outOfRange = (iso: string, min?: string, max?: string) => (!!min && iso < min) || (!!max && iso > max);

/** "Tuesday, 9 January 2024", what a screen reader hears for a day in the calendar. */
export const longDayLabel = (iso: string) => `${WEEKDAYS_LONG[weekdayOf(iso)]}, ${Number(iso.slice(8, 10))} ${MONTHS_LONG[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
