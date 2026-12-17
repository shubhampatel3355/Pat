import { readFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "@playwright/test";
import ExcelJS from "exceljs";
import { parseCsv } from "../../src/lib/csv";
import { E2E } from "./accounts";
import { signIn, skipIntro } from "./helpers";

test.beforeEach(async ({ page, baseURL }) => skipIntro(page, baseURL!));

const IMPORT_HEADERS = [
  "Tenant Name",
  "Pricing Basis",
  "Area (sq ft)",
  "Seats",
  "Rate (₹)",
  "Building",
  "Location",
  "Landlord / Operator",
  "Landlord / Operator Name",
  "Primary Brokers",
  "Secondary Brokers",
  "Est. Closure Date",
  "Remark",
];
const EXPORT_HEADERS = ["Sl. No.", ...IMPORT_HEADERS.slice(0, 5), "Monthly Rent (₹)", "Estimated Fees (₹)", ...IMPORT_HEADERS.slice(5)];

type ImportRow = Partial<Record<(typeof IMPORT_HEADERS)[number], string>>;
const csvOf = (rows: ImportRow[]) =>
  [IMPORT_HEADERS, ...rows.map((r) => IMPORT_HEADERS.map((h) => r[h] ?? ""))].map((cells) => cells.map((c) => `"${c.replace(/"/g, '""')}"`).join(",")).join("\r\n");

const grid = (page: Page) => page.getByRole("list", { name: "Work in progress" });
const table = (page: Page) => page.getByRole("table", { name: "Work in progress" });

async function download(page: Page, click: () => Promise<unknown>) {
  const [file] = await Promise.all([page.waitForEvent("download"), click()]);
  return { name: file.suggestedFilename(), bytes: await readFile((await file.path())!) };
}

async function workbook(bytes: Buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(new Uint8Array(bytes).buffer);
  return wb;
}

const rowValues = (ws: ExcelJS.Worksheet, n: number) => (ws.getRow(n).values as unknown[]).slice(1);

async function openImport(page: Page) {
  await page.getByRole("button", { name: "Import", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "Import WIP" });
  await expect(drawer).toBeVisible();
  return drawer;
}

async function chooseCsv(page: Page, csv: string) {
  await page.getByLabel("WIP file to import").setInputFiles({ name: "wip-import.csv", mimeType: "text/csv", buffer: Buffer.from(csv, "utf8") });
}

const stat = (drawer: Locator, label: string) => drawer.getByRole("group", { name: "Check result" }).getByText(label).locator("xpath=..");

test("WIP opens as cards, remembers the list layout, and searches and filters in both", async ({ page }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password);
  await page.goto("/wip");

  // Grid is the default.
  await expect(page.getByRole("tab", { name: "Grid" })).toHaveAttribute("aria-selected", "true");
  const cards = grid(page).getByRole("listitem");
  await expect(cards.first()).toBeVisible();
  const total = await cards.count();
  const tenant = (await cards.first().getByRole("button").first().textContent())!.trim();

  // Search narrows the cards; clearing it brings them back.
  await page.getByLabel("Search WIP").fill(tenant);
  await expect(cards.first().getByRole("button", { name: tenant, exact: true })).toBeVisible();
  await expect.poll(() => cards.count()).toBeLessThanOrEqual(total);
  await page.getByLabel("Search WIP").fill("zz-no-such-tenant-zz");
  await expect(page.getByText("No WIP rows match.")).toBeVisible();
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(cards).toHaveCount(total);

  // The list layout sticks across a reload.
  await page.getByRole("tab", { name: "List" }).click();
  await expect(table(page)).toBeVisible();
  await page.reload();
  await expect(page.getByRole("tab", { name: "List" })).toHaveAttribute("aria-selected", "true");
  await expect(table(page).getByRole("row")).toHaveCount(total + 1);

  // The remark filter keeps only rows with that remark (the table shows each row's remark).
  const remarkOf = (await table(page).getByRole("row").nth(1).locator("select").inputValue().catch(() => null)) ?? "VISITS";
  await page.getByLabel("Filter by remark").selectOption(remarkOf);
  const filtered = table(page).getByRole("row");
  await expect(filtered.nth(1)).toBeVisible();
  for (const select of await table(page).locator('select[aria-label^="Remark for"]').all()) await expect(select).toHaveValue(remarkOf);
  // Search works in the list too.
  await page.getByLabel("Filter by remark").selectOption("ALL");
  await page.getByLabel("Search WIP").fill(tenant);
  await expect(table(page).getByRole("button", { name: tenant, exact: true }).first()).toBeVisible();
});

