import { describe, expect, it } from "vitest";
import { backOn, canCancel, csvCell, dueCredits, LEAVE_ALLOTMENT, LEAVE_POLICY, type LeaveCredit, LeaveBook, leaveDays, type LeaveSpan, type LeaveTypeRule, parseIcsHolidays, requestProblem, toCsv, uncappedTypes } from "@/lib/leave";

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
    // The pending days sit in November, so December's 5-day limit stays out of the way.
    const b = book([span("karthik", "casual", "2026-01-05", "2026-01-09"), span("karthik", "casual", "2026-11-23", "2026-11-26", "PENDING")]);
    // 12 accrued, 5 approved: 7 left. The 4 pending days don't lower the balance, only what can still be asked for.
    expect(b.balance(casual, "karthik")).toEqual({ left: 7, of: 12, unit: "this year" });
    expect(b.available(casual, "karthik")).toEqual({ left: 3, of: 12, held: 4, unit: "this year" });
    expect(requestProblem({ ...draft, from: "2026-12-14", to: "2026-12-17" }, b)).toBe("Only 3 days of Casual Leave left to request: 4 days are waiting for approval");
    expect(requestProblem({ ...draft, from: "2026-12-14", to: "2026-12-16" }, b)).toBeNull();
    // Once approved, the balance goes down.
    const approved = book([span("karthik", "casual", "2026-01-05", "2026-01-09"), span("karthik", "casual", "2026-11-23", "2026-11-26")]);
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

