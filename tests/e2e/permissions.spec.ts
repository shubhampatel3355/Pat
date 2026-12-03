import { expect, test, type Browser, type Page } from "@playwright/test";
import pg from "pg";
import { E2E } from "./accounts";
import { signIn, skipIntro } from "./helpers";

/**
 * Roles & permissions end to end: an owner's switch in Settings changes what employees can open, straight away,
 * and only owners can flip the switches.
 */

/**
 * Back to the registry defaults (rows in `permissions` are the only thing that overrides them). Also clears the
 * sign-in counters: this spec signs the same accounts in many times, and the specs after it sign in again.
 */
async function resetPermissions() {
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    await db.query("DELETE FROM permissions");
    await db.query("DELETE FROM rate_limits WHERE key LIKE 'login:%'");
  } finally {
    await db.end();
  }
}

async function signedIn(browser: Browser, baseURL: string, who: { email: string; password: string }): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await skipIntro(page, baseURL);
  await signIn(page, who.email, who.password);
  return page;
}

const roleSwitch = (owner: Page, label: string, role: "admins" | "employees") => owner.getByRole("switch", { name: `${label} for ${role}`, exact: true });

/** As an owner, set one switch in Settings → Roles & permissions. */
async function setFor(owner: Page, role: "admins" | "employees", label: string, on: boolean) {
  await owner.goto("/settings?tab=roles");
  const toggle = roleSwitch(owner, label, role);
  await expect(toggle).toBeEnabled();
  if ((await toggle.getAttribute("aria-checked")) !== String(on)) await toggle.click();
  await expect(owner.getByText(`${label} ${on ? "on" : "off"} for ${role === "admins" ? "Admins" : "Employees"}`)).toBeVisible();
  // The page refreshes from the server after the save: the switch must still show the new state.
  await owner.reload();
  await expect(roleSwitch(owner, label, role)).toHaveAttribute("aria-checked", String(on));
}

const setForEmployees = (owner: Page, label: string, on: boolean) => setFor(owner, "employees", label, on);

async function expectNotAvailable(page: Page, path: string) {
  await page.goto(path);
  await expect(page.getByRole("heading", { name: "Not available" }), path).toBeVisible();
}

test.describe("roles & permissions", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(resetPermissions);
  test.afterAll(resetPermissions);

  test("Client Documents: an owner's switch opens the folder to employees, and closes it again", async ({ browser, baseURL }) => {
    const owner = await signedIn(browser, baseURL!, E2E.partner);
    const employee = await signedIn(browser, baseURL!, E2E.employee);

    await expectNotAvailable(employee, "/vault/client");

    const folderCard = employee.getByRole("link", { name: /^Client Documents/ });
    await setForEmployees(owner, "Client Documents", true);
    await employee.goto("/vault");
    await expect(folderCard).toBeVisible();
    await employee.goto("/vault/client");
    await expect(employee.getByRole("heading", { name: "Client Documents", level: 1 })).toBeVisible();

    await setForEmployees(owner, "Client Documents", false);
    await expectNotAvailable(employee, "/vault/client");
    await employee.goto("/vault");
    await expect(folderCard).toHaveCount(0);
  });

  test("View finance: the menu, the page and the export follow the switch", async ({ browser, baseURL }) => {
    const owner = await signedIn(browser, baseURL!, E2E.partner);
    const employee = await signedIn(browser, baseURL!, E2E.employee);
    const menu = employee.getByRole("navigation", { name: "Main" });

    await setForEmployees(owner, "View finance", true);
    await employee.goto("/finance");
    await expect(employee.getByRole("heading", { name: "Finance", exact: true })).toBeVisible();
    await expect(menu.getByRole("link", { name: "Finance", exact: true })).toHaveCount(1);
    // Viewing doesn't include exporting: that's its own switch.
    expect((await employee.request.get("/api/finance/export?fy=2026&format=xlsx")).status()).toBe(404);

    await setForEmployees(owner, "View finance", false);
    await expectNotAvailable(employee, "/finance");
    await expect(menu.getByRole("link", { name: "Finance", exact: true })).toHaveCount(0);
  });

  test("an admin's dashboard shows revenue only with View finance", async ({ browser, baseURL }) => {
    const owner = await signedIn(browser, baseURL!, E2E.partner);
    const admin = await signedIn(browser, baseURL!, E2E.admin);
    const revenue = admin.getByRole("region", { name: "Total revenue" });

    await admin.goto("/dashboard");
    await expect(revenue).toBeVisible();
    await expect(admin.getByText("achieved year to date")).toBeVisible();

    await setFor(owner, "admins", "View finance", false);
    await admin.goto("/dashboard");
    await expect(admin.getByText("in WIP this quarter")).toBeVisible();
    await expect(revenue).toHaveCount(0);
    await expect(admin.getByText("achieved year to date")).toHaveCount(0);

    await setFor(owner, "admins", "View finance", true);
    await admin.goto("/dashboard");
    await expect(revenue).toBeVisible();
  });

  test("linked switches move together: Run payroll needs View all payroll", async ({ browser, baseURL }) => {
    const owner = await signedIn(browser, baseURL!, E2E.partner);
    const runPayroll = roleSwitch(owner, "Run payroll", "employees");
    const viewPayroll = roleSwitch(owner, "View all payroll", "employees");

    await setForEmployees(owner, "Run payroll", true);
    await expect(viewPayroll).toHaveAttribute("aria-checked", "true");

    await setForEmployees(owner, "View all payroll", false);
    await expect(runPayroll).toHaveAttribute("aria-checked", "false");
  });

  test("only owners can change permissions: admins see them, read-only", async ({ browser, baseURL }) => {
    const admin = await signedIn(browser, baseURL!, E2E.admin);
    await admin.goto("/settings?tab=roles");
    await expect(admin.getByText("Only owners can change what each role may do.")).toBeVisible();
    await expect(admin.getByRole("switch", { name: "Client Documents for employees", exact: true })).toBeDisabled();
  });
});
