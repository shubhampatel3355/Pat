import { expect, test, type Locator, type Page } from "@playwright/test";
import { E2E } from "./accounts";
import { signIn, skipIntro } from "./helpers";

test.beforeEach(async ({ page, baseURL }) => skipIntro(page, baseURL!));

// An employee no other spec signs in as, so these sign-ins don't count towards anyone else's sign-in limit.
const divya = { email: "divya@patmichaels.in", password: E2E.employee.password };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();
/** "5 Jan 2027", as the fields show a date. */
const fmt = (iso: string) => `${Number(iso.slice(8))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
/** "January 2027", as the calendar names a month. */
const monthOf = (iso: string) => `${MONTH_NAMES[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
/** "Friday, 15 January 2027", as the calendar names a day. */
const longDay = (iso: string) => `${WEEKDAY_NAMES[weekday(iso)]}, ${Number(iso.slice(8))} ${MONTH_NAMES[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

/** Whether a picker is wholly on screen and on top: nothing covers its middle or (just inside) its corners. */
function placement(picker: Locator) {
  return picker.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const inView = r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight;
    const points = [
      [r.left + r.width / 2, r.top + r.height / 2],
      [r.left + 24, r.top + 24],
      [r.right - 24, r.top + 24],
      [r.left + 24, r.bottom - 24],
      [r.right - 24, r.bottom - 24],
    ] as const;
    return { inView, covered: points.some(([x, y]) => !el.contains(document.elementFromPoint(x, y))) };
  });
}
const SHOWN = { inView: true, covered: false };

/** How light a CSS colour is, from 0 (black) to 1 (white). */
const lightness = (css: string) => {
  const [r, g, b] = css.match(/[\d.]+/g)!.slice(0, 3).map(Number) as [number, number, number];
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
};

async function newFollowUp(page: Page) {
  await page.goto("/follow-ups");
  await page.getByRole("button", { name: "+ New follow-up" }).click();
  const dialog = page.getByRole("dialog", { name: "New follow-up" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test("the calendar: today and the chosen day, month and year views, the keyboard and typed dates", async ({ page }) => {
  await signIn(page, divya.email, divya.password);
  const dialog = await newFollowUp(page);
  const date = dialog.getByLabel("Date", { exact: true });
  const picker = page.getByRole("dialog", { name: "Choose a date" });
  const tomorrow = addDays(today(), 1);
  await expect(date).toHaveValue(fmt(tomorrow));
  await expect(date).toHaveAttribute("aria-expanded", "false");

  // It opens on the chosen day's month: weeks start on Monday, the chosen day is filled in, today is marked.
  await date.click();
  await expect(date).toHaveAttribute("aria-expanded", "true");
  await expect(picker.getByRole("grid", { name: monthOf(tomorrow) })).toBeVisible();
  await expect(picker.getByRole("gridcell", { selected: true })).toHaveText(String(Number(tomorrow.slice(8))));
  if (today().slice(0, 7) === tomorrow.slice(0, 7)) await expect(picker.locator('[aria-current="date"]')).toHaveAccessibleName(longDay(today()));
  await expect(picker.getByRole("grid").getByRole("row").first().getByRole("button").first()).toHaveAccessibleName(/^Monday, /);
  // Over the dialog it opened from, and nowhere cut off.
  expect(await placement(picker)).toEqual(SHOWN);

  // Month to month.
  const next = `${tomorrow.slice(0, 7)}-01`;
  await picker.getByRole("button", { name: "Next month" }).click();
  await expect(picker.getByRole("grid", { name: monthOf(addDays(next, 31)) })).toBeVisible();
  await picker.getByRole("button", { name: "Previous month" }).click();
  await expect(picker.getByRole("grid", { name: monthOf(next) })).toBeVisible();

  // The title opens the month view, and then the year view; picking a year, a month and a day fills the field.
  const year = Number(tomorrow.slice(0, 4));
  const target = `${year + 1}-01-15`;
  await picker.getByRole("button", { name: monthOf(next), exact: true }).click();
  await expect(picker.getByRole("group", { name: `Months of ${year}` }).getByRole("button")).toHaveCount(12);
  await expect(picker.getByRole("button", { name: monthOf(tomorrow), exact: true })).toHaveAttribute("aria-pressed", "true");
  await picker.getByRole("button", { name: String(year), exact: true }).click();
  const decade = year - (year % 12);
  await expect(picker.getByRole("group", { name: `Years ${decade} to ${decade + 11}` }).getByRole("button")).toHaveCount(12);
  if (year + 1 > decade + 11) await picker.getByRole("button", { name: "Later years" }).click();
  await picker.getByRole("button", { name: String(year + 1), exact: true }).click();
  await picker.getByRole("button", { name: `January ${year + 1}`, exact: true }).click();
  await expect(picker.getByRole("grid", { name: `January ${year + 1}` })).toBeVisible();
  await picker.getByRole("button", { name: longDay(target), exact: true }).click();
  await expect(picker).toBeHidden();
  await expect(date).toHaveValue(fmt(target));
  await expect(date).toHaveAttribute("aria-expanded", "false");

  // The keyboard: Down opens it on the chosen day; arrows move by a day or a week, Page Down by a month, Home to Monday.
  await date.press("ArrowDown");
  await expect(picker.getByRole("button", { name: longDay(target), exact: true })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  const moved = addDays(target, 8);
  await expect(picker.getByRole("button", { name: longDay(moved), exact: true })).toBeFocused();
  await page.keyboard.press("PageDown");
  const nextMonth = `${year + 1}-02-${moved.slice(8)}`;
  await expect(picker.getByRole("grid", { name: `February ${year + 1}` })).toBeVisible();
  await page.keyboard.press("Home");
  const monday = addDays(nextMonth, -((weekday(nextMonth) + 6) % 7));
  await expect(picker.getByRole("button", { name: longDay(monday), exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(picker).toBeHidden();
  await expect(date).toHaveValue(fmt(monday));
  await expect(date).toBeFocused();

  // Typed dates: day first, or the month by name; a year left out is this year. Something unreadable goes back.
  await date.fill(`5/3/${year + 1}`);
  await date.press("Tab");
  await expect(date).toHaveValue(fmt(`${year + 1}-03-05`));
  await date.fill("not a date");
  await date.press("Tab");
  await expect(date).toHaveValue(fmt(`${year + 1}-03-05`));
  await date.fill("7 March");
  await date.press("Tab");
  await expect(date).toHaveValue(fmt(`${today().slice(0, 4)}-03-07`));
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
});

test("the time picker: hour, minutes and am or pm, by pointer, keyboard or typing", async ({ page }) => {
  await signIn(page, divya.email, divya.password);
  const dialog = await newFollowUp(page);
  const time = dialog.getByLabel("Time", { exact: true });
  const picker = page.getByRole("dialog", { name: "Choose a time" });
  await expect(time).toHaveValue("11:00 am");

  await time.click();
  await expect(picker).toBeVisible();
  expect(await placement(picker)).toEqual(SHOWN);
  const hour = picker.getByRole("listbox", { name: "Hour" });
  const minutes = picker.getByRole("listbox", { name: "Minutes" });
  const period = picker.getByRole("listbox", { name: "am or pm" });
  await expect(hour.getByRole("option", { selected: true })).toHaveText("11");
  await expect(minutes.getByRole("option", { selected: true })).toHaveText("00");
  await expect(minutes.getByRole("option")).toHaveCount(12);
  await hour.getByRole("option", { name: "3", exact: true }).click();
  await minutes.getByRole("option", { name: "30", exact: true }).click();
  await period.getByRole("option", { name: "pm" }).click();
  await expect(time).toHaveValue("3:30 pm");
  await expect(picker).toContainText("3:30 pm");
  await picker.getByRole("button", { name: "Done" }).click();
  await expect(picker).toBeHidden();

  // Down opens it on the hour; Up and Down change a column, Left and Right move between them, Enter closes it.
  await time.press("ArrowDown");
  await expect(hour.getByRole("option", { name: "3", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(time).toHaveValue("4:30 pm");
  await page.keyboard.press("ArrowRight");
  await expect(minutes.getByRole("option", { name: "30", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(time).toHaveValue("4:25 pm");
  await page.keyboard.press("Enter");
  await expect(picker).toBeHidden();
  await expect(time).toBeFocused();

  // Typed: "0945" and "14:05" read as times; something unreadable goes back to the last time.
  for (const [typed, shown] of [["0945", "9:45 am"], ["14:05", "2:05 pm"], ["25:00", "2:05 pm"], ["6 pm", "6:00 pm"]]) {
    await time.fill(typed);
    await time.press("Tab");
    await expect(time).toHaveValue(shown);
  }

  // Escape closes the picker, and only then the dialog.
  await time.click();
  await expect(picker).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("dates out of range can't be picked: no future dates in Finance, no past ones for a cab", async ({ page }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password);
  const picker = page.getByRole("dialog", { name: "Choose a date" });
  const now = today();

  await page.goto("/finance?expense=1");
  const expense = page.getByRole("dialog", { name: "Add expense" });
  await expense.getByLabel("Date", { exact: true }).click();
  await expect(picker.getByRole("grid", { name: monthOf(now) })).toBeVisible();
  await expect(picker.getByRole("button", { name: "Next month" })).toBeDisabled();
  await expect(picker.getByRole("button", { name: longDay(now), exact: true })).toBeEnabled();
  if (addDays(now, 1).slice(0, 7) === now.slice(0, 7)) await expect(picker.getByRole("button", { name: longDay(addDays(now, 1)), exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(expense).toBeHidden();

  // Booking a cab: on the blue form, today onwards.
  await page.goto("/vehicles");
  const form = page.getByRole("region", { name: "Book a cab" });
  const date = form.getByLabel("Date", { exact: true });
  await date.click();
  await expect(picker).toBeVisible();
  expect(await placement(picker)).toEqual(SHOWN);
  await picker.getByRole("button", { name: "Today" }).click();
  await expect(date).toHaveValue(fmt(now));
  await date.click();
  await expect(picker.getByRole("button", { name: "Previous month" })).toBeDisabled();
  if (addDays(now, -1).slice(0, 7) === now.slice(0, 7)) await expect(picker.getByRole("button", { name: longDay(addDays(now, -1)), exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  await form.getByLabel("Time", { exact: true }).click();
  const clock = page.getByRole("dialog", { name: "Choose a time" });
  await expect(clock).toBeVisible();
  expect(await placement(clock)).toEqual(SHOWN);
  await page.keyboard.press("Escape");
  await expect(clock).toBeHidden();

  // In a drawer: over it, and Escape closes the picker before the drawer.
  await page.goto("/teams");
  await page.getByRole("button", { name: "Edit Karthik Iyer" }).click();
  const drawer = page.getByRole("dialog", { name: "Karthik Iyer" });
  await drawer.getByLabel("Date of joining").click();
  await expect(picker.getByRole("gridcell", { selected: true })).toBeVisible();
  expect(await placement(picker)).toEqual(SHOWN);
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(drawer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
});

test("on a phone and in dark mode the pickers fit the screen and follow the theme", async ({ page }) => {
  await signIn(page, divya.email, divya.password);
  const colours = (picker: Locator) =>
    picker.evaluate((el) => ({ card: getComputedStyle(el).backgroundColor, text: getComputedStyle(el).color }));

  // Light: a light card with dark figures.
  let dialog = await newFollowUp(page);
  await dialog.getByLabel("Date", { exact: true }).click();
  const calendar = page.getByRole("dialog", { name: "Choose a date" });
  const light = await colours(calendar);
  expect(lightness(light.card)).toBeGreaterThan(0.8);
  expect(lightness(light.text)).toBeLessThan(0.3);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  // Dark, and on a phone: a dark card with light figures, inside the screen.
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 390, height: 700 });
  dialog = await newFollowUp(page);
  await dialog.getByLabel("Date", { exact: true }).click();
  await expect(calendar).toBeVisible();
  const dark = await colours(calendar);
  expect(lightness(dark.card)).toBeLessThan(0.3);
  expect(lightness(dark.text)).toBeGreaterThan(0.7);
  expect(await placement(calendar)).toEqual(SHOWN);
  expect((await calendar.boundingBox())!.width).toBeLessThanOrEqual(390 - 16);
  await page.keyboard.press("Escape");

  await dialog.getByLabel("Time", { exact: true }).click();
  const clock = page.getByRole("dialog", { name: "Choose a time" });
  await expect(clock).toBeVisible();
  expect(await placement(clock)).toEqual(SHOWN);
  expect(lightness((await colours(clock)).card)).toBeLessThan(0.3);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});
