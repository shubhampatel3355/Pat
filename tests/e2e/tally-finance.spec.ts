import { expect, test } from "@playwright/test";
import { TALLY_EMPTY_DAY_BOOK, TALLY_GROUPS, TALLY_LEDGERS, tallyDayBook } from "../fixtures/tally-books";
import { E2E } from "./accounts";
import { E2E_TALLY_TOKEN, signIn, skipIntro } from "./helpers";
import { gzipSync } from "node:zlib";

test.beforeEach(async ({ page, baseURL }) => skipIntro(page, baseURL!));

const auth = { authorization: `Bearer ${E2E_TALLY_TOKEN}` };

/** Today in India, "YYYY-MM-DD": the fixture's vouchers are all dated today, so they're in this year's figures. */
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

test("Finance shows TallyPrime's books once the Tally PC has sent them", async ({ page, request }) => {
  // Until then, Finance is the app's own ledger, where entries can be added.
  await signIn(page, E2E.partner.email, E2E.partner.password);
  await page.goto("/finance");
  await expect(page.getByRole("button", { name: "Add entry" })).toBeVisible();
  await expect(page.getByRole("region", { name: "TallyPrime books" })).toHaveCount(0);

  // What the sync program on the Tally PC does: ask what to fetch, ask Tally, post the replies back gzipped.
  const plan = await request.get("/api/integrations/tally", { headers: auth });
  expect(plan.status()).toBe(200);
  const { requests } = (await plan.json()) as { requests: { id: string; body: string }[] };
  const thisMonth = today().slice(0, 7);
  expect(requests.map((r) => r.id)).toEqual(expect.arrayContaining(["groups", "ledgers", `daybook|${thisMonth}`]));
  const books = requests.filter((r) => r.id === "groups" || r.id === "ledgers" || r.id.startsWith("daybook|"));
  const xmlFor = (id: string) => (id === "groups" ? TALLY_GROUPS : id === "ledgers" ? TALLY_LEDGERS : id === `daybook|${thisMonth}` ? tallyDayBook(today().replace(/-/g, "")) : TALLY_EMPTY_DAY_BOOK);
  const body = JSON.stringify({ agent: { version: "e2e" }, results: books.map((r) => ({ id: r.id, ok: true, xml: xmlFor(r.id) })) });
  const res = await request.post("/api/integrations/tally", { headers: { ...auth, "content-type": "application/gzip" }, data: gzipSync(body) });
  const summary = (await res.json()) as { ok: boolean; message: string; warnings?: string[] };
  expect(summary).toMatchObject({ ok: true });
  expect(summary.message).toMatch(/^Books: 8 vouchers, /);
  expect(summary.warnings ?? []).toEqual([]);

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
  const xlsx = await page.request.get(`/api/finance/export?fy=${Number(thisMonth.slice(5)) >= 4 ? thisMonth.slice(0, 4) : Number(thisMonth.slice(0, 4)) - 1}&format=xlsx`);
  expect(xlsx.status()).toBe(200);

  // A second sync with nothing new rewrites nothing.
  const again = await request.post("/api/integrations/tally", { headers: { ...auth, "content-type": "application/gzip" }, data: gzipSync(body) });
  expect(((await again.json()) as { message: string }).message).toMatch(/\(no changes\)$/);
});
