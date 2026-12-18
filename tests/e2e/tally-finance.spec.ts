import { expect, test, type APIRequestContext } from "@playwright/test";
import { gzipSync } from "node:zlib";
import { TALLY_EMPTY_DAY_BOOK, TALLY_GROUPS, TALLY_LEDGERS, tallyDayBook } from "../fixtures/tally-books";
import { E2E } from "./accounts";
import { E2E_TALLY_TOKEN, signIn, skipIntro } from "./helpers";

test.beforeEach(async ({ page, baseURL }) => skipIntro(page, baseURL!));

const auth = { authorization: `Bearer ${E2E_TALLY_TOKEN}` };
/** Version 2 of the sync program says which it is, and the PC's name. */
const v2 = { ...auth, "x-tally-agent": "2.0", "x-tally-host": "TALLY-E2E" };

/** Today in India, "YYYY-MM-DD": the fixture's vouchers are all dated today, so they're in this year's figures. */
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const thisMonth = () => today().slice(0, 7);
const lastMonth = () => {
  const [y, m] = thisMonth().split("-").map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
};

interface Planned {
  id: string;
  body: string;
  batch: string;
  label: string;
  timeoutSec: number;
}
interface Result {
  id: string;
  ok: boolean;
  xml?: string;
  error?: string;
}
interface Summary {
  ok: boolean;
  message: string;
  warnings?: string[];
  reports: { key: string; ok: boolean; message: string }[];
}

/** Tally's pay head list: which expense ledgers are salaries. */
const PAY_HEADS = `<ENVELOPE><BODY><DATA><COLLECTION><LEDGER NAME="Basic Pay"><PAYHEADTYPE>Earnings for Employees</PAYHEADTYPE></LEDGER></COLLECTION></DATA></BODY></ENVELOPE>`;

/** "TallyPrime's" reply: the groups, ledgers and pay heads, today's vouchers for this month and an empty Day Book for the others. */
const answer = (r: { id: string }): Result => ({
  id: r.id,
  ok: true,
  xml:
    r.id === "groups" ? TALLY_GROUPS
    : r.id === "ledgers" ? TALLY_LEDGERS
    : r.id === "payheads" ? PAY_HEADS
    : r.id === `daybook|${thisMonth()}` ? tallyDayBook(today().replace(/-/g, ""))
    : TALLY_EMPTY_DAY_BOOK,
});

/** What the sync program asks first on each run: the reports that are due. */
async function plan(request: APIRequestContext, headers: Record<string, string> = v2) {
  const res = await request.get("/api/integrations/tally", { headers });
  expect(res.status()).toBe(200);
  const body = (await res.json()) as { requests: Planned[]; budgetSec: number; pauseMs: number };
  expect(body.requests.every((r) => /<TALLYREQUEST>Export/.test(r.body))).toBe(true);
  return { ...body, batches: [...new Set(body.requests.map((r) => r.batch))] };
}

const batchOf = (requests: Planned[], batch: string) => requests.filter((r) => r.batch === batch);

/** Uploads one report's replies, gzipped, as version 2 does as soon as TallyPrime has answered. */
async function upload(request: APIRequestContext, results: Result[]): Promise<Summary> {
  const data = gzipSync(JSON.stringify({ agent: { version: "2.0", host: "TALLY-E2E" }, results }));
  const res = await request.post("/api/integrations/tally", { headers: { ...v2, "content-type": "application/gzip" }, data });
  // Version 2 reads how each report went from the reply: a report that failed isn't an HTTP error.
  expect(res.status()).toBe(200);
  return (await res.json()) as Summary;
}

/** Runs of the sync program until nothing is due. Returns the last reply. */
async function syncBooks(request: APIRequestContext): Promise<Summary | null> {
  let last: Summary | null = null;
  for (let run = 0; run < 5; run++) {
    const { requests, batches } = await plan(request);
    if (!batches.length) return last;
    for (const b of batches) {
      last = await upload(request, batchOf(requests, b).map(answer));
      expect(last.ok, last.message).toBe(true);
    }
  }
  throw new Error("Books were still due after five runs");
}