test("exports every row, or the filtered rows, as Excel and CSV", async ({ page }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password);
  await page.goto("/wip");
  const cards = grid(page).getByRole("listitem");
  await expect(cards.first()).toBeVisible();
  const total = await cards.count();

  await page.getByRole("button", { name: "Export" }).click();
  const all = await download(page, () => page.getByRole("menuitem", { name: "All rows as Excel (.xlsx)" }).click());
  expect(all.name).toMatch(/^Pat-Michaels-WIP-\d{4}-\d{2}-\d{2}\.xlsx$/);
  const sheet = (await workbook(all.bytes)).getWorksheet("WIP")!;
  expect(rowValues(sheet, 1)).toEqual(EXPORT_HEADERS);
  expect(sheet.actualRowCount).toBe(total + 1);

  // Filtered: the file holds the rows on screen.
  const tenant = (await cards.first().getByRole("button").first().textContent())!.trim();
  await page.getByLabel("Search WIP").fill(tenant);
  await expect(cards.first()).toBeVisible();
  const shown = await cards.count();
  await page.getByRole("button", { name: "Export" }).click();
  await expect(page.getByRole("group", { name: `Filtered rows · ${shown}` })).toBeVisible();
  const some = await download(page, () => page.getByRole("menuitem", { name: "Filtered rows as CSV (.csv)" }).click());
  expect(some.name).toMatch(/-filtered\.csv$/);
  const [head, ...rows] = parseCsv(some.bytes.toString("utf8"));
  expect(head).toEqual(EXPORT_HEADERS);
  expect(rows).toHaveLength(shown);
  expect(rows.some((r) => r[1] === tenant)).toBe(true);
});

test("the template downloads, a file is checked row by row, and only the valid rows are imported", async ({ page }) => {
  const run = Date.now().toString().slice(-6);
  const a = `E2E Import ${run} Alpha`;
  const b = `E2E Import ${run} Beta`;
  await signIn(page, E2E.admin.email, E2E.admin.password);
  await page.goto("/wip");
  const drawer = await openImport(page);

  // The Excel template: the import headings, two sample rows, and a sheet that explains each column.
  const template = await download(page, () => drawer.getByRole("button", { name: "Excel template" }).click());
  expect(template.name).toBe("WIP-import-template.xlsx");
  const wb = await workbook(template.bytes);
  const ws = wb.getWorksheet("WIP")!;
  expect(rowValues(ws, 1)).toEqual(IMPORT_HEADERS);
  expect(String(rowValues(ws, 2)[0])).toMatch(/^SAMPLE ROW/);
  expect(wb.getWorksheet("How to fill")).toBeTruthy();
  const csvTemplate = await download(page, () => drawer.getByRole("button", { name: "CSV template" }).click());
  expect(parseCsv(csvTemplate.bytes.toString("utf8"))[0]).toEqual(IMPORT_HEADERS);

  const file = csvOf([
    { "Tenant Name": a, "Pricing Basis": "Per sq ft", "Area (sq ft)": "4,500", "Rate (₹)": "85.5", Building: "E2E Towers", Location: "Whitefield", "Primary Brokers": "Neha Sharma", "Est. Closure Date": "31-03-2027", Remark: "Meetings" },
    { "Tenant Name": b, "Pricing Basis": "Per seat", Seats: "40", "Rate (₹)": "₹ 9,000", Location: "Bellandur", "Landlord / Operator": "Operator", "Landlord / Operator Name": "WeWork", "Secondary Brokers": "Outside Broker E2E", "Est. Closure Date": "2027-04-30" },
    { "Tenant Name": `E2E Import ${run} Broken`, "Pricing Basis": "Per sq ft", "Area (sq ft)": "1000", "Rate (₹)": "90", "Est. Closure Date": "someday" },
    { "Tenant Name": a.toUpperCase(), "Pricing Basis": "Lumpsum", "Rate (₹)": "500000", Building: "E2E Towers", Location: "Whitefield", "Est. Closure Date": "31-03-2027" },
    { "Tenant Name": "SAMPLE ROW – Zeta Fintech (delete this row)", "Pricing Basis": "Lumpsum", "Rate (₹)": "1", Location: "X", "Est. Closure Date": "31-03-2027" },
  ]);
  await chooseCsv(page, file);
  await expect(stat(drawer, "Rows in file")).toContainText("5");
  await expect(stat(drawer, "Ready to import")).toContainText("2");
  await expect(stat(drawer, "With problems")).toContainText("3");
  const problems = drawer.getByRole("list", { name: "Rows with problems" });
  await expect(problems).toContainText("Location is missing");
  await expect(problems).toContainText("Est. Closure Date isn't a date we can read (it says “someday”)");
  await expect(problems).toContainText("Same tenant, building and location as row 2");
  await expect(problems).toContainText("This is a sample row from the template");
  await expect(drawer.getByRole("list", { name: "Rows ready to import" })).toContainText("Outside Broker E2E isn't on the team, so is added as an outside broker");

  await page.getByRole("button", { name: "Import 2 rows" }).click();
  await expect(page.getByText("2 rows imported · 3 skipped")).toBeVisible();
  await expect(drawer).toBeHidden();
  await expect(page.getByRole("button", { name: a, exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: b, exact: true })).toBeVisible();
  await expect(page.getByLabel(`Remark for ${a}`)).toHaveValue("MEETINGS");
  await expect(page.getByLabel(`Remark for ${b}`)).toHaveValue("VISITS");

  // Remarks change from the cards too.
  await page.getByLabel(`Remark for ${b}`).selectOption("NEGOTIATIONS");
  await expect(page.getByText(`${b} → Negotiations`)).toBeVisible();
  await page.reload();
  await expect(page.getByLabel(`Remark for ${b}`)).toHaveValue("NEGOTIATIONS");

  // The same file again adds nothing: both rows are already in WIP.
  const again = await openImport(page);
  await chooseCsv(page, file);
  await expect(stat(again, "Ready to import")).toContainText("0");
  await expect(again.getByRole("list", { name: "Rows with problems" })).toContainText("Already in WIP (Sl. No.");
  await expect(again.getByRole("button", { name: "Import", exact: true })).toBeDisabled();
});

