import { describe, expect, it } from "vitest";
import { addMonthsIso, formatDateInput, formatTimeInput, longDayLabel, monthGrid, outOfRange, parseDateInput, parseTimeInput } from "@/lib/date-input";

const TODAY = "2026-12-18";

describe("typed dates", () => {
  it("read ISO, day-first numbers and month names", () => {
    for (const t of ["2026-01-05", "5-1-2026", "05/01/2026", "5.1.2026", "5 Jan 2026", "5 January 2026", "5th Jan, 2026", "Jan 5, 2026", "jan 5 2026", "  5  JAN  2026 "]) {
      expect(parseDateInput(t, TODAY), t).toBe("2026-01-05");
    }
  });
  it("take this year when the year is left out", () => {
    expect(parseDateInput("25 Dec", TODAY)).toBe("2026-12-25");
    expect(parseDateInput("March 3", TODAY)).toBe("2026-03-03");
  });
  it("refuse what isn't a real date, or isn't finished yet", () => {
    for (const t of ["", "31 Feb 2026", "2026-13-01", "32/01/2026", "5 Jan 20", "5/1/26", "5 Ja", "someday", "2026-1"]) expect(parseDateInput(t, TODAY), t).toBeNull();
    expect(parseDateInput("29 Feb 2028", TODAY)).toBe("2028-02-29");
  });
  it("show the way the rest of the app writes dates", () => {
    expect(formatDateInput("2026-01-05")).toBe("5 Jan 2026");
    expect(formatDateInput("")).toBe("");
    expect(longDayLabel("2024-01-09")).toBe("Tuesday, 9 January 2024");
  });
});

describe("typed times", () => {
  it("read 24-hour and am / pm times", () => {
    expect(parseTimeInput("14:30")).toBe("14:30");
    expect(parseTimeInput("2:30 pm")).toBe("14:30");
    expect(parseTimeInput("2.30PM")).toBe("14:30");
    expect(parseTimeInput("12:15 am")).toBe("00:15");
    expect(parseTimeInput("12 pm")).toBe("12:00");
    expect(parseTimeInput("9a")).toBe("09:00");
    expect(parseTimeInput("0930")).toBe("09:30");
  });
  it("wait for the whole time while it's being typed, and fill in the rest on leaving the field", () => {
    expect(parseTimeInput("1")).toBeNull();
    expect(parseTimeInput("10:3")).toBeNull();
    expect(parseTimeInput("930")).toBeNull();
    expect(parseTimeInput("930", true)).toBe("09:30");
    expect(parseTimeInput("9", true)).toBe("09:00");
  });
  it("refuse times that don't exist", () => {
    for (const t of ["24:00", "13 pm", "10:60", "0 am", "noon"]) expect(parseTimeInput(t, true), t).toBeNull();
  });
  it("show as the app writes times", () => {
    expect(formatTimeInput("14:30")).toBe("2:30 pm");
    expect(formatTimeInput("00:05")).toBe("12:05 am");
  });
});

describe("the calendar", () => {
  it("shows six weeks from the Monday on or before the 1st", () => {
    const jan = monthGrid(2024, 1);
    expect(jan).toHaveLength(42);
    expect(jan[0]).toBe("2024-01-01"); // 1 Jan 2024 was a Monday
    expect(monthGrid(2026, 12)[0]).toBe("2026-11-30"); // 1 Dec 2026 is a Tuesday
  });
  it("moves by months without spilling into the next one", () => {
    expect(addMonthsIso("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonthsIso("2026-01-15", -1)).toBe("2025-12-15");
    expect(addMonthsIso("2026-03-31", 12)).toBe("2027-03-31");
  });
  it("knows the dates outside a field's range", () => {
    expect(outOfRange("2026-12-17", "2026-12-18")).toBe(true);
    expect(outOfRange("2026-12-19", undefined, "2026-12-18")).toBe(true);
    expect(outOfRange("2026-12-18", "2026-12-18", "2026-12-18")).toBe(false);
  });
});
