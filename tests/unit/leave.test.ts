import { describe, expect, it } from "vitest";
import { backOn, csvCell, LeaveBook, leaveDays, type LeaveSpan, type LeaveTypeRule, parseIcsHolidays, requestProblem, toCsv } from "@/lib/leave";

// 11 Dec 2026 is a Friday; 13 Dec and 20 Dec are Sundays; 25 Dec is a holiday below.
const TODAY = "2026-12-11";
const HOLIDAYS = new Set(["2026-12-25", "2026-01-26"]);

const casual: LeaveTypeRule = { id: "casual", code: null, name: "Casual Leave", quota: 12, credit: 1, carry: false, gender: null, sinceYear: 2026, active: true };
const earned: LeaveTypeRule = { id: "earned", code: null, name: "Earned Leave", quota: 15, credit: 1.5, carry: true, gender: null, sinceYear: 2025, active: true };
const menstrual: LeaveTypeRule = { id: "mens", code: "MENSTRUAL", name: "Menstrual Leave", quota: 12, credit: 1, carry: false, gender: "FEMALE", sinceYear: 2026, active: true };

const neha = { id: "neha", name: "Neha Sharma", gender: "FEMALE" as const };
const karthik = { id: "karthik", name: "Karthik Iyer", gender: "MALE" as const };

const span = (userId: string, typeId: string, from: string, to: string, status: LeaveSpan["status"] = "APPROVED"): LeaveSpan => ({ userId, typeId, from, to, status });
const book = (spans: LeaveSpan[] = []) => new LeaveBook(spans, HOLIDAYS, TODAY);

describe("leave days", () => {
  it("leave out Sundays and holidays", () => {
    // Thu 24 – Mon 28 Dec: 25th is a holiday, 27th a Sunday.
    expect(leaveDays("2026-12-24", "2026-12-28", HOLIDAYS)).toEqual(["2026-12-24", "2026-12-26", "2026-12-28"]);
    expect(leaveDays("2026-12-13", "2026-12-13", HOLIDAYS)).toEqual([]);
    expect(leaveDays("2026-12-15", "2026-12-14", HOLIDAYS)).toEqual([]);
  });
  it("bring people back on the next working day", () => {
    expect(backOn("2026-12-12", HOLIDAYS)).toBe("2026-12-14"); // Saturday → Monday
    expect(backOn("2026-12-24", HOLIDAYS)).toBe("2026-12-26"); // the 25th is a holiday
  });
});

describe("balances", () => {
  it("accrue monthly up to the annual quota, less approved days this year", () => {
    const b = book([span("karthik", "casual", "2026-03-02", "2026-03-04"), span("karthik", "casual", "2025-06-02", "2025-06-02")]);
    expect(b.balance(casual, "karthik")).toEqual({ left: 9, of: 12, unit: "this year" });
    expect(b.taken("karthik", null, "2026")).toBe(3);
    expect(b.taken("karthik", "casual", "2026-03")).toBe(3);
  });
  it("hold pending days against what's available", () => {
    const b = book([span("karthik", "casual", "2026-12-14", "2026-12-15", "PENDING"), span("karthik", "casual", "2026-12-16", "2026-12-16", "REJECTED")]);
    expect(b.available(casual, "karthik")).toEqual({ left: 10, of: 12, held: 2, unit: "this year" });
  });
  it("carry unused carry-forward days into the next year", () => {
    // 2025: 18 accrued, capped at 15; 5 taken → 10 carried into 2026, on top of 15 (1.5 × 12, capped).
    const b = book([span("neha", "earned", "2025-04-07", "2025-04-11")]);
    expect(b.carryIn(earned, "neha", 2026)).toBe(10);
    expect(b.balance(earned, "neha")).toEqual({ left: 25, of: 25, unit: "this year" });
    expect(b.carryIn({ ...earned, carry: false }, "neha", 2026)).toBe(0);
  });
  it("give Menstrual Leave one day a month that lapses", () => {
    const b = book([span("neha", "mens", "2026-11-03", "2026-11-03")]);
    expect(b.balance(menstrual, "neha", "2026-11")).toEqual({ left: 0, of: 1, unit: "this month" });
    expect(b.balance(menstrual, "neha", "2026-12")).toEqual({ left: 1, of: 1, unit: "this month" });
  });
  it("find the last day someone was away, up to today", () => {
    const b = book([span("neha", "casual", "2026-12-07", "2026-12-08"), span("neha", "casual", "2026-12-21", "2026-12-21")]);
    expect(b.lastLeave("neha")).toBe("2026-12-08");
    expect(b.lastLeave("karthik")).toBe("");
  });
});