test("Finance shows TallyPrime's books once the Tally PC has copied them, a report at a time", async ({ page, request }) => {
  // Until then, Finance is the app's own ledger, where entries can be added.
  await signIn(page, E2E.partner.email, E2E.partner.password);
  await page.goto("/finance");
  await expect(page.getByRole("button", { name: "Add entry" })).toBeVisible();
  await expect(page.getByRole("region", { name: "TallyPrime books" })).toHaveCount(0);

  // The first run: the ledgers, this month and last, then the history newest first, a dozen months at most. Payroll isn't
  // read from Tally: payslips are calculated in the app.
  const first = await plan(request);
  expect(first.batches.slice(0, 3)).toEqual(["masters", `daybook|${thisMonth()}`, `daybook|${lastMonth()}`]);
  expect(first.requests.some((r) => r.id.startsWith("vouchers|"))).toBe(false);
  const history = first.batches.slice(3);
  expect(history.length).toBeGreaterThan(0);
  expect(history.length).toBeLessThanOrEqual(12);
  expect([...history].sort().reverse()).toEqual(history);
  expect(first.budgetSec).toBeGreaterThan(0);
  expect(first.requests.every((r) => r.label && r.timeoutSec > 0)).toBe(true);
  // An older sync program, which uploads only at the end of its run, is asked for less of the history at a time.
  expect((await plan(request, auth)).batches.filter((b) => b.startsWith("daybook|"))).toHaveLength(4);

  // The ledgers and this month arrive, then the run stops (time up, the PC shut down): what arrived is kept…
  const masters = await upload(request, batchOf(first.requests, "masters").map(answer));
  expect(masters.ok, masters.message).toBe(true);
  expect(masters.message).toMatch(/^Books: \d+ ledgers$/);
  const month = await upload(request, batchOf(first.requests, `daybook|${thisMonth()}`).map(answer));
  expect(month.ok, month.message).toBe(true);
  expect(month.message).toMatch(/^Books: 8 vouchers, /);
  // …and the next run carries on from there.
  const next = await plan(request);
  expect(next.batches).not.toContain("masters");
  expect(next.batches).not.toContain(`daybook|${thisMonth()}`);
  expect(next.batches).toContain(`daybook|${lastMonth()}`);

  const last = await syncBooks(request);
  expect(last?.warnings ?? []).toEqual([]);

  await page.reload();
  await expect(page.getByRole("region", { name: "TallyPrime books" }).getByText(/^From TallyPrime · synced /)).toBeVisible();
  await expect(page.getByText(/· from TallyPrime$/)).toBeVisible();
  const card = (title: string) => page.getByRole("region", { name: title, exact: true });
  await expect(card("Revenue")).toContainText("₹ 3.2 L");
  await expect(card("Expenses")).toContainText("₹ 1.3 L");
  await expect(card("Profit")).toContainText("₹ 1.9 L");
  await expect(card("Profit")).toContainText("60%");
  await expect(card("Collections")).toContainText("₹ 2 L");
  await expect(card("Payroll")).toContainText("₹ 60 K");
  await expect(card("Receivables")).toContainText("₹ 1.8 L");
  await expect(card("Receivables")).toContainText("2 parties");
  await expect(card("Receivables")).toContainText("53%");

  // Entries are made in Tally: none can be added or voided here. A transfer between bank and cash isn't listed.
  await expect(page.getByRole("button", { name: "Add entry" })).toHaveCount(0);
  const entries = page.getByRole("table", { name: "Recent ledger entries" });
  await expect(entries.getByText("Part payment for PM/0012")).toBeVisible();
  await expect(entries.getByText("Brokerage for the Prestige lease")).toBeVisible();
  await expect(entries.getByText("Cash withdrawal")).toHaveCount(0);
  await expect(entries.getByText("Entered twice")).toHaveCount(0);
  await expect(entries.getByRole("button", { name: /^Void/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Quick create" }).click();
  await expect(page.getByRole("menuitem", { name: "Expense" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  // The export is Tally's books too.
  const xlsx = await page.request.get(`/api/finance/export?fy=${Number(thisMonth().slice(5)) >= 4 ? thisMonth().slice(0, 4) : Number(thisMonth().slice(0, 4)) - 1}&format=xlsx`);
  expect(xlsx.status()).toBe(200);

  // Reading a month again with nothing new in it rewrites nothing.
  const again = await upload(request, [answer({ id: `daybook|${thisMonth()}` })]);
  expect(again.message).toMatch(/\(no changes\)$/);
});

test("Settings shows how the TallyPrime sync is going, and asks the Tally PC for reports again", async ({ page, request }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password);
  await page.goto("/settings?tab=integrations");
  const panel = page.getByRole("region", { name: "TallyPrime sync" });
  await expect(panel.getByText("Connected", { exact: true })).toBeVisible();
  await expect(panel.getByText(/^TALLY-E2E · sync program 2\.0 · last run /)).toBeVisible();
  await expect(panel.getByText(/^Complete · /)).toBeVisible();
  const bar = panel.getByRole("progressbar", { name: "History backfill" });
  await expect(bar).toHaveAttribute("aria-valuenow", (await bar.getAttribute("aria-valuemax"))!);
  const row = (label: string) => panel.getByRole("list", { name: "Data freshness" }).getByRole("listitem").filter({ hasText: label });
  await expect(row("Groups, ledgers and pay heads")).toContainText("Up to date");
  await expect(row("This month's vouchers")).toContainText("Up to date");
  await expect(row("Earlier months")).toContainText("Up to date");
  await expect(panel.getByRole("list", { name: "Failed reports" })).toHaveCount(0);

  // TallyPrime closed on the Tally PC: the panel says so, and nothing counts as failed.
  const closed = await upload(request, [{ id: "groups", ok: false, error: "Unable to connect to TallyPrime at http://localhost:9000: is it open?" }]);
  expect(closed.ok).toBe(false);
  expect(closed.message).toMatch(/^TallyPrime wasn't answering on the Tally PC/);
  expect(closed.reports).toEqual([expect.objectContaining({ key: "masters", ok: false, offline: true })]);
  await page.reload();
  await expect(panel.getByText("TallyPrime not answering", { exact: true })).toBeVisible();
  await expect(panel.getByRole("list", { name: "Failed reports" })).toHaveCount(0);

  // Sync now: the ledgers, this month and last are asked for at the next run, whatever their schedule.
  await panel.getByRole("button", { name: "Sync now" }).click();
  await expect(page.getByText("The Tally PC will sync at its next run (every 30 minutes)")).toBeVisible();
  await expect(panel.getByText(/^Sync asked for /)).toBeVisible();
  const asked = await plan(request);
  expect(asked.batches).toEqual(expect.arrayContaining(["masters", `daybook|${thisMonth()}`, `daybook|${lastMonth()}`]));
  expect(asked.batches).not.toContain("payroll");

  // TallyPrime refuses last month: it shows as failed, and isn't asked for again until its pause is over…
  expect((await upload(request, batchOf(asked.requests, "masters").map(answer))).ok).toBe(true);
  expect((await upload(request, batchOf(asked.requests, `daybook|${thisMonth()}`).map(answer))).ok).toBe(true);
  const refused = await upload(request, [{ id: `daybook|${lastMonth()}`, ok: false, error: "Could not find Company" }]);
  expect(refused.ok).toBe(false);
  expect(refused.reports).toEqual([expect.objectContaining({ key: `daybook|${lastMonth()}`, ok: false })]);
  expect((await plan(request)).batches).not.toContain(`daybook|${lastMonth()}`);

  await page.reload();
  const failed = panel.getByRole("list", { name: "Failed reports" });
  await expect(failed.getByRole("listitem")).toHaveCount(1);
  await expect(failed).toContainText("Could not find Company");
  await expect(row("Last month's vouchers")).toContainText("Failing");
  await expect(panel.getByText(/^Last error .*: Day Book, /)).toBeVisible();

  // …unless Retry is pressed.
  await panel.getByRole("button", { name: "Retry failed (1)" }).click();
  await expect(page.getByText("1 report will be retried at the Tally PC's next run")).toBeVisible();
  const retried = await plan(request);
  expect(retried.batches).toContain(`daybook|${lastMonth()}`);
  expect((await upload(request, batchOf(retried.requests, `daybook|${lastMonth()}`).map(answer))).ok).toBe(true);
  await page.reload();
  await expect(panel.getByRole("list", { name: "Failed reports" })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: /^Retry failed/ })).toHaveCount(0);
  await expect(row("Last month's vouchers")).toContainText("Up to date");
  await expect(panel.getByText("Connected", { exact: true })).toBeVisible();
});