describe("Paid Leave", () => {
  const paid: LeaveTypeRule = { id: "paid", code: "PAID", name: "Paid Leave", quota: 12, credit: 1, carry: false, gender: null, sinceYear: 2026, active: true };
  const months = (credits: LeaveCredit[], userId: string) => credits.filter((c) => c.userId === userId).map((c) => c.month);

  it("is credited one day a month for everyone, from January (or the month they joined) to this month", () => {
    const due = dueCredits(
      [
        { id: "neha", joinedOn: null },
        { id: "karthik", joinedOn: "2019-06-03" },
        { id: "new", joinedOn: "2026-09-15" },
        { id: "later", joinedOn: "2026-12-20" },
      ],
      paid,
      TODAY,
    );
    expect(months(due, "neha")).toEqual(["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]);
    expect(months(due, "karthik")).toHaveLength(12);
    // Joined in September: September to December. Not joined yet: nothing.
    expect(months(due, "new")).toEqual(["2026-09", "2026-10", "2026-11", "2026-12"]);
    expect(months(due, "later")).toEqual([]);
    expect(due.every((c) => c.days === 1 && c.typeId === "paid")).toBe(true);
  });

  it("starts again in January: only that month's credit is due, and last year's don't count", () => {
    expect(months(dueCredits([{ id: "neha", joinedOn: null }], paid, "2027-01-01"), "neha")).toEqual(["2027-01"]);
    const credits: LeaveCredit[] = [
      ...Array.from({ length: 12 }, (_, i) => ({ userId: "neha", typeId: "paid", month: `2026-${String(i + 1).padStart(2, "0")}`, days: 1 })),
      { userId: "neha", typeId: "paid", month: "2027-01", days: 1 },
    ];
    // 2026 ended with 8 unused (4 taken); on 1 Jan 2027 they lapse and the year starts from 1.
    const spans = [span("neha", "paid", "2026-03-02", "2026-03-05")];
    const dec = new LeaveBook(spans, HOLIDAYS, "2026-12-31", credits);
    expect(dec.balance(paid, "neha")).toEqual({ left: 8, of: 12, unit: "this year" });
    const jan = new LeaveBook(spans, HOLIDAYS, "2027-01-04", credits);
    expect(jan.balance(paid, "neha")).toEqual({ left: 1, of: 1, unit: "this year" });
    expect(jan.paidSummary(paid, "neha")).toEqual({ available: 1, held: 0, carried: 0, taken: 0, credited: 1, thisMonth: 1, quota: 12 });
  });

  it("never credits more than the annual quota", () => {
    expect(dueCredits([{ id: "neha", joinedOn: null }], { ...paid, quota: 5 }, TODAY)).toHaveLength(5);
  });

  it("carries unused days from month to month; this month's credit is the last to be used", () => {
    // Credited Jan–Dec (12); 3 days approved in March and 1 pending in December.
    const credits = dueCredits([{ id: "neha", joinedOn: null }], paid, TODAY);
    const b = new LeaveBook([span("neha", "paid", "2026-03-02", "2026-03-04"), span("neha", "paid", "2026-12-14", "2026-12-14", "PENDING")], HOLIDAYS, TODAY, credits);
    expect(b.paidSummary(paid, "neha")).toEqual({ available: 9, held: 1, carried: 8, taken: 3, credited: 12, thisMonth: 1, quota: 12 });
    expect(b.available(paid, "neha")).toEqual({ left: 8, of: 12, held: 1, unit: "this year" });
  });

  it("can only be taken up to what's been credited so far", () => {
    // Joined in October: 3 days credited by 11 December.
    const credits = dueCredits([{ id: "neha", joinedOn: "2026-10-01" }], paid, TODAY);
    const b = new LeaveBook([], HOLIDAYS, TODAY, credits);
    expect(requestProblem({ employee: neha, type: paid, from: "2026-12-14", to: "2026-12-17", reason: "" }, b, "self")).toBe("Only 3 days of Paid Leave left");
    expect(requestProblem({ employee: karthik, type: paid, from: "2026-12-14", to: "2026-12-14", reason: "" }, new LeaveBook([], HOLIDAYS, TODAY, dueCredits([{ id: "karthik", joinedOn: null }], paid, TODAY)), "self")).toBeNull();
  });

  it("only goes down on approval: rejected and cancelled requests count for nothing and free their dates", () => {
    const credits = dueCredits([{ id: "neha", joinedOn: null }], paid, TODAY);
    const b = new LeaveBook([span("neha", "paid", "2026-12-14", "2026-12-15", "REJECTED"), span("neha", "paid", "2026-12-16", "2026-12-17", "CANCELLED")], HOLIDAYS, TODAY, credits);
    expect(b.balance(paid, "neha").left).toBe(12);
    expect(b.available(paid, "neha").held).toBe(0);
    expect(requestProblem({ employee: neha, type: paid, from: "2026-12-14", to: "2026-12-17", reason: "" }, b, "self")).toBeNull();
  });
});

describe("cancelling", () => {
  it("is possible while a request is pending, or before approved leave begins", () => {
    expect(canCancel({ status: "PENDING", from: "2026-12-01" }, TODAY)).toBe(true);
    expect(canCancel({ status: "APPROVED", from: "2026-12-14" }, TODAY)).toBe(true);
    expect(canCancel({ status: "APPROVED", from: TODAY }, TODAY)).toBe(false);
    expect(canCancel({ status: "REJECTED", from: "2026-12-14" }, TODAY)).toBe(false);
    expect(canCancel({ status: "CANCELLED", from: "2026-12-14" }, TODAY)).toBe(false);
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

describe("the company leave policy", () => {
  const unpaid: LeaveTypeRule = { id: "unpaid", code: "UNPAID", name: "Unpaid Leave", quota: 20, credit: 20, carry: false, gender: null, sinceYear: 2026, active: true };
  const uncapped = uncappedTypes([casual, unpaid, menstrual]);
  const draft = (type: LeaveTypeRule, from: string, to = from) => ({ employee: neha, type, from, to, reason: "Family" });

  it("says what it is: 12 paid, 20 unpaid, 11 holidays, 5 a month, no encashment, 43 days in all", () => {
    expect(LEAVE_ALLOTMENT).toBe(32);
    expect(LEAVE_POLICY.join(" ")).toMatch(/12 paid leaves.*20 unpaid leaves.*11 national holidays.*At most 5 days of leave a month.*No leave encashment.*43 days allotted/);
  });
  it("leaves Menstrual Leave out of the limits", () => {
    expect([...uncapped]).toEqual(["mens"]);
  });
  it("gives all 20 unpaid days from 1 January, and no more", () => {
    const january = new LeaveBook([], HOLIDAYS, "2026-01-05");
    expect(january.balance(unpaid, "neha")).toEqual({ left: 20, of: 20, unit: "this year" });
    const b = book([span("neha", "unpaid", "2026-03-02", "2026-03-06"), span("neha", "unpaid", "2026-04-06", "2026-04-10"), span("neha", "unpaid", "2026-05-04", "2026-05-08"), span("neha", "unpaid", "2026-06-01", "2026-06-05")]);
    expect(b.balance(unpaid, "neha").left).toBe(0);
    expect(requestProblem(draft(unpaid, "2026-12-14"), b, "self", uncapped)).toBe("Only 0 days of Unpaid Leave left");
  });
  it("allows at most 5 days of leave a month, counting approved and pending days of every type but Menstrual Leave", () => {
    const b = book([
      span("neha", "casual", "2026-12-01", "2026-12-03"),
      span("neha", "unpaid", "2026-12-07", "2026-12-07", "PENDING"),
      span("neha", "mens", "2026-12-08", "2026-12-08"),
      span("neha", "casual", "2026-12-09", "2026-12-09", "REJECTED"),
      span("neha", "casual", "2026-12-10", "2026-12-10", "CANCELLED"),
    ]);
    expect(b.monthDays("neha", "2026-12", uncapped)).toBe(4);
    expect(requestProblem(draft(unpaid, "2026-12-10"), b, "self", uncapped)).toBeNull();
    expect(requestProblem(draft(unpaid, "2026-12-10", "2026-12-11"), b, "self", uncapped)).toBe("You can take up to 5 days of leave a month: with the 4 days already booked, this would make 6 in December 2026");
    expect(requestProblem(draft(casual, "2026-12-10", "2026-12-11"), b, "approver", uncapped)).toBe("Neha Sharma can take up to 5 days of leave a month: with the 4 days already booked, this would make 6 in December 2026");
    // Menstrual Leave goes by its own rule, whatever else is booked that month.
    expect(requestProblem(draft(menstrual, "2026-12-11"), b, "self", uncapped)).toBe("Menstrual Leave for December is already taken");
  });
  it("counts each month of a request on its own, and a 6-day week is too much for any month", () => {
    const b = book([span("neha", "casual", "2026-12-07", "2026-12-08")]);
    // 30 Nov is in November (1 day); 1–4 Dec make 6 with the 2 booked.
    expect(requestProblem(draft(casual, "2026-11-30", "2026-12-04"), b, "self", uncapped)).toBe("You can take up to 5 days of leave a month: with the 2 days already booked, this would make 6 in December 2026");
    expect(requestProblem(draft(casual, "2026-11-30", "2026-12-03"), b, "self", uncapped)).toBeNull();
    expect(requestProblem(draft(unpaid, "2026-03-02", "2026-03-07"), book(), "self", uncapped)).toBe("You can take up to 5 days of leave a month: this would make 6 in March 2026");
  });
  it("counts approved leave of every type but Menstrual Leave toward the 32 days allotted a year", () => {
    const b = book([
      span("neha", "casual", "2026-02-02", "2026-02-06"),
      span("neha", "unpaid", "2026-03-02", "2026-03-04"),
      span("neha", "unpaid", "2026-04-06", "2026-04-06", "PENDING"),
      span("neha", "mens", "2026-05-05", "2026-05-05"),
      span("neha", "casual", "2025-06-02", "2025-06-02"),
    ]);
    expect(b.allotmentTaken("neha", "2026", uncapped)).toBe(8);
    expect(b.allotmentTaken("neha", "2025", uncapped)).toBe(1);
  });
});