describe("a new request", () => {
  const draft = { employee: karthik, type: casual, from: "2026-12-14", to: "2026-12-15", reason: "Family function" };
  it("goes in when the rules are met", () => {
    expect(requestProblem(draft, book())).toBeNull();
  });
  it("needs a leave type, dates in order and in this year", () => {
    expect(requestProblem({ ...draft, type: null }, book())).toMatch(/Add a leave type first/);
    expect(requestProblem({ ...draft, to: "2026-12-10" }, book())).toBe("The to date cannot be before the from date");
    expect(requestProblem({ ...draft, to: "2027-01-04" }, book())).toBe("Choose dates within 2026");
    expect(requestProblem({ ...draft, from: "2026-12-13", to: "2026-12-13" }, book())).toBe("The selected dates fall only on Sundays or holidays");
  });
  it("can't overlap leave that wasn't rejected", () => {
    expect(requestProblem(draft, book([span("karthik", "casual", "2026-12-15", "2026-12-16", "PENDING")]))).toBe("Karthik Iyer already has leave on those dates");
    expect(requestProblem(draft, book([span("karthik", "casual", "2026-12-15", "2026-12-16", "REJECTED")]))).toBeNull();
  });
  it("can't take more than is left, counting pending days", () => {
    const used = book([span("karthik", "casual", "2026-01-05", "2026-01-15"), span("karthik", "casual", "2026-12-21", "2026-12-21", "PENDING")]);
    // 12 accrued by December, 10 taken (Sunday the 11th isn't), 1 pending → 1 left.
    expect(requestProblem(draft, used)).toBe("Only 1 day of Casual Leave left to request: 1 day is waiting for approval");
    expect(requestProblem({ ...draft, to: "2026-12-14" }, used)).toBeNull();
  });
  it("only counts approved days against the balance, and says when pending days are in the way", () => {
    const b = book([span("karthik", "casual", "2026-01-05", "2026-01-09"), span("karthik", "casual", "2026-12-21", "2026-12-24", "PENDING")]);
    // 12 accrued, 5 approved: 7 left. The 4 pending days don't lower the balance, only what can still be asked for.
    expect(b.balance(casual, "karthik")).toEqual({ left: 7, of: 12, unit: "this year" });
    expect(b.available(casual, "karthik")).toEqual({ left: 3, of: 12, held: 4, unit: "this year" });
    expect(requestProblem({ ...draft, from: "2026-12-14", to: "2026-12-17" }, b)).toBe("Only 3 days of Casual Leave left to request: 4 days are waiting for approval");
    expect(requestProblem({ ...draft, from: "2026-12-14", to: "2026-12-16" }, b)).toBeNull();
    // Once approved, the balance goes down.
    const approved = book([span("karthik", "casual", "2026-01-05", "2026-01-09"), span("karthik", "casual", "2026-12-21", "2026-12-24")]);
    expect(approved.balance(casual, "karthik")).toEqual({ left: 3, of: 12, unit: "this year" });
    expect(requestProblem({ ...draft, from: "2026-12-14", to: "2026-12-17" }, approved)).toBe("Only 3 days of Casual Leave left");
  });
  it("takes no new requests for a leave type that's turned off", () => {
    expect(requestProblem({ ...draft, type: { ...casual, active: false } }, book())).toBe("Casual Leave is turned off, so it takes no new requests");
    expect(requestProblem({ ...draft, type: { ...casual, active: false } }, book(), "self")).toBe("Casual Leave is turned off, so it takes no new requests");
  });
  it("needs a reason, except for Menstrual Leave", () => {
    expect(requestProblem({ ...draft, reason: "  " }, book())).toBe("Add a short reason");
    expect(requestProblem({ employee: neha, type: menstrual, from: "2026-12-14", to: "2026-12-14", reason: "" }, book())).toBeNull();
  });
  it("keeps gender-only types to that gender", () => {
    const mens = { type: menstrual, from: "2026-12-14", to: "2026-12-14", reason: "" };
    expect(requestProblem({ ...mens, employee: karthik }, book())).toBe("Menstrual Leave is available to female employees only");
    expect(requestProblem({ ...mens, employee: { ...neha, gender: null } }, book())).toMatch(/Set Neha Sharma's gender first/);
  });
  it("allows one Menstrual Leave day, in the current month only", () => {
    const mens = { employee: neha, type: menstrual, reason: "" };
    expect(requestProblem({ ...mens, from: "2026-12-14", to: "2026-12-14" }, book([span("neha", "mens", "2026-11-03", "2026-11-03")]))).toBeNull();
    expect(requestProblem({ ...mens, from: "2026-12-14", to: "2026-12-15" }, book())).toBe("Menstrual Leave is taken one day at a time");
    // A month that has ended has lapsed, and next month's day isn't credited yet.
    expect(requestProblem({ ...mens, from: "2026-03-10", to: "2026-03-10" }, book())).toBe("Menstrual Leave lapses at month end. Pick a date in December 2026");
    expect(requestProblem({ ...mens, from: "2026-11-30", to: "2026-11-30" }, book())).toBe("Menstrual Leave lapses at month end. Pick a date in December 2026");
    expect(requestProblem({ ...mens, from: "2026-12-14", to: "2026-12-14" }, book([span("neha", "mens", "2026-12-03", "2026-12-03", "PENDING")]))).toBe("Neha Sharma's Menstrual Leave for December is already requested");
    expect(requestProblem({ ...mens, from: "2026-12-14", to: "2026-12-14" }, book([span("neha", "mens", "2026-12-03", "2026-12-03")]))).toBe("Neha Sharma's Menstrual Leave for December is already taken");
  });
});

describe("an employee applying for their own leave", () => {
  const draft = { employee: karthik, type: casual, from: "2026-12-14", to: "2026-12-15", reason: "" };
  it("may leave the reason out", () => {
    expect(requestProblem(draft, book(), "self")).toBeNull();
  });
  it("is told about their own clashes and gender-only types in the first person", () => {
    expect(requestProblem(draft, book([span("karthik", "casual", "2026-12-15", "2026-12-15", "PENDING")]), "self")).toBe("You already have leave on those dates");
    expect(requestProblem({ ...draft, employee: { ...neha, gender: null }, type: menstrual, to: "2026-12-14" }, book(), "self")).toBe("Menstrual Leave is available to female employees only");
    expect(requestProblem({ ...draft, type: null }, book(), "self")).toBe("No leave types are set up yet");
  });
  it("takes Menstrual Leave one day at a time, in the current month, once", () => {
    const mens = { employee: neha, type: menstrual, reason: "" };
    expect(requestProblem({ ...mens, from: "2026-12-14", to: "2026-12-14" }, book(), "self")).toBeNull();
    expect(requestProblem({ ...mens, from: "2026-12-14", to: "2026-12-15" }, book(), "self")).toBe("Menstrual Leave is taken one day at a time");
    expect(requestProblem({ ...mens, from: "2026-11-30", to: "2026-11-30" }, book(), "self")).toBe("Menstrual Leave lapses at month end. Pick a date in December 2026");
    expect(requestProblem({ ...mens, from: "2026-12-14", to: "2026-12-14" }, book([span("neha", "mens", "2026-12-03", "2026-12-03")]), "self")).toBe("Menstrual Leave for December is already taken");
  });
});

describe("Outlook calendar import", () => {
  const ics = [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "DTSTART;VALUE=DATE:20270126",
    "DTEND;VALUE=DATE:20270127",
    "SUMMARY:Republic Day",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "DTSTART;VALUE=DATE:20271020",
    "DTEND;VALUE=DATE:20271023",
    "SUMMARY:Diwali\\, Bali",
    " pratipada",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "DTSTART;TZID=India Standard Time:20270105T150000",
    "DTEND;TZID=India Standard Time:20270105T160000",
    "SUMMARY:Board meeting",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  it("turns all-day events into one holiday a day, and skips timed ones", () => {
    expect(parseIcsHolidays(ics)).toEqual([
      ["2027-01-26", "Republic Day"],
      ["2027-10-20", "Diwali, Balipratipada"],
      ["2027-10-21", "Diwali, Balipratipada"],
      ["2027-10-22", "Diwali, Balipratipada"],
    ]);
  });
});

describe("CSV export", () => {
  it("quotes cells and defuses spreadsheet formulas", () => {
    expect(csvCell('Say "hi"')).toBe('"Say ""hi"""');
    expect(csvCell("=HYPERLINK(1)")).toBe(`"'=HYPERLINK(1)"`);
    expect(csvCell("-5")).toBe(`"'-5"`);
    expect(csvCell(3)).toBe('"3"');
  });
  it("starts with the byte-order mark Excel needs and uses CRLF", () => {
    expect(toCsv([["a", "b"], [1, 2]])).toBe('﻿"a","b"\r\n"1","2"');
  });
});
