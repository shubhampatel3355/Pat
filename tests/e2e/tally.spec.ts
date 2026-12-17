import { expect, test, type APIRequestContext } from "@playwright/test";
import { E2E } from "./accounts";
import { E2E_TALLY_TOKEN, signIn, skipIntro } from "./helpers";

test.beforeEach(async ({ page, baseURL }) => skipIntro(page, baseURL!));

const auth = { authorization: `Bearer ${E2E_TALLY_TOKEN}` };

/** This month in India, "YYYY-MM": the demo seed leaves it open for review. */
const thisMonth = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }).slice(0, 7);

const payHeads = `<ENVELOPE><BODY><DATA><COLLECTION>
<LEDGER NAME="Basic Pay"><PAYHEADTYPE>Earnings for Employees</PAYHEADTYPE><PAYSLIPNAME>Basic</PAYSLIPNAME></LEDGER>
<LEDGER NAME="Conveyance"><PAYHEADTYPE>Earnings for Employees</PAYHEADTYPE></LEDGER>
<LEDGER NAME="Employee PF"><PAYHEADTYPE>Employees' Statutory Deductions</PAYHEADTYPE><PAYSLIPNAME>Provident Fund</PAYSLIPNAME></LEDGER>
<LEDGER NAME="Employer PF"><PAYHEADTYPE>Employer's Statutory Contributions</PAYHEADTYPE></LEDGER>
</COLLECTION></DATA></BODY></ENVELOPE>`;

const entry = (name: string, basic: number) => `<EMPLOYEEENTRIES.LIST><EMPLOYEENAME>${name}</EMPLOYEENAME>
<PAYHEADALLOCATIONS.LIST><PAYHEADNAME>Basic Pay</PAYHEADNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-${basic}.00</AMOUNT></PAYHEADALLOCATIONS.LIST>
<PAYHEADALLOCATIONS.LIST><PAYHEADNAME>Conveyance</PAYHEADNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-1600.00</AMOUNT></PAYHEADALLOCATIONS.LIST>
<PAYHEADALLOCATIONS.LIST><PAYHEADNAME>Employee PF</PAYHEADNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>1800.00</AMOUNT></PAYHEADALLOCATIONS.LIST>
<PAYHEADALLOCATIONS.LIST><PAYHEADNAME>Employer PF</PAYHEADNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-1800.00</AMOUNT></PAYHEADALLOCATIONS.LIST>
</EMPLOYEEENTRIES.LIST>`;

const vouchers = (month: string, body: string) => `<ENVELOPE><BODY><IMPORTDATA><REQUESTDATA><TALLYMESSAGE>
<VOUCHER VCHTYPE="Payroll"><DATE>${month.replace("-", "")}28</DATE><VOUCHERTYPENAME>Payroll</VOUCHERTYPENAME><VOUCHERNUMBER>42</VOUCHERNUMBER>
<CATEGORYENTRY.LIST><CATEGORY>Primary Cost Category</CATEGORY>${body}</CATEGORYENTRY.LIST></VOUCHER>
</TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;

/** Does what the sync program on the Tally PC does: ask what to fetch, then post "Tally's" replies. */
async function syncFromTally(request: APIRequestContext, body: string) {
  const plan = await request.get("/api/integrations/tally", { headers: auth });
  expect(plan.status()).toBe(200);
  const { requests } = (await plan.json()) as { requests: { id: string; body: string }[] };
  expect(requests.every((r) => /<TALLYREQUEST>Export/.test(r.body))).toBe(true);
  // The payroll only: the books (groups, ledgers, Day Book) have their own spec.
  const payroll = requests.filter((r) => r.id === "payheads" || r.id.startsWith("vouchers|"));
  expect(payroll.length).toBeGreaterThan(1);
  const results = payroll.map((r) => ({ id: r.id, ok: true, xml: r.id === "payheads" ? payHeads : vouchers(thisMonth(), body) }));
  const res = await request.post("/api/integrations/tally", { headers: auth, data: { agent: { version: "e2e" }, results } });
  return { status: res.status(), body: (await res.json()) as { ok: boolean; message: string; unlinked?: string[] } };
}

test("payslips come from TallyPrime's payroll, and Tally's employees are linked to people here", async ({ page, request }) => {
  // Only the Tally PC, with the token, can use the sync endpoint.
  expect((await request.get("/api/integrations/tally", { headers: { authorization: "Bearer not-the-token-0123456789abcdef0123" } })).status()).toBe(401);

  // The payroll is read every 30 minutes; Sync now in Settings has it read at the Tally PC's next run, whenever it was last.
  await signIn(page, E2E.admin.email, E2E.admin.password);
  await page.goto("/settings?tab=integrations");
  await page.getByRole("region", { name: "TallyPrime sync" }).getByRole("button", { name: "Sync now" }).click();
  await expect(page.getByText("The Tally PC will sync at its next run (every 30 minutes)")).toBeVisible();

  // An older sync program (no version header) sends the whole run in one upload; it still works.
  const stranger = `Tally Only ${Date.now().toString().slice(-6)}`;
  const sync = await syncFromTally(request, entry("Neha Sharma", 30000) + entry(stranger, 25000));
  expect(sync.status).toBe(200);
  expect(sync.body.ok).toBe(true);
  expect(sync.body.unlinked).toEqual([stranger]);

  await page.goto("/payroll");
  const panel = page.getByRole("region", { name: "TallyPrime payroll" });
  await expect(panel.getByText(/^Synced /)).toBeVisible();
  await expect(panel.getByText(stranger)).toBeVisible();

  // Neha matched by name: her payslip in the open run is Tally's, pay head by pay head (employer PF left out)
  await page.getByRole("button", { name: "Payslips", exact: true }).click();
  const drawer = page.getByRole("dialog");
  const neha = drawer.getByRole("button", { name: /Neha Sharma/ });
  await expect(neha).toContainText("From TallyPrime");
  await expect(neha).toContainText("29,800");
  await neha.click();
  await expect(drawer.getByText("Conveyance")).toBeVisible();
  await expect(drawer.getByText("Provident Fund")).toBeVisible();
  await expect(drawer.getByLabel("Commission")).toHaveCount(0);
  await expect(drawer.getByRole("button", { name: "Refresh from TallyPrime" })).toBeVisible();
  await page.keyboard.press("Escape");

  // Link the stranger to Karthik: his payslip joins the run with Tally's figures; unlinking takes it out again
  const row = panel.locator("div", { hasText: stranger }).filter({ has: page.getByRole("combobox") }).last();
  await row.getByRole("combobox").selectOption({ label: "Karthik Iyer" });
  await row.getByRole("button", { name: "Link" }).click();
  await expect(page.getByText(`“${stranger}” is Karthik Iyer`)).toBeVisible();
  await page.getByRole("button", { name: "Payslips", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("button", { name: /Karthik Iyer/ })).toContainText("24,800");
  await page.keyboard.press("Escape");

  const linkedRow = panel.locator("div", { hasText: stranger }).filter({ has: page.getByRole("combobox") }).last();
  await panel.getByText(/linked employees?$/).click();
  await linkedRow.getByRole("combobox").selectOption({ label: "Not linked" });
  await linkedRow.getByRole("button", { name: "Unlink" }).click();
  await expect(page.getByText(`“${stranger}” unlinked`)).toBeVisible();
});
