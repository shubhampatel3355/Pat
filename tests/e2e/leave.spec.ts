import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { E2E } from "./accounts";
import { mailTo, signIn, skipIntro } from "./helpers";

test.beforeEach(async ({ page, baseURL }) => skipIntro(page, baseURL!));

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const fmt = (iso: string) => `${Number(iso.slice(8))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

// Requests must fall in this year: the first Monday on or after 2 January, with a holiday on the Tuesday.
const year = today().slice(0, 4);
let monday = `${year}-01-02`;
while (new Date(`${monday}T00:00:00Z`).getUTCDay() !== 1) monday = addDays(monday, 1);
const tuesday = addDays(monday, 1);
const wednesday = addDays(monday, 2);
const thursday = addDays(monday, 3);
const friday = addDays(monday, 4);

async function openLeave(page: Page) {
  // Approvers have it in the menu (opened by address, so the pointer doesn't leave the menu rail expanded).
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Leave Management", exact: true })).toHaveAttribute("href", "/leave");
  await page.goto("/leave");
  await expect(page.getByRole("heading", { name: "Leave Management", exact: true })).toBeVisible();
}

async function newRequest(page: Page, r: { employee: string; type?: string; from: string; to: string; reason?: string }) {
  await page.getByRole("button", { name: "New request" }).click();
  const drawer = page.getByRole("dialog", { name: "New leave request" });
  await drawer.getByLabel("Employee").selectOption({ label: r.employee });
  if (r.type) await drawer.getByLabel("Leave type").selectOption({ label: r.type });
  await drawer.getByLabel("From").fill(r.from);
  await drawer.getByLabel("To", { exact: true }).fill(r.to);
  if (r.reason !== undefined) await drawer.getByLabel("Reason").fill(r.reason);
  return drawer;
}

test("approvers run leave: types, holidays, requests, decisions and the report", async ({ page, browser, baseURL }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password);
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
  // The other approvers are emailed (not the one who added it).
  await expect.poll(() => mailTo(E2E.partner.email, "Leave request: Neha Sharma"), { timeout: 30_000 }).not.toBeNull();

  // The same dates can't be booked twice.
  const again = await newRequest(page, { employee: "Neha Sharma", type: "Casual Leave", from: wednesday, to: wednesday, reason: "Again" });
  await again.getByRole("button", { name: "Submit request" }).click();
  await expect(again.getByText("Neha Sharma already has leave on those dates")).toBeVisible();
  await again.getByRole("button", { name: "Cancel" }).click();

  // Any one approver's decision is final; Neha hears by email.
  await neha.getByRole("button", { name: "Approve Neha Sharma's Casual Leave" }).click();
  await expect(page.getByText("All caught up. No requests are waiting for approval.")).toBeVisible();
  await page.getByRole("radio", { name: /^Approved · 1$/ }).click();
  await expect(page.getByRole("article", { name: "Neha Sharma, Casual Leave, Approved" })).toContainText("Approved by Anita Mathew");
  await expect.poll(() => mailTo(E2E.employee.email, "Leave approved"), { timeout: 30_000 }).not.toBeNull();

  // Nobody decides their own request.
  await newRequest(page, { employee: "Anita Mathew", type: "Casual Leave", from: thursday, to: thursday, reason: "Doctor's appointment" });
  await page.getByRole("dialog", { name: "New leave request" }).getByRole("button", { name: "Submit request" }).click();
  const own = page.getByRole("article", { name: "Anita Mathew, Casual Leave, Pending" });
  await expect(own).toContainText("This is your own request, so another approver has to decide it.");
  await expect(own.getByRole("button", { name: /^Approve/ })).toHaveCount(0);

  // A partner rejects it, with a reason Anita gets by email.
  const partnerContext = await browser.newContext();
  const partner = await partnerContext.newPage();
  await skipIntro(partner, baseURL!);
  await signIn(partner, E2E.partner.email, E2E.partner.password);
  await openLeave(partner);
  await partner.getByRole("button", { name: "Reject Anita Mathew's Casual Leave" }).click();
  const reject = partner.getByRole("dialog", { name: "Reject leave request" });
  await reject.getByLabel("Reason (optional)").fill("Month-end close");
  await reject.getByRole("button", { name: "Reject request" }).click();
  await expect(reject).toBeHidden();
  await expect(partner.getByText("All caught up. No requests are waiting for approval.")).toBeVisible();
  await partnerContext.close();
  await expect.poll(() => mailTo(E2E.admin.email, "Leave rejected"), { timeout: 30_000 }).not.toBeNull();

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

  const mens = await newRequest(page, { employee: "Neha Sharma · Sales", type: "Menstrual Leave", from: friday, to: friday });
  await expect(mens.getByLabel("Reason")).toHaveCount(0);
  await expect(mens.getByText(/^Paid, 1 day credited per month/)).toBeVisible();
  await mens.getByRole("button", { name: "Submit request" }).click();
  await expect(mens).toBeHidden();
  await expect(page.getByRole("article", { name: "Neha Sharma, Menstrual Leave, Pending" })).toContainText("No reason needed");
});
