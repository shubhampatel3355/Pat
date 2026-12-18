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

  // Menstrual Leave is built in and locked; other types are added here.
  await page.getByRole("tab", { name: "Leave types" }).click();
  await expect(page.getByRole("heading", { name: "Menstrual Leave" })).toBeVisible();
  await expect(page.getByText("Rules locked")).toBeVisible();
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

  // Who has taken leave: Neha's 2 days of Casual Leave, 10 left; Menstrual Leave doesn't apply until her gender is set.
  await page.reload();
  await page.getByRole("tab", { name: "Who has taken leave" }).click();
  const table = page.getByRole("table", { name: "Leave taken and balance by employee" });
  const row = table.getByRole("row").filter({ hasText: "Neha Sharma" });
  const cells = row.getByRole("cell");
  // Employee, gender, department, Menstrual taken / balance, Casual taken / balance, total.
  for (const [i, text] of ["—", "—", "—", "—", "2", "10", "2"].entries()) await expect(cells.nth(i + 1)).toHaveText(text);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export CSV" }).click();
  const csv = await readFile((await (await download).path())!, "utf8");
  expect(csv.startsWith("﻿")).toBe(true);
  expect(csv).toContain('"Neha Sharma","","","N/A","N/A","2","10","2"');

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
  await expect(mens.getByLabel("To", { exact: true })).toHaveValue(approverMensDay);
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
  await expect(karthik.getByLabel("Leave type").locator("option")).toHaveText(["Casual Leave"]);
  await expect(karthik.getByText(/offered once/)).toHaveCount(0);
});

test("employees apply for their own leave and see their balances and history", async ({ page, browser, baseURL }) => {
  await signIn(page, E2E.employee.email, E2E.employee.password);
  const menu = page.getByRole("navigation", { name: "Main" });
  await expect(menu.getByRole("link", { name: "Leaves", exact: true })).toHaveAttribute("href", "/leaves");
  await expect(menu.getByRole("link", { name: "Leave Management", exact: true })).toHaveCount(0);
  await page.goto("/leaves");
  await expect(page.getByRole("heading", { name: "Leaves", exact: true })).toBeVisible();

  // What the approvers recorded: 2 days of Casual Leave taken, and a Menstrual Leave day that was rejected.
  const balances = page.getByRole("list", { name: "Leave balances" });
  await expect(balances.getByRole("listitem", { name: "Casual Leave: 10 left" })).toContainText("of 12 days · 2 taken");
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
  await expect(page.getByLabel("To", { exact: true })).toHaveValue(day);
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

  // Neha applies, and it turns up in Arjun's pending list on its own.
  const wedding = addDays(monday, 21);
  const weddingEnd = addDays(monday, 22);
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
  await page.getByLabel("From").fill(addDays(monday, 35));
  await page.getByLabel("To", { exact: true }).fill(addDays(monday, 44));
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
  await expect(page.getByLabel("Leave type").locator("option")).toHaveText(["Menstrual Leave"], { timeout: 30_000 });
  await expect(casualCard).toHaveCount(0);
  await expect(mine(wedding)).toContainText("Approved");
  await expect(mine(trip)).toContainText("Pending");
  // Approvers can't add it for anyone either.
  await partner.getByRole("tab", { name: /^Leave requests/ }).click();
  const drawer = await newRequest(partner, { employee: "Neha Sharma · Sales", from: trip });
  await expect(drawer.getByLabel("Leave type").locator("option")).toHaveText(["Menstrual Leave"]);
  await drawer.getByRole("button", { name: "Cancel" }).click();

  // On again: back on her form, with the same balance.
  await partner.getByRole("tab", { name: "Leave types" }).click();
  await offer.click();
  await expect(partner.getByText("Casual Leave is on · employees can request it")).toBeVisible();
  await expect(page.getByLabel("Leave type").locator("option")).toHaveCount(2, { timeout: 30_000 });
  await expect(balances.getByRole("listitem", { name: "Casual Leave: 8 left" })).toBeVisible();
  await partnerContext.close();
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
