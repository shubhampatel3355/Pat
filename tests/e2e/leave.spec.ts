import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import pg from "pg";
import { E2E } from "./accounts";
import { mailTo, signIn, skipIntro, testDatabaseUrl } from "./helpers";

// Emails from earlier runs stay in the dev mail folder: each test only reads the ones sent since it started.
let started = new Date();
test.beforeEach(async ({ page, baseURL }) => {
  started = new Date(Date.now() - 1_000);
  await skipIntro(page, baseURL!);
});
// The employee's test picks up the leave types, holiday and requests the approvers' test leaves behind.
test.describe.configure({ mode: "serial" });

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const isSunday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay() === 0;
const fmt = (iso: string) => `${Number(iso.slice(8))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

// Requests must fall in this year: the first Monday on or after 2 January, with a holiday on the Tuesday.
const year = today().slice(0, 4);
let monday = `${year}-01-02`;
while (new Date(`${monday}T00:00:00Z`).getUTCDay() !== 1) monday = addDays(monday, 1);
const tuesday = addDays(monday, 1);
const wednesday = addDays(monday, 2);
const thursday = addDays(monday, 3);
const friday = addDays(monday, 4);

// Menstrual Leave can only be taken in the current month: an approver records one day, an employee another.
const month = today().slice(0, 7);
const inJanuary = month === `${year}-01`;
let approverMensDay = inJanuary ? friday : `${month}-01`;
while (isSunday(approverMensDay)) approverMensDay = addDays(approverMensDay, 1);
let ownMensDay = addDays(approverMensDay, 1);
while (isSunday(ownMensDay)) ownMensDay = addDays(ownMensDay, 1);
const monthName = `${MONTH_NAMES[Number(month.slice(5)) - 1]} ${year}`;
// Paid Leave: 1 day is credited for every month so far this year (the demo team all joined before this year).
const credited = Number(month.slice(5));
const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** A day's name in the calendar: "Monday, 2 March 2026". */
const longDay = (iso: string) => `${WEEKDAY_NAMES[new Date(`${iso}T00:00:00Z`).getUTCDay()]}, ${Number(iso.slice(8))} ${MONTH_NAMES[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

async function openLeave(page: Page) {
  // Approvers have it in the menu (opened by address, so the pointer doesn't leave the menu rail expanded).
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Leave Management", exact: true })).toHaveAttribute("href", "/leave");
  await page.goto("/leave");
  await expect(page.getByRole("heading", { name: "Leave Management", exact: true })).toBeVisible();
}

/** The plain text of the newest email this test sent to `to` with `subject` in its subject, once it says `says`. */
async function mailText(to: string, subject: string, says: string) {
  let text = "";
  await expect.poll(async () => (text = (await mailTo(to, subject, started))?.text ?? ""), { timeout: 30_000 }).toContain(says);
  return text;
}

async function newRequest(page: Page, r: { employee: string; type?: string; from: string; to?: string; reason?: string }) {
  await page.getByRole("button", { name: "New request" }).click();
  const drawer = page.getByRole("dialog", { name: "New leave request" });
  await drawer.getByLabel("Employee").selectOption({ label: r.employee });
  if (r.type) await drawer.getByLabel("Leave type").selectOption({ label: r.type });
  await drawer.getByLabel("From").fill(r.from);
  if (r.to !== undefined) await drawer.getByLabel("To", { exact: true }).fill(r.to);
  if (r.reason !== undefined) await drawer.getByLabel("Reason").fill(r.reason);
  return drawer;
}

test("approvers run leave: types, holidays, requests, decisions and the report", async ({ page, browser, baseURL }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password);
  // Leaves is the Employee View; approvers have Leave Management instead.
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Leaves", exact: true })).toHaveCount(0);
  await openLeave(page);

  // Paid Leave and Unpaid Leave (for everyone) and Menstrual Leave are built in, with their rules locked; other types are
  // added here.
  await page.getByRole("tab", { name: "Leave types" }).click();
  await expect(page.getByRole("heading", { name: "Paid Leave", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Unpaid Leave", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Menstrual Leave" })).toBeVisible();
  await expect(page.getByText("Rules locked")).toHaveCount(3);
  await expect(page.getByText("Month to month; lapses 31 Dec")).toBeVisible();
  await expect(page.getByText("All from 1 Jan")).toBeVisible();
  await expect(page.getByRole("switch", { name: "Offer Paid Leave to employees" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("switch", { name: "Offer Unpaid Leave to employees" })).toHaveAttribute("aria-checked", "true");
  // The company's leave policy is spelled out above them.
  const policy = page.getByRole("region", { name: "Leave policy" });
  await expect(policy).toContainText("Up to 20 unpaid leaves a year.");
  await expect(policy).toContainText("At most 5 days of leave a month");
  await expect(policy).toContainText("No leave encashment");
  await page.getByRole("button", { name: "Add leave type" }).click();
  const typeDrawer = page.getByRole("dialog", { name: "Add leave type" });
  await typeDrawer.getByLabel("Leave type name").fill("Casual Leave");
  await typeDrawer.getByLabel("Annual quota (days)").fill("12");
  await typeDrawer.getByLabel("Monthly credit (days)").fill("12");
  await typeDrawer.getByRole("button", { name: "Add leave type" }).click();
  await expect(typeDrawer).toBeHidden();
  await expect(page.getByRole("heading", { name: "Casual Leave" })).toBeVisible();
  // A new type is on: employees can request it straight away.
  await expect(page.getByRole("switch", { name: "Offer Casual Leave to employees" })).toHaveAttribute("aria-checked", "true");

  // A holiday isn't a leave day.
  await page.getByRole("tab", { name: "Holidays" }).click();
  await page.getByRole("button", { name: "Add holiday" }).click();
  const holidayDrawer = page.getByRole("dialog", { name: "Add holiday" });
  await holidayDrawer.getByLabel("Date").fill(tuesday);
  await holidayDrawer.getByLabel("Holiday name").fill("Founders' Day");
  await holidayDrawer.getByRole("button", { name: "Add holiday" }).click();
  await expect(holidayDrawer).toBeHidden();
  await expect(page.getByText("Founders' Day", { exact: true })).toBeVisible();

  // An approver adds leave for Neha: Monday to Wednesday is 2 days, because Tuesday is the holiday.
  const drawer = await newRequest(page, { employee: "Neha Sharma", type: "Casual Leave", from: monday, to: wednesday });
  await expect(drawer.getByText("2 days (Sundays and holidays excluded)")).toBeVisible();
  await drawer.getByRole("button", { name: "Submit request" }).click();
  await expect(drawer.getByText("Add a short reason")).toBeVisible();
  await drawer.getByLabel("Reason").fill("Family function");
  await drawer.getByRole("button", { name: "Submit request" }).click();
  await expect(drawer).toBeHidden();
  const neha = page.getByRole("article", { name: "Neha Sharma, Casual Leave, Pending" });
  await expect(neha).toContainText(fmt(monday));
  await expect(neha).toContainText("2 days");
  await expect(neha).toContainText("Family function");
  // The other approvers are emailed (not the one who added it), with everything needed to decide.
  const asked = await mailText(E2E.partner.email, "Leave request: Neha Sharma · Casual Leave", "Family function");
  expect(asked).toContain(`Dates: ${fmt(monday)} – ${fmt(wednesday)} · 2 days (Sundays and holidays excluded)`);
  expect(asked).toContain("Reason: Family function");
  expect(asked).toContain("Balance: 12 of 12 days of Casual Leave left this year, before this request");
  expect(asked).toContain("by Anita Mathew, on Neha's behalf");

  // The same dates can't be booked twice.
  const again = await newRequest(page, { employee: "Neha Sharma", type: "Casual Leave", from: wednesday, to: wednesday, reason: "Again" });
  await again.getByRole("button", { name: "Submit request" }).click();
  await expect(again.getByText("Neha Sharma already has leave on those dates")).toBeVisible();
  await again.getByRole("button", { name: "Cancel" }).click();

  // Any one approver's decision is final. Approving shows the balance it leaves, and takes remarks for Neha.
  await neha.getByRole("button", { name: "Approve Neha Sharma's Casual Leave" }).click();
  const approve = page.getByRole("dialog", { name: "Approve leave request" });
  await expect(approve).toContainText("After approval: 10 of 12 days of Casual Leave left this year");
  await approve.getByLabel("Remarks (optional)").fill("Enjoy the function");
  await approve.getByRole("button", { name: "Approve leave" }).click();
  await expect(approve).toBeHidden();
  await expect(page.getByText("Leave approved · Neha Sharma has been emailed")).toBeVisible();
  await expect(page.getByText("All caught up. No requests are waiting for approval.")).toBeVisible();
  await page.getByRole("radio", { name: /^Approved · 1$/ }).click();
  const approved = page.getByRole("article", { name: "Neha Sharma, Casual Leave, Approved" });
  await expect(approved).toContainText("Approved by Anita Mathew");
  await expect(approved).toContainText("Remarks: Enjoy the function");
  // Neha hears by email: the decision, the remarks and what's left.
  const told = await mailText(E2E.employee.email, "Leave approved: Casual Leave", "Enjoy the function");
  expect(told).toContain(`Your Casual Leave for ${fmt(monday)} – ${fmt(wednesday)} (2 days) was approved by Anita Mathew.`);
  expect(told).toContain("Remarks: Enjoy the function");
  expect(told).toContain("Balance: 10 of 12 days of Casual Leave left this year.");

  // Nobody decides their own request.
  await newRequest(page, { employee: "Anita Mathew", type: "Casual Leave", from: thursday, to: thursday, reason: "Doctor's appointment" });
  await page.getByRole("dialog", { name: "New leave request" }).getByRole("button", { name: "Submit request" }).click();
  const own = page.getByRole("article", { name: "Anita Mathew, Casual Leave, Pending" });
  await expect(own).toContainText("This is your own request, so another approver has to decide it.");
  await expect(own.getByRole("button", { name: /^Approve/ })).toHaveCount(0);

  // A partner rejects it, with remarks Anita gets by email.
  const partnerContext = await browser.newContext();
  const partner = await partnerContext.newPage();
  await skipIntro(partner, baseURL!);
  await signIn(partner, E2E.partner.email, E2E.partner.password);
  await openLeave(partner);
  await partner.getByRole("button", { name: "Reject Anita Mathew's Casual Leave" }).click();
  const reject = partner.getByRole("dialog", { name: "Reject leave request" });
  await reject.getByLabel("Remarks (optional)").fill("Month-end close");
  await reject.getByRole("button", { name: "Reject request" }).click();
  await expect(reject).toBeHidden();
  await expect(partner.getByText("All caught up. No requests are waiting for approval.")).toBeVisible();
  await partnerContext.close();
  expect(await mailText(E2E.admin.email, "Leave rejected: Casual Leave", "Month-end close")).toContain("Remarks: Month-end close");

  // Who has taken leave: none of Neha's Paid or Unpaid Leave used yet; her 2 days of Casual Leave, 10 left; Menstrual
  // Leave doesn't apply until her gender is set. Nobody is over the yearly allotment.
  await page.reload();
  await page.getByRole("tab", { name: "Who has taken leave" }).click();
  const table = page.getByRole("table", { name: "Leave taken and balance by employee" });
  const row = table.getByRole("row").filter({ hasText: "Neha Sharma" });
  const cells = row.getByRole("cell");
  // Employee, gender, department, Paid, Unpaid, Menstrual and Casual taken / balance, total.
  for (const [i, text] of ["—", "—", "0", String(credited), "0", "20", "—", "—", "2", "10", "2"].entries()) await expect(cells.nth(i + 1)).toHaveText(text);
  await expect(table.getByText("Over 32")).toHaveCount(0);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export CSV" }).click();
  const csv = await readFile((await (await download).path())!, "utf8");
  expect(csv.startsWith("﻿")).toBe(true);
  expect(csv).toContain(`,"Total days taken","Last leave date","Over the 32-day allotment"`);
  expect(csv).toMatch(new RegExp(`^"Neha Sharma","","","0","${credited}","0","20","N/A","N/A","2","10","2","[^"]+",""\\r?$`, "m"));

  // Setting Neha's gender offers her Menstrual Leave: one day a month, no reason asked.
  await row.getByRole("button", { name: "View Neha Sharma's leave history" }).click();
  const history = page.getByRole("dialog", { name: "Neha Sharma" });
  await expect(history.getByText(`${fmt(monday)} – ${fmt(wednesday)} · 2 days`)).toBeVisible();
  await history.getByLabel("Gender").selectOption({ label: "Female" });
  await history.getByLabel("Department").fill("Sales");
  await history.getByRole("button", { name: "Save details" }).click();
  await expect(history.getByRole("button", { name: "Save details" })).toBeHidden();
  await history.getByRole("button", { name: "Close" }).click();

  // It's one day, in the current month: a month that has ended has lapsed.
  const mens = await newRequest(page, { employee: "Neha Sharma · Sales", type: "Menstrual Leave", from: inJanuary ? approverMensDay : friday });
  await expect(mens.getByLabel("Reason")).toHaveCount(0);
  await expect(mens.getByText(/^Paid, 1 day credited per month/)).toBeVisible();
  await expect(mens.getByLabel("To", { exact: true })).toBeDisabled();
  if (!inJanuary) {
    await mens.getByRole("button", { name: "Submit request" }).click();
    await expect(mens.getByText(`Menstrual Leave lapses at month end. Pick a date in ${monthName}`)).toBeVisible();
    await mens.getByLabel("From").fill(approverMensDay);
  }
  await expect(mens.getByLabel("To", { exact: true })).toHaveValue(fmt(approverMensDay));
  await mens.getByRole("button", { name: "Submit request" }).click();
  await expect(mens).toBeHidden();
  await expect(page.getByRole("article", { name: "Neha Sharma, Menstrual Leave, Pending" })).toContainText("No reason needed");
  // Rejected, so Neha can take this month's day herself (the next test).
  await page.getByRole("button", { name: "Reject Neha Sharma's Menstrual Leave" }).click();
  await page.getByRole("dialog", { name: "Reject leave request" }).getByRole("button", { name: "Reject request" }).click();
  await expect(page.getByText("All caught up. No requests are waiting for approval.")).toBeVisible();

  // Employee details need Male or Female, and a man is never offered Menstrual Leave.
  await page.goto("/teams");
  await page.getByRole("button", { name: "Edit Karthik Iyer" }).click();
  const member = page.getByRole("dialog", { name: "Karthik Iyer" });
  await member.getByRole("button", { name: "Save changes" }).click();
  await expect(member.getByText("Choose Male or Female")).toBeVisible();
  await member.getByLabel("Gender").selectOption({ label: "Male" });
  await member.getByRole("button", { name: "Save changes" }).click();
  await expect(member).toBeHidden();
  await openLeave(page);
  const karthik = await newRequest(page, { employee: "Karthik Iyer", from: monday });
  await expect(karthik.getByLabel("Leave type").locator("option")).toHaveText(["Paid Leave", "Unpaid Leave", "Casual Leave"]);
  await expect(karthik.getByText(/offered once/)).toHaveCount(0);
});

test("employees apply for their own leave and see their balances and history", async ({ page, browser, baseURL }) => {
  await signIn(page, E2E.employee.email, E2E.employee.password);
  const menu = page.getByRole("navigation", { name: "Main" });
  await expect(menu.getByRole("link", { name: "Leaves", exact: true })).toHaveAttribute("href", "/leaves");
  await expect(menu.getByRole("link", { name: "Leave Management", exact: true })).toHaveCount(0);
  await page.goto("/leaves");
  await expect(page.getByRole("heading", { name: "Leaves", exact: true })).toBeVisible();

  // Paid Leave at a glance: a day credited each month so far, none of it used; unused days carry month to month.
  const paid = page.getByRole("region", { name: "Your Paid Leave" });
  await expect(paid.getByRole("group")).toHaveText([/^Available leaves/, /^Pending requests/, /^Carried forward/, /^Leaves taken/, /^Annual leave quota/, /^Monthly leave credit/]);
  for (const [k, v] of [["Available leaves", credited], ["Pending requests", 0], ["Carried forward", credited - 1], ["Leaves taken", 0], ["Annual leave quota", 12], ["Monthly leave credit", 1]] as const) {
    await expect(paid.getByRole("group", { name: `${k}: ${v}`, exact: true })).toBeVisible();
  }
  await expect(paid.getByRole("group", { name: /^Available leaves/ })).toContainText(`Paid Leave · use by 31 Dec ${year}`);
  await expect(paid.getByRole("group", { name: /^Leaves taken/ })).toContainText(`Paid Leave in ${year} · plus 2 days of other leave`);
  await expect(paid.getByRole("group", { name: /^Monthly leave credit/ })).toContainText(`Credited for ${monthName}`);
  // Paid and Unpaid Leave are offered to everyone, first; Menstrual Leave (Neha's gender is set now) last.
  await expect(page.getByLabel("Leave type").locator("option")).toHaveText(["Paid Leave", "Unpaid Leave", "Casual Leave", "Menstrual Leave"]);
  await expect(page.getByLabel("Leave type").locator("option:checked")).toHaveText("Paid Leave");
  // The old "no leave types" card is gone.
  await expect(page.getByText(/No leave types are set up yet/)).toHaveCount(0);

  // What the approvers recorded: 2 days of Casual Leave taken, and a Menstrual Leave day that was rejected.
  const balances = page.getByRole("list", { name: "Leave balances" });
  await expect(balances.getByRole("listitem", { name: /^Paid Leave/ })).toHaveCount(0);
  await expect(balances.getByRole("listitem", { name: "Casual Leave: 10 left" })).toContainText("of 12 days · 2 taken");
  // All 20 days of Unpaid Leave are there from January.
  await expect(balances.getByRole("listitem", { name: "Unpaid Leave: 20 left" })).toContainText("of 20 days · 0 taken");
  // The company's leave policy is on the page.
  await expect(page.getByRole("region", { name: "Leave policy" })).toContainText("12 paid leaves a year");
  const history = page.getByRole("list", { name: "Your leave requests" });
  const first = history.getByRole("listitem").filter({ hasText: fmt(monday) });
  await expect(first).toContainText("Casual Leave · 2 days");
  await expect(first).toContainText("Approved by Anita Mathew");
  await expect(first).toContainText("Remarks: Enjoy the function");
  await expect(history.getByRole("listitem").filter({ hasText: fmt(approverMensDay) })).toContainText("Rejected");

  // Approvers are always told by email: there's nothing to choose.
  await expect(page.getByText("Your leave request will be sent to the designated approver via email.")).toBeVisible();
  await expect(page.getByText("Notify approvers by")).toHaveCount(0);
  await expect(page.getByText(/WhatsApp/)).toHaveCount(0);

  // Casual Leave needs no reason from the employee, and waits for an approver.
  const from = addDays(monday, 14);
  const to = addDays(monday, 15);
  await page.getByLabel("Leave type").selectOption({ label: "Casual Leave" });
  await page.getByLabel("From").fill(from);
  await page.getByLabel("To", { exact: true }).fill(to);
  await expect(page.getByText("2 days, Sundays and holidays excluded.")).toBeVisible();
  // At most 5 days of leave a month: the 2 approved in January count.
  await expect(page.getByText(`At most 5 days of leave a month: 2 days booked in January ${year}.`)).toBeVisible();
  await page.getByRole("button", { name: "Submit leave request" }).click();
  await expect(page.getByText(/^Casual Leave requested · emailed to \d+ approvers?$/)).toBeVisible();
  const casual = history.getByRole("listitem").filter({ hasText: fmt(from) });
  await expect(casual).toContainText("Casual Leave · 2 days");
  await expect(casual).toContainText("Pending");
  await expect(casual).toContainText("waiting for an approver");
  // The balance only goes down on approval; the pending days are shown beside it.
  await expect(balances.getByRole("listitem", { name: "Casual Leave: 10 left" })).toContainText("of 12 days · 2 taken · 2 pending approval");
  const asked = await mailText(E2E.admin.email, "Leave request: Neha Sharma · Casual Leave", `Dates: ${fmt(from)}`);
  expect(asked).toContain(`Dates: ${fmt(from)} – ${fmt(to)} · 2 days (Sundays and holidays excluded)`);
  expect(asked).toContain("Reason: none given");
  expect(asked).toContain("Balance: 10 of 12 days of Casual Leave left this year, before this request");

  // The same dates can't be booked twice.
  await page.getByLabel("From").fill(to);
  await page.getByLabel("To", { exact: true }).fill(to);
  await page.getByRole("button", { name: "Submit leave request" }).click();
  await expect(page.getByText("You already have leave on those dates")).toBeVisible();

  // Menstrual Leave is one paid day in the current month, approved at once.
  await page.getByLabel("Leave type").selectOption({ label: "Menstrual Leave" });
  await expect(page.getByLabel("Reason (optional)")).toHaveCount(0);
  const day = ownMensDay;
  await page.getByLabel("From").fill(day);
  await expect(page.getByLabel("To", { exact: true })).toHaveValue(fmt(day));
  await page.getByRole("button", { name: "Submit leave request" }).click();
  await expect(page.getByText(/^Menstrual Leave applied · .* · Paid · emailed to \d+ approvers?$/)).toBeVisible();
  const mens = history.getByRole("listitem").filter({ hasText: fmt(day) });
  await expect(mens).toContainText("Menstrual Leave · 1 day");
  await expect(mens).toContainText("Approved");
  await expect(balances.getByRole("listitem", { name: "Menstrual Leave: 0 left" })).toBeVisible();
  await expect.poll(() => mailTo(E2E.admin.email, "Leave taken: Neha Sharma · Menstrual Leave", started), { timeout: 30_000 }).not.toBeNull();

  // Approvers see it as approved automatically, with nothing to decide.
  const adminContext = await browser.newContext();
  const admin = await adminContext.newPage();
  await skipIntro(admin, baseURL!);
  await signIn(admin, E2E.admin.email, E2E.admin.password);
  await openLeave(admin);
  await expect(admin.getByRole("article", { name: "Neha Sharma, Casual Leave, Pending" })).toContainText(fmt(from));
  await admin.getByRole("radio", { name: /^Approved · \d+$/ }).click();
  await expect(admin.getByRole("article", { name: "Neha Sharma, Menstrual Leave, Approved" })).toContainText("Approved automatically");
  await adminContext.close();
});

/** Matches a date on its own, so "5 Jan 2026" doesn't also find "15 Jan 2026". */
const on = (iso: string) => new RegExp(`(?<!\\d)${fmt(iso)}`);

test("requests and decisions reach the other screen without a reload, with remarks, balances and emails", async ({ page, browser, baseURL }) => {
  // Neha keeps Leaves open; Arjun, a partner, keeps Leave Management open on another screen. Neither reloads, so each
  // step waits for the other screen's next live poll (every 15 seconds).
  test.setTimeout(300_000);
  await signIn(page, E2E.employee.email, E2E.employee.password);
  await page.goto("/leaves");
  const balances = page.getByRole("list", { name: "Leave balances" });
  const mine = (iso: string) => page.getByRole("list", { name: "Your leave requests" }).getByRole("listitem").filter({ hasText: on(iso) });
  const casualCard = balances.getByRole("listitem", { name: /^Casual Leave: / });

  const partnerContext = await browser.newContext();
  const partner = await partnerContext.newPage();
  await skipIntro(partner, baseURL!);
  await signIn(partner, E2E.partner.email, E2E.partner.password);
  await openLeave(partner);
  await expect(partner.getByRole("radio", { name: "Pending · 1" })).toBeVisible();
  const pending = (iso: string) => partner.getByRole("article", { name: "Neha Sharma, Casual Leave, Pending" }).filter({ hasText: on(iso) });
  const approve = partner.getByRole("dialog", { name: "Approve leave request" });

  // Neha applies, and it turns up in Arjun's pending list on its own. (In February: January has 4 days booked already.)
  const wedding = addDays(monday, 42);
  const weddingEnd = addDays(monday, 43);
  await page.getByLabel("Leave type").selectOption({ label: "Casual Leave" });
  await page.getByLabel("From").fill(wedding);
  await page.getByLabel("To", { exact: true }).fill(weddingEnd);
  await page.getByLabel("Reason (optional)").fill("Sister's wedding");
  await page.getByRole("button", { name: "Submit leave request" }).click();
  await expect(page.getByText(/^Casual Leave requested · emailed to \d+ approvers?$/)).toBeVisible();
  await expect(pending(wedding)).toContainText("Sister's wedding", { timeout: 30_000 });
  await expect(partner.getByRole("radio", { name: "Pending · 2" })).toBeVisible();
  const asked = await mailText(E2E.partner.email, "Leave request: Neha Sharma · Casual Leave", "Sister's wedding");
  expect(asked).toContain(`Dates: ${fmt(wedding)} – ${fmt(weddingEnd)} · 2 days (Sundays and holidays excluded)`);
  expect(asked).toContain("Balance: 10 of 12 days of Casual Leave left this year, before this request");

  // Arjun approves with remarks: Neha's page shows the decision, the remarks and the new balance.
  await pending(wedding).getByRole("button", { name: "Approve Neha Sharma's Casual Leave" }).click();
  await expect(approve).toContainText("After approval: 8 of 12 days of Casual Leave left this year");
  await approve.getByLabel("Remarks (optional)").fill("Have a lovely time");
  await approve.getByRole("button", { name: "Approve leave" }).click();
  await expect(partner.getByText("Leave approved · Neha Sharma has been emailed")).toBeVisible();
  await expect(mine(wedding)).toContainText("Approved by Arjun Rao", { timeout: 30_000 });
  await expect(mine(wedding)).toContainText("Remarks: Have a lovely time");
  await expect(balances.getByRole("listitem", { name: "Casual Leave: 8 left" })).toContainText("of 12 days · 4 taken · 2 pending approval");
  const approvedMail = await mailText(E2E.employee.email, `Leave approved: Casual Leave · ${fmt(wedding)}`, "Have a lovely time");
  expect(approvedMail).toContain(`Your Casual Leave for ${fmt(wedding)} – ${fmt(weddingEnd)} (2 days) was approved by Arjun Rao.`);
  expect(approvedMail).toContain("Remarks: Have a lovely time");
  expect(approvedMail).toContain("Balance: 8 of 12 days of Casual Leave left this year.");

  // Arjun rejects the earlier request: nothing is deducted, and the held days are free again.
  const handover = addDays(monday, 14);
  await pending(handover).getByRole("button", { name: "Reject Neha Sharma's Casual Leave" }).click();
  const reject = partner.getByRole("dialog", { name: "Reject leave request" });
  await reject.getByLabel("Remarks (optional)").fill("Clashes with the site handover");
  await reject.getByRole("button", { name: "Reject request" }).click();
  await expect(partner.getByText("Leave rejected · Neha Sharma has been emailed")).toBeVisible();
  await expect(partner.getByText("All caught up. No requests are waiting for approval.")).toBeVisible();
  await expect(mine(handover)).toContainText("Rejected by Arjun Rao", { timeout: 30_000 });
  await expect(mine(handover)).toContainText("Remarks: Clashes with the site handover");
  await expect(balances.getByRole("listitem", { name: "Casual Leave: 8 left" })).toContainText("of 12 days · 4 taken");
  await expect(casualCard).not.toContainText("pending approval");
  const rejectedMail = await mailText(E2E.employee.email, "Leave rejected: Casual Leave", "site handover");
  expect(rejectedMail).toContain("Remarks: Clashes with the site handover");
  expect(rejectedMail).not.toContain("Balance:");

  // More days than are left can't be requested: 9 working days (a Sunday in between) against 8.
  await page.getByLabel("Leave type").selectOption({ label: "Casual Leave" });
  await page.getByLabel("From").fill(addDays(monday, 84));
  await page.getByLabel("To", { exact: true }).fill(addDays(monday, 93));
  await expect(page.getByText("9 days, Sundays and holidays excluded.")).toBeVisible();
  await page.getByRole("button", { name: "Submit leave request" }).click();
  await expect(page.getByText("Only 8 days of Casual Leave left")).toBeVisible();

  // An approval can't take a balance below zero either. Neha asks for 2 days, then the quota is cut to the 4 she's taken.
  const trip = addDays(monday, 28);
  await page.getByLabel("From").fill(trip);
  await page.getByLabel("To", { exact: true }).fill(addDays(trip, 1));
  await page.getByLabel("Reason (optional)").fill("Short trip");
  await page.getByRole("button", { name: "Submit leave request" }).click();
  await expect(mine(trip)).toContainText("Pending");
  await expect(pending(trip)).toBeVisible({ timeout: 30_000 });

  const setQuota = async (days: string) => {
    await partner.getByRole("tab", { name: "Leave types" }).click();
    await partner.getByRole("button", { name: "Edit Casual Leave" }).click();
    const edit = partner.getByRole("dialog", { name: "Edit leave type" });
    await edit.getByLabel("Annual quota (days)").fill(days);
    await edit.getByLabel("Monthly credit (days)").fill(days);
    await edit.getByRole("button", { name: "Save changes" }).click();
    await expect(edit).toBeHidden();
    await partner.getByRole("tab", { name: /^Leave requests/ }).click();
  };
  await setQuota("4");
  // Neha's balance follows the new quota without a reload.
  await expect(balances.getByRole("listitem", { name: "Casual Leave: 0 left" })).toContainText("of 4 days · 4 taken · 2 pending approval", { timeout: 30_000 });
  await pending(trip).getByRole("button", { name: "Approve Neha Sharma's Casual Leave" }).click();
  await expect(approve.getByRole("alert")).toHaveText("Neha Sharma has only 0 days of Casual Leave left this year, so this can't be approved. Reject it, or raise the leave type's quota first.");
  await expect(approve.getByRole("button", { name: "Approve leave" })).toBeDisabled();
  await approve.getByRole("button", { name: "Cancel" }).click();
  await setQuota("12");

  // The server checks again when the approval lands: here the quota is cut behind the open dialog's back.
  const url = testDatabaseUrl();
  if (url) {
    await pending(trip).getByRole("button", { name: "Approve Neha Sharma's Casual Leave" }).click();
    await expect(approve).toContainText("After approval: 6 of 12 days of Casual Leave left this year");
    const db = new pg.Client({ connectionString: url });
    await db.connect();
    try {
      await db.query("UPDATE leave_types SET annual_quota = 4, monthly_credit = 4 WHERE name = 'Casual Leave'");
      await approve.getByRole("button", { name: "Approve leave" }).click();
      await expect(partner.getByText("Neha Sharma has only 0 days of Casual Leave left this year, so approving 2 days would take it below zero. Reject it, or raise the leave type's quota first.")).toBeVisible();
    } finally {
      await db.query("UPDATE leave_types SET annual_quota = 12, monthly_credit = 12 WHERE name = 'Casual Leave'");
      await db.end();
    }
    await expect(pending(trip)).toBeVisible();
  }

  // Turning Casual Leave off takes it off Neha's form and balances; her history and the pending request stay.
  await partner.getByRole("tab", { name: "Leave types" }).click();
  const offer = partner.getByRole("switch", { name: "Offer Casual Leave to employees" });
  await offer.click();
  await expect(partner.getByText("Casual Leave is off · no new requests, and its history stays")).toBeVisible();
  await expect(offer).toHaveAttribute("aria-checked", "false");
  await expect(page.getByLabel("Leave type").locator("option")).toHaveText(["Paid Leave", "Unpaid Leave", "Menstrual Leave"], { timeout: 30_000 });
  await expect(casualCard).toHaveCount(0);
  await expect(mine(wedding)).toContainText("Approved");
  await expect(mine(trip)).toContainText("Pending");
  // Approvers can't add it for anyone either.
  await partner.getByRole("tab", { name: /^Leave requests/ }).click();
  const drawer = await newRequest(partner, { employee: "Neha Sharma · Sales", from: trip });
  await expect(drawer.getByLabel("Leave type").locator("option")).toHaveText(["Paid Leave", "Unpaid Leave", "Menstrual Leave"]);
  await drawer.getByRole("button", { name: "Cancel" }).click();

  // On again: back on her form, with the same balance.
  await partner.getByRole("tab", { name: "Leave types" }).click();
  await offer.click();
  await expect(partner.getByText("Casual Leave is on · employees can request it")).toBeVisible();
  await expect(page.getByLabel("Leave type").locator("option")).toHaveCount(4, { timeout: 30_000 });
  await expect(balances.getByRole("listitem", { name: "Casual Leave: 8 left" })).toBeVisible();
  await partnerContext.close();
});

test("Paid Leave: held while pending, deducted on approval, untouched by a rejection, and back on a cancel", async ({ page, browser, baseURL }) => {
  // Two days are approved, then one more is approved and cancelled: that needs four months credited (April onwards).
  test.skip(credited < 4, "Needs at least 4 months of Paid Leave credited");
  test.setTimeout(240_000);
  await signIn(page, E2E.employee.email, E2E.employee.password);
  await page.goto("/leaves");
  const cards = page.getByRole("region", { name: "Your Paid Leave" });
  const card = (k: string, v: number | string) => cards.getByRole("group", { name: `${k}: ${v}`, exact: true });
  const history = page.getByRole("list", { name: "Your leave requests" });
  const mine = (iso: string) => history.getByRole("listitem").filter({ hasText: on(iso) });
  const from = page.getByLabel("From");
  const to = page.getByLabel("To", { exact: true });
  // After each request the form goes back to today, so both dates are set every time.
  const dates = async (first: string, last = first) => {
    await from.fill(first);
    await to.fill(last);
  };
  // Neha's Casual Leave trip from the last test is still waiting.
  await expect(card("Available leaves", credited)).toBeVisible();
  await expect(card("Pending requests", 1)).toBeVisible();

  // She picks the first day from the calendar: the month view, then the day.
  const p1 = addDays(monday, 56);
  const p2 = addDays(monday, 57);
  const p1Month = `${MONTH_NAMES[Number(p1.slice(5, 7)) - 1]} ${year}`;
  await expect(page.getByLabel("Leave type").locator("option:checked")).toHaveText("Paid Leave");
  await from.click();
  const picker = page.getByRole("dialog", { name: "Choose a date" });
  await expect(picker.getByRole("grid", { name: monthName })).toBeVisible();
  await expect(picker.locator('[aria-current="date"]')).toHaveAccessibleName(longDay(today()));
  await picker.getByRole("button", { name: monthName, exact: true }).click();
  await expect(picker.getByRole("group", { name: `Months of ${year}` }).getByRole("button")).toHaveCount(12);
  await picker.getByRole("button", { name: p1Month, exact: true }).click();
  await expect(picker.getByRole("grid", { name: p1Month })).toBeVisible();
  await picker.getByRole("button", { name: longDay(p1), exact: true }).click();
  await expect(picker).toBeHidden();
  await expect(from).toHaveValue(fmt(p1));
  // The last day is typed the Indian way (day first), and shown as a date once she moves on.
  await to.fill(`${Number(p2.slice(8))}/${Number(p2.slice(5, 7))}/${year}`);
  await to.press("Tab");
  await expect(to).toHaveValue(fmt(p2));
  // Its calendar won't go before the first day.
  await to.click();
  await expect(picker.getByRole("button", { name: longDay(addDays(p1, -1)), exact: true })).toBeDisabled();
  await expect(picker.getByRole("gridcell", { selected: true })).toHaveText(String(Number(p2.slice(8))));
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(to).toBeFocused();
  await expect(page.getByText("2 days, Sundays and holidays excluded.")).toBeVisible();
  await page.getByRole("button", { name: "Submit leave request" }).click();
  await expect(page.getByText(/^Paid Leave requested · emailed to \d+ approvers?$/)).toBeVisible();
  // Held, not deducted: the balance stays until an approver decides.
  await expect(card("Pending requests", 2)).toContainText("4 days waiting for approval");
  await expect(card("Available leaves", credited)).toContainText("2 days on hold for pending requests");
  expect(await mailText(E2E.partner.email, "Leave request: Neha Sharma · Paid Leave", `Dates: ${fmt(p1)}`)).toContain(
    `Balance: ${credited} days of Paid Leave available (${credited} credited so far this year), before this request`,
  );

  // Arjun approves it.
  const partnerContext = await browser.newContext();
  const partner = await partnerContext.newPage();
  await skipIntro(partner, baseURL!);
  await signIn(partner, E2E.partner.email, E2E.partner.password);
  await openLeave(partner);
  const pending = (iso: string) => partner.getByRole("article", { name: "Neha Sharma, Paid Leave, Pending" }).filter({ hasText: on(iso) });
  const approve = partner.getByRole("dialog", { name: "Approve leave request" });
  await pending(p1).getByRole("button", { name: "Approve Neha Sharma's Paid Leave" }).click();
  await expect(approve).toContainText(`After approval: ${credited - 2} days of Paid Leave available (${credited} credited so far this year)`);
  await approve.getByRole("button", { name: "Approve leave" }).click();
  await expect(partner.getByText("Leave approved · Neha Sharma has been emailed")).toBeVisible();
  // Neha's cards follow without a reload: 2 days taken, and they come out of what was carried forward.
  await expect(card("Available leaves", credited - 2)).toBeVisible({ timeout: 30_000 });
  await expect(card("Leaves taken", 2)).toBeVisible();
  await expect(card("Carried forward", credited - 3)).toBeVisible();
  await expect(card("Pending requests", 1)).toBeVisible();
  expect(await mailText(E2E.employee.email, "Leave approved: Paid Leave", fmt(p1))).toContain(`Balance: ${credited - 2} days of Paid Leave available (${credited} credited so far this year).`);
  // Leave that has begun (here, ended) can't be cancelled by the employee.
  await expect(mine(p1)).toContainText("Approved by Arjun Rao");
  await expect(mine(p1).getByRole("button", { name: /^Cancel/ })).toHaveCount(0);

  // A rejected request takes nothing. This one is typed as "Mar 9, 2026".
  const p3 = addDays(monday, 63);
  await dates(`${MONTHS[Number(p3.slice(5, 7)) - 1]} ${Number(p3.slice(8))}, ${year}`, p3);
  await to.press("Tab");
  await expect(from).toHaveValue(fmt(p3));
  await expect(to).toHaveValue(fmt(p3));
  await page.getByRole("button", { name: "Submit leave request" }).click();
  await expect(mine(p3)).toContainText("Pending");
  await partner.reload();
  await pending(p3).getByRole("button", { name: "Reject Neha Sharma's Paid Leave" }).click();
  await partner.getByRole("dialog", { name: "Reject leave request" }).getByRole("button", { name: "Reject request" }).click();
  await expect(partner.getByText("Leave rejected · Neha Sharma has been emailed")).toBeVisible();
  await expect(mine(p3)).toContainText("Rejected by Arjun Rao", { timeout: 30_000 });
  await expect(card("Available leaves", credited - 2)).toContainText(`Paid Leave · use by 31 Dec ${year}`);
  await expect(card("Pending requests", 1)).toBeVisible();

  // A request still waiting can be cancelled: nothing was deducted, and it leaves Arjun's list. An approval Arjun had
  // open when she cancelled doesn't go through.
  const p4 = addDays(monday, 70);
  await dates(p4);
  await page.getByRole("button", { name: "Submit leave request" }).click();
  await expect(mine(p4)).toContainText("Pending");
  await partner.reload();
  await pending(p4).getByRole("button", { name: "Approve Neha Sharma's Paid Leave" }).click();
  await expect(approve).toBeVisible();
  await mine(p4).getByRole("button", { name: `Cancel Paid Leave on ${fmt(p4)}` }).click();
  const confirmCancel = page.getByRole("dialog", { name: "Cancel this request?" });
  await expect(confirmCancel).toContainText("nothing was deducted");
  await confirmCancel.getByRole("button", { name: "Cancel request" }).click();
  await expect(page.getByText(/^Paid Leave cancelled · emailed to \d+ approvers?$/)).toBeVisible();
  await expect(mine(p4)).toContainText("Cancelled");
  await expect(card("Available leaves", credited - 2)).toBeVisible();
  await approve.getByRole("button", { name: "Approve leave" }).click();
  await expect(partner.getByText("Neha Sharma cancelled this request, so there's nothing to decide")).toBeVisible();
  expect(await mailText(E2E.partner.email, "Leave cancelled: Neha Sharma · Paid Leave", fmt(p4))).toContain("It was waiting for approval, so there's nothing to decide now.");

  // Approved leave that hasn't begun can be cancelled too, and the day goes back into her balance.
  let future = addDays(today(), 2);
  while (isSunday(future)) future = addDays(future, 1);
  if (future.slice(0, 4) === year) {
    await dates(future);
    await page.getByRole("button", { name: "Submit leave request" }).click();
    await expect(mine(future)).toContainText("Pending");
    await partner.reload();
    await pending(future).getByRole("button", { name: "Approve Neha Sharma's Paid Leave" }).click();
    await approve.getByRole("button", { name: "Approve leave" }).click();
    await expect(partner.getByText("Leave approved · Neha Sharma has been emailed")).toBeVisible();
    await expect(card("Available leaves", credited - 3)).toBeVisible({ timeout: 30_000 });
    await mine(future).getByRole("button", { name: `Cancel Paid Leave on ${fmt(future)}` }).click();
    await page.getByRole("dialog", { name: "Cancel this leave?" }).getByRole("button", { name: "Cancel leave" }).click();
    await expect(page.getByText(/^Paid Leave cancelled · 1 day back in your balance · emailed to \d+ approvers?$/)).toBeVisible();
    await expect(card("Available leaves", credited - 2)).toBeVisible();
    await expect(card("Leaves taken", 2)).toBeVisible();
    const told = await mailText(E2E.partner.email, "Leave cancelled: Neha Sharma · Paid Leave", fmt(future));
    expect(told).toContain("It was approved by Arjun Rao; the 1 day goes back into their balance.");
    expect(told).toContain(`Balance: ${credited - 2} days of Paid Leave available (${credited} credited so far this year).`);
  }
  // Arjun sees what was cancelled, and by whom.
  await partner.reload();
  await partner.getByRole("radio", { name: /^Cancelled · \d+$/ }).click();
  await expect(partner.getByRole("article", { name: "Neha Sharma, Paid Leave, Cancelled" }).filter({ hasText: on(p4) })).toContainText("Cancelled by Neha Sharma");
  await partnerContext.close();

  // More than she has can't be asked for: 12 working days (a Sunday in between).
  await dates(addDays(monday, 77), addDays(monday, 89));
  await expect(page.getByText("12 days, Sundays and holidays excluded.")).toBeVisible();
  await page.getByRole("button", { name: "Submit leave request" }).click();
  await expect(page.getByText(`Only ${credited - 2} days of Paid Leave left`)).toBeVisible();

  // At most 5 days of leave a month, whatever the type: after 3 days of Unpaid Leave, April has room for only 2 more.
  const u1 = addDays(monday, 98);
  const april = `${MONTH_NAMES[Number(u1.slice(5, 7)) - 1]} ${year}`;
  await page.getByLabel("Leave type").selectOption({ label: "Unpaid Leave" });
  await dates(u1, addDays(u1, 2));
  await page.getByRole("button", { name: "Submit leave request" }).click();
  await expect(page.getByText(/^Unpaid Leave requested · emailed to \d+ approvers?$/)).toBeVisible();
  await expect(mine(u1)).toContainText("Unpaid Leave · 3 days");
  await page.getByLabel("Leave type").selectOption({ label: "Paid Leave" });
  await dates(addDays(u1, 3), addDays(u1, 5));
  await expect(page.getByText(`At most 5 days of leave a month: 3 days booked in ${april}.`)).toBeVisible();
  await page.getByRole("button", { name: "Submit leave request" }).click();
  await expect(page.getByText(`You can take up to 5 days of leave a month: with the 3 days already booked, this would make 6 in ${april}`)).toBeVisible();
  await expect(mine(addDays(u1, 3))).toHaveCount(0);
  // Cancelled again, so the approvers' lists are as they were.
  await mine(u1).getByRole("button", { name: /^Cancel Unpaid Leave on / }).click();
  await page.getByRole("dialog", { name: "Cancel this request?" }).getByRole("button", { name: "Cancel request" }).click();
  await expect(mine(u1)).toContainText("Cancelled");
});

test("Paid Leave is credited by a nightly job: each month once, from the month someone joined, and last year's lapses", async ({ page }) => {
  const url = testDatabaseUrl();
  test.skip(!url, "Needs the e2e database");
  const db = new pg.Client({ connectionString: url! });
  await db.connect();
  const { PgBoss } = await import("pg-boss");
  const boss = new PgBoss({ connectionString: url!, schema: "pgboss", supervise: false, schedule: false, migrate: false });
  await boss.start();
  // Vinod (an employee no other spec uses) joined in 2021.
  const vinod = (await db.query<{ id: string; joined: string }>("SELECT id, to_char(date_of_joining, 'YYYY-MM-DD') AS joined FROM users WHERE email = 'vinod@patmichaels.in'")).rows[0]!;
  const paid = (await db.query<{ id: string }>("SELECT id FROM leave_types WHERE code = 'PAID'")).rows[0]!.id;
  const months = async () => (await db.query<{ month: string }>("SELECT month FROM leave_credits WHERE user_id = $1 AND type_id = $2 ORDER BY month", [vinod.id, paid])).rows.map((r) => r.month);
  const monthsFrom = (first: number) => Array.from({ length: credited - first + 1 }, (_, i) => `${year}-${String(first + i).padStart(2, "0")}`);
  /** Sends the job the nightly schedule sends, and waits for the worker to finish it. */
  const runJob = async () => {
    const id = await boss.send("leave-credit", {});
    await expect.poll(async () => (await db.query<{ state: string }>("SELECT state FROM pgboss.job WHERE id = $1", [id])).rows[0]?.state, { timeout: 30_000 }).toBe("completed");
  };
  try {
    // Every night at 00:05 India time (and once whenever the worker starts).
    expect((await db.query("SELECT cron, timezone FROM pgboss.schedule WHERE name = 'leave-credit'")).rows).toEqual([{ cron: "5 0 * * *", timezone: "Asia/Kolkata" }]);

    // A missed month is credited by the next run, and the run is in the audit log.
    await db.query("DELETE FROM leave_credits WHERE user_id = $1 AND month IN ($2, $3)", [vinod.id, `${year}-01`, month]);
    const before = new Date();
    await runJob();
    expect(await months()).toEqual(monthsFrom(1));
    const audit = (await db.query<{ text: string }>("SELECT text FROM audit_logs WHERE module = 'Leave' AND created_at >= $1 AND text LIKE 'Paid Leave credited for %'", [before])).rows.map((r) => r.text);
    expect(audit).toEqual([expect.stringMatching(/^Paid Leave credited for .+: 2 days for 1 person/)]);

    // Runs that overlap never credit a month twice: one row per person and month, enforced by the database too.
    await Promise.all([runJob(), runJob(), runJob()]);
    expect((await db.query("SELECT user_id, month FROM leave_credits GROUP BY user_id, type_id, month HAVING count(*) > 1")).rows).toEqual([]);
    expect(await months()).toEqual(monthsFrom(1));
    await expect(db.query("INSERT INTO leave_credits (id, user_id, type_id, month, days) VALUES (gen_random_uuid(), $1, $2, $3, 1)", [vinod.id, paid, month])).rejects.toMatchObject({ code: "23505" });

    // Someone who joined this year is credited from the month they joined; someone joining later, not yet.
    if (credited >= 2) {
      await db.query("UPDATE users SET date_of_joining = $2 WHERE id = $1", [vinod.id, `${year}-${String(credited - 1).padStart(2, "0")}-20`]);
      await db.query("DELETE FROM leave_credits WHERE user_id = $1", [vinod.id]);
      await runJob();
      expect(await months()).toEqual(monthsFrom(credited - 1));
    }
    await db.query("UPDATE users SET date_of_joining = $2 WHERE id = $1", [vinod.id, `${Number(year) + 1}-01-05`]);
    await db.query("DELETE FROM leave_credits WHERE user_id = $1", [vinod.id]);
    await runJob();
    expect(await months()).toEqual([]);
  } finally {
    await db.query("UPDATE users SET date_of_joining = $2 WHERE id = $1", [vinod.id, vinod.joined]);
    await runJob().catch(() => {});
    await boss.stop({ graceful: false });
  }
  try {
    expect(await months()).toEqual(monthsFrom(1));
    // Last year's unused Paid Leave lapsed on 31 December: it isn't in this year's balance.
    await db.query("INSERT INTO leave_credits (id, user_id, type_id, month, days) VALUES (gen_random_uuid(), $1, $3, $2 || '-11', 1), (gen_random_uuid(), $1, $3, $2 || '-12', 1)", [
      vinod.id,
      String(Number(year) - 1),
      paid,
    ]);
  } finally {
    await db.end();
  }
  await signIn(page, "vinod@patmichaels.in", E2E.employee.password);
  await page.goto("/leaves");
  const cards = page.getByRole("region", { name: "Your Paid Leave" });
  await expect(cards.getByRole("group", { name: `Available leaves: ${credited}`, exact: true })).toBeVisible();
  await expect(cards.getByRole("group", { name: `Carried forward: ${credited - 1}`, exact: true })).toBeVisible();
  // Paid Leave is everyone's, whatever their gender: Vinod's isn't set, and it's still offered (Menstrual Leave isn't).
  await expect(page.getByLabel("Leave type").locator("option")).toHaveText(["Paid Leave", "Unpaid Leave", "Casual Leave"]);
});

test("anyone over the 32 days of leave allotted a year is flagged in the report and its CSV", async ({ page }) => {
  const url = testDatabaseUrl();
  test.skip(!url, "Needs the e2e database");
  // The 5-day monthly limit keeps anyone from getting there through the form, so the leave goes straight into the
  // database: 39 working days of approved Unpaid Leave for Vinod, from the first Monday of June (6 Sundays in between).
  let start = `${year}-06-01`;
  while (new Date(`${start}T00:00:00Z`).getUTCDay() !== 1) start = addDays(start, 1);
  const db = new pg.Client({ connectionString: url! });
  await db.connect();
  const id = (
    await db.query<{ id: string }>(
      `INSERT INTO leave_requests (id, user_id, type_id, from_date, to_date, status, created_by_id, decided_by_id, decided_at, updated_at)
       SELECT gen_random_uuid(), v.id, t.id, $1::date, $2::date, 'APPROVED', a.id, a.id, now(), now()
       FROM users v, users a, leave_types t WHERE v.email = 'vinod@patmichaels.in' AND a.email = $3 AND t.code = 'UNPAID'
       RETURNING id`,
      [start, addDays(start, 44), E2E.admin.email],
    )
  ).rows[0]!.id;
  try {
    await signIn(page, E2E.admin.email, E2E.admin.password);
    await openLeave(page);
    await page.getByRole("tab", { name: "Who has taken leave" }).click();
    const table = page.getByRole("table", { name: "Leave taken and balance by employee" });
    const vinod = table.getByRole("row").filter({ hasText: "Vinod Babu" });
    await expect(vinod.getByText("Over 32", { exact: true })).toBeVisible();
    await expect(vinod.locator('[title^="Over the 32 days of leave allotted a year"]')).toHaveAttribute("title", /poor attendance policy/);
    await expect(table.getByText("Over 32", { exact: true })).toHaveCount(1);
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export CSV" }).click();
    const csv = await readFile((await (await download).path())!, "utf8");
    expect(csv).toMatch(/^"Vinod Babu",.*,"Yes"\r?$/m);
    expect(csv).toMatch(/^"Neha Sharma",.*,""\r?$/m);
  } finally {
    await db.query("DELETE FROM leave_requests WHERE id = $1", [id]);
    await db.end();
  }
});

test("an email that can't be delivered is reported to whoever it was sent for", async ({ page }) => {
  const url = testDatabaseUrl();
  test.skip(!url, "Needs the e2e database");
  const subject = `E2E undeliverable ${Date.now()}`;
  const notice = `We couldn't email nobody@e2e.test about ${subject}. Let them know another way.`;
  const db = new pg.Client({ connectionString: url! });
  await db.connect();
  try {
    const ids = Object.fromEntries((await db.query<{ email: string; id: string }>("SELECT email, id FROM users WHERE email = ANY($1)", [[E2E.partner.email, E2E.employee.email]])).rows.map((r) => [r.email, r.id]));
    const arjun = ids[E2E.partner.email]!;
    const neha = ids[E2E.employee.email]!;

    // Every leave email says who to tell if it never arrives: whoever applied, or whoever decided.
    const jobs = (await db.query<{ data: { subject: string; failNotice?: { userId: string; href?: string } } }>(
      "SELECT data FROM pgboss.job WHERE name = 'email-send' AND data->'audit'->>'module' = 'Leave' ORDER BY created_on DESC",
    )).rows.map((r) => r.data);
    expect(jobs.find((j) => j.subject.startsWith("Leave approved: Casual Leave"))?.failNotice).toMatchObject({ userId: arjun, href: "/leave" });
    expect(jobs.find((j) => j.subject.startsWith("Leave request: Neha Sharma · Casual Leave"))?.failNotice).toMatchObject({ userId: neha, href: "/leaves" });

    // An email that fails on its last try (here its only try: the attachment can't be made) is audited and told in the app.
    const request = (await db.query<{ id: string }>("SELECT id FROM leave_requests ORDER BY created_at DESC LIMIT 1")).rows[0]!;
    const { PgBoss } = await import("pg-boss");
    const boss = new PgBoss({ connectionString: url!, schema: "pgboss", supervise: false, schedule: false, migrate: false });
    await boss.start();
    try {
      await boss.send(
        "email-send",
        {
          to: "nobody@e2e.test",
          subject,
          html: "<p>Test</p>",
          text: "Test",
          attachments: [{ kind: "e2e-missing" }],
          audit: { module: "Leave", entityType: "LeaveRequest", entityId: request.id },
          failNotice: { userId: arjun, text: notice, href: "/leave" },
        },
        { retryLimit: 0 },
      );
    } finally {
      await boss.stop({ graceful: false });
    }
    await expect
      .poll(async () => (await db.query("SELECT href FROM notifications WHERE user_id = $1 AND kind = 'email' AND text = $2", [arjun, notice])).rows, { timeout: 30_000 })
      .toEqual([{ href: "/leave" }]);
    const audit = (await db.query<{ text: string }>("SELECT text FROM audit_logs WHERE module = 'Leave' AND text LIKE $1", [`Email “${subject}”%`])).rows;
    expect(audit.map((a) => a.text)).toEqual([`Email “${subject}” to nobody@e2e.test couldn't be delivered: No attachment renderer registered for e2e-missing`]);
  } finally {
    await db.end();
  }

  // Arjun sees it in the bell.
  await signIn(page, E2E.partner.email, E2E.partner.password);
  await page.getByRole("button", { name: /^Notifications, \d+ unread$/ }).click();
  await expect(page.getByText(notice, { exact: true })).toBeVisible();
});
