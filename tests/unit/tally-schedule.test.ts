import { describe, expect, it } from "vitest";
import {
  bookRange,
  currentYearMonths,
  DAY,
  dueReports,
  freshness,
  HISTORY_PER_RUN,
  HISTORY_PER_RUN_V1,
  HOUR,
  isDue,
  MINUTE,
  monthsStored,
  retryDelay,
  streamOf,
  type ReportState,
} from "@/server/tally/schedule";

const NOW = new Date("2026-12-17T10:00:00+05:30");
const TODAY = "2026-12-17";
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const state = (key: string, patch: Partial<ReportState> = {}): ReportState => ({ key, lastAttemptAt: null, lastSuccessAt: null, lastError: null, failures: 0, retryAt: null, requestedAt: null, ...patch });
const synced = (key: string, at: Date) => state(key, { lastAttemptAt: at, lastSuccessAt: at });
const all = (at: Date) => new Map(["payroll", "masters", ...bookRange(TODAY).map((m) => `daybook|${m}`)].map((k) => [k, synced(k, at)]));

describe("which months are kept in step with TallyPrime", () => {
  it("runs from April of last financial year to this month; Finance needs this year's", () => {
    const range = bookRange(TODAY);
    expect(range).toHaveLength(21);
    expect(range[0]).toBe("2025-04");
    expect(range[20]).toBe("2026-12");
    expect(bookRange("2026-04-02")).toHaveLength(13);
    expect(currentYearMonths(TODAY)).toEqual(["2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]);
  });

  it("tells this month, last month and earlier months apart, across the year's turn", () => {
    expect(streamOf("payroll", TODAY)).toBe("payroll");
    expect(streamOf("masters", TODAY)).toBe("masters");
    expect(streamOf("daybook|2026-12", TODAY)).toBe("current");
    expect(streamOf("daybook|2026-11", TODAY)).toBe("previous");
    expect(streamOf("daybook|2026-10", TODAY)).toBe("history");
    expect(streamOf("daybook|2026-03", "2026-04-01")).toBe("previous");
    expect(streamOf("daybook|2026-12", "2027-01-01")).toBe("previous");
  });
});

describe("which months the app has", () => {
  it("counts those read one by one, and those stored before reports were tracked that way", () => {
    const states = new Map([
      ["daybook|2026-12", synced("daybook|2026-12", ago(HOUR))],
      ["daybook|2026-11", state("daybook|2026-11", { lastAttemptAt: ago(HOUR), lastError: "refused", failures: 1 })],
    ]);
    const range = ["2026-09", "2026-10", "2026-11", "2026-12"];
    expect(monthsStored(range, states, {})).toEqual(["2026-12"]);
    // What the version before left: a fingerprint for each month it had stored.
    expect(monthsStored(range, states, { "2026-10": "a1b2", "2026-11": "c3d4" })).toEqual(["2026-10", "2026-11", "2026-12"]);
  });
});

describe("when a report is due", () => {
  it("is due when never read, every 30 minutes for the payroll and this month, daily for ledgers and last month", () => {
    expect(isDue(undefined, "payroll", NOW)).toBe(true);
    // The program runs every 30 minutes, give or take: a report read at the last run is due at this one.
    expect(isDue(synced("payroll", ago(28 * MINUTE)), "payroll", NOW)).toBe(true);
    expect(isDue(synced("payroll", ago(15 * MINUTE)), "payroll", NOW)).toBe(false);
    expect(isDue(synced("masters", ago(23 * HOUR + 40 * MINUTE)), "masters", NOW)).toBe(true);
    expect(isDue(synced("masters", ago(20 * HOUR)), "masters", NOW)).toBe(false);
    expect(isDue(synced("daybook|2025-06", ago(6 * DAY)), "history", NOW)).toBe(false);
    expect(isDue(synced("daybook|2025-06", ago(7 * DAY)), "history", NOW)).toBe(true);
  });

  it("is due at once when asked for from the app, until the program has tried it", () => {
    const fresh = synced("masters", ago(1 * HOUR));
    expect(isDue({ ...fresh, requestedAt: ago(5 * MINUTE) }, "masters", NOW)).toBe(true);
    expect(isDue({ ...fresh, requestedAt: ago(2 * HOUR) }, "masters", NOW)).toBe(false);
  });

  it("backs off after failures in a row: 15 minutes, doubling, at most 6 hours; Retry skips the wait", () => {
    expect([1, 2, 3, 4, 5, 6, 10].map((n) => retryDelay(n) / MINUTE)).toEqual([15, 30, 60, 120, 240, 360, 360]);
    const failing = state("daybook|2025-06", { lastAttemptAt: ago(10 * MINUTE), lastError: "timed out", failures: 3, retryAt: new Date(NOW.getTime() + 50 * MINUTE) });
    expect(isDue(failing, "history", NOW)).toBe(false);
    expect(isDue({ ...failing, retryAt: ago(1 * MINUTE) }, "history", NOW)).toBe(true);
    expect(isDue({ ...failing, requestedAt: ago(1 * MINUTE), retryAt: null }, "history", NOW)).toBe(true);
  });
});

describe("what a run asks for", () => {
  it("starts with the payroll, the ledgers and the two latest months, then backfills a batch of earlier months, newest first", () => {
    const plan = dueReports(new Map(), TODAY, NOW).map((d) => d.key);
    expect(plan.slice(0, 4)).toEqual(["payroll", "masters", "daybook|2026-12", "daybook|2026-11"]);
    expect(plan.slice(4)).toHaveLength(HISTORY_PER_RUN);
    expect(plan[4]).toBe("daybook|2026-10");
    expect(plan[plan.length - 1]).toBe("daybook|2025-11");
    // Older programs upload everything at the end and are stopped after 10 minutes: they get a smaller batch.
    expect(dueReports(new Map(), TODAY, NOW, HISTORY_PER_RUN_V1)).toHaveLength(4 + HISTORY_PER_RUN_V1);
  });

  it("carries on where an interrupted backfill stopped", () => {
    const states = new Map([...all(ago(10 * MINUTE))].filter(([k]) => k >= "daybook|2025-09" || !k.startsWith("daybook|")));
    expect(dueReports(states, TODAY, NOW).map((d) => d.key)).toEqual(["daybook|2025-08", "daybook|2025-07", "daybook|2025-06", "daybook|2025-05", "daybook|2025-04"]);
  });

  it("then asks only for what's due: every 30 minutes the payroll and this month, daily the ledgers and last month", () => {
    expect(dueReports(all(ago(10 * MINUTE)), TODAY, NOW)).toEqual([]);
    expect(dueReports(all(ago(31 * MINUTE)), TODAY, NOW).map((d) => d.key)).toEqual(["payroll", "daybook|2026-12"]);
    expect(dueReports(all(ago(25 * HOUR)), TODAY, NOW).map((d) => d.key)).toEqual(["payroll", "masters", "daybook|2026-12", "daybook|2026-11"]);
  });

  it("checks earlier months again weekly, the longest unchecked first, a batch at a time", () => {
    const states = all(ago(1 * HOUR));
    for (const [i, m] of ["2025-07", "2025-05", "2026-02"].entries()) states.set(`daybook|${m}`, synced(`daybook|${m}`, ago((8 + i) * DAY)));
    expect(dueReports(states, TODAY, NOW).map((d) => d.key)).toEqual(["payroll", "daybook|2026-12", "daybook|2026-02", "daybook|2025-05", "daybook|2025-07"]);
    const everything = all(ago(8 * DAY));
    expect(dueReports(everything, TODAY, NOW).filter((d) => d.stream === "history")).toHaveLength(HISTORY_PER_RUN);
  });

  it("leaves out a month that is backing off after failures", () => {
    const states = all(ago(1 * HOUR));
    states.set("daybook|2025-06", state("daybook|2025-06", { lastAttemptAt: ago(5 * MINUTE), lastError: "Tally took too long", failures: 2, retryAt: new Date(NOW.getTime() + 25 * MINUTE) }));
    expect(dueReports(states, TODAY, NOW).map((d) => d.key)).toEqual(["payroll", "daybook|2026-12"]);
  });
});

describe("how fresh each kind of report is", () => {
  it("is up to date within its schedule and a run, due within three schedules, then out of date", () => {
    expect(freshness(null, "payroll", NOW)).toBe("never");
    expect(freshness(ago(40 * MINUTE), "payroll", NOW)).toBe("fresh");
    expect(freshness(ago(80 * MINUTE), "payroll", NOW)).toBe("due");
    expect(freshness(ago(3 * HOUR), "payroll", NOW)).toBe("stale");
    expect(freshness(ago(24 * HOUR), "masters", NOW)).toBe("fresh");
    expect(freshness(ago(2 * DAY), "previous", NOW)).toBe("due");
    expect(freshness(ago(4 * DAY), "previous", NOW)).toBe("stale");
  });
});