test("employees import only rows they're a broker on, and export only their own rows", async ({ page }) => {
  const run = Date.now().toString().slice(-6);
  const mine = `E2E Employee Import ${run}`;
  const theirs = `E2E Colleague Import ${run}`;
  await signIn(page, E2E.employee.email, E2E.employee.password);
  await page.goto("/wip");
  const drawer = await openImport(page);
  await expect(drawer).toContainText("You can import only rows you're a broker on");
  await chooseCsv(
    page,
    csvOf([
      { "Tenant Name": theirs, "Pricing Basis": "Lumpsum", "Rate (₹)": "250000", Location: "Indiranagar", "Primary Brokers": "Anita Mathew", "Est. Closure Date": "31-05-2027" },
      { "Tenant Name": mine, "Pricing Basis": "Lumpsum", "Rate (₹)": "250000", Location: "Indiranagar", "Est. Closure Date": "31-05-2027" },
    ]),
  );
  await expect(drawer.getByRole("list", { name: "Rows with problems" })).toContainText("Add yourself as a primary or secondary broker");
  await page.getByRole("button", { name: "Import 1 row" }).click();
  await expect(page.getByText("1 row imported · 1 skipped")).toBeVisible();
  await expect(page.getByRole("button", { name: mine, exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: theirs, exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: "Export" }).click();
  const file = await download(page, () => page.getByRole("menuitem", { name: "All rows as CSV (.csv)" }).click());
  const [head, ...rows] = parseCsv(file.bytes.toString("utf8"));
  const primary = head!.indexOf("Primary Brokers");
  const secondary = head!.indexOf("Secondary Brokers");
  expect(rows.length).toBe(await grid(page).getByRole("listitem").count());
  for (const r of rows) expect(`${r[primary]}; ${r[secondary]}`).toContain("Neha Sharma");
});

test("the menu rail expands beside the page, never over it, and stays as it was left", async ({ page }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password);
  await page.goto("/wip");
  const rail = page.getByRole("navigation", { name: "Main" });
  const main = page.locator("#pm-content");
  const expand = rail.getByRole("button", { name: "Expand menu" });
  await expect(expand).toHaveAttribute("aria-expanded", "false");

  // Collapsed: hovering an icon names it, and nothing grows over the page.
  await rail.getByRole("link", { name: "WIP" }).hover();
  await expect(page.locator("span[aria-hidden='true']", { hasText: /^WIP$/ })).toBeVisible();
  const narrow = (await rail.boundingBox())!;
  expect(narrow.width).toBeLessThanOrEqual(60);

  await expand.click();
  const collapse = rail.getByRole("button", { name: "Collapse menu" });
  await expect(collapse).toHaveAttribute("aria-expanded", "true");
  await expect.poll(async () => (await rail.boundingBox())!.width).toBeGreaterThan(200);
  await expect.poll(async () => (await main.boundingBox())!.x).toBeGreaterThan(240);
  const wide = (await rail.boundingBox())!;
  expect(wide.x + wide.width).toBeLessThanOrEqual((await main.boundingBox())!.x);
  await expect(page.getByRole("heading", { name: "WIP", exact: true })).toBeVisible();

  // Remembered across pages and reloads.
  await page.reload();
  await expect(rail.getByRole("button", { name: "Collapse menu" })).toBeVisible();
  await rail.getByRole("button", { name: "Collapse menu" }).click();
  await expect(rail.getByRole("button", { name: "Expand menu" })).toBeVisible();
  await expect.poll(async () => (await main.boundingBox())!.x).toBeLessThan(100);
});
