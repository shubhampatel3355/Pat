import { expect, test, type Page } from "@playwright/test";
import { E2E } from "./accounts";
import { signIn, skipIntro } from "./helpers";

test.beforeEach(async ({ page, baseURL }) => skipIntro(page, baseURL!));

// tests/e2e/prepare-db.ts removes tasks named "E2E …" before every run.
const TITLE = "E2E reminder task";
// An employee no other spec signs in as, so these sign-ins don't count towards anyone else's sign-in limit.
const rahul = { email: "rahul@patmichaels.in", password: E2E.employee.password };

/** How the week's day cards sit: how many share the first row, and whether the page scrolls sideways. */
function weekLayout(page: Page) {
  return page.getByRole("list", { name: "Follow-ups this week" }).evaluate((list) => {
    const tops = Array.from(list.children).map((c) => Math.round(c.getBoundingClientRect().top));
    const doc = document.scrollingElement!;
    return { days: tops.length, firstRow: tops.filter((t) => t === tops[0]).length, sideways: doc.scrollWidth > doc.clientWidth };
  });
}

test("the week fits a laptop, a tablet and a phone, and today is outlined by its own card", async ({ page }) => {
  await signIn(page, rahul.email, rahul.password);
  await page.goto("/follow-ups");
  await page.getByRole("tab", { name: "Week" }).click();
  const week = page.getByRole("list", { name: "Follow-ups this week" });
  await expect(week.getByRole("listitem")).toHaveCount(7);
  const today = week.locator('[aria-current="date"]');
  await expect(today).toHaveCount(1);
  await expect(today).toContainText(/^Today \d+/);
  // A border, not a ring drawn outside the card, so nothing around it can cut it off.
  const outline = await today.evaluate((el) => ({ ring: getComputedStyle(el).boxShadow, border: getComputedStyle(el).borderTopColor }));
  expect(outline.ring).toBe("none");
  expect(outline.border).not.toBe("rgba(0, 0, 0, 0)");

  for (const [width, height, perRow] of [
    [1440, 900, 7],
    [900, 1000, 4],
    [390, 844, 1],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => weekLayout(page)).toEqual({ days: 7, firstRow: perRow, sideways: false });
  }
});

test("a task reminds in the app or by email, with no WhatsApp option, and on a phone its title and buttons stay in view", async ({ page }) => {
  await signIn(page, rahul.email, rahul.password);
  await page.setViewportSize({ width: 390, height: 700 });
  await page.goto("/follow-ups?new=task");
  const dialog = page.getByRole("dialog", { name: "New task" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("switch")).toHaveText(["In-app", "Email"]);
  await expect(dialog.getByText("WhatsApp")).toHaveCount(0);

  // The due date and time sit side by side (within a pixel: the dialog may still be scaling in).
  const date = await dialog.getByLabel("Due date").boundingBox();
  const time = await dialog.getByLabel("Due time").boundingBox();
  expect(Math.abs(date!.y - time!.y)).toBeLessThan(2);
  expect(date!.x + date!.width).toBeLessThanOrEqual(time!.x);

  await dialog.getByPlaceholder("e.g. Send cost sheet to Vikram").fill(TITLE);
  const email = dialog.getByRole("switch", { name: "Email" });
  await email.scrollIntoViewIfNeeded();
  await email.click();
  await expect(email).toHaveAttribute("aria-checked", "true");
  // At the bottom of the form, the title and the actions haven't scrolled away.
  await expect(dialog.getByRole("heading", { name: "New task" })).toBeInViewport();
  await expect(dialog.getByRole("button", { name: "Create task" })).toBeInViewport();
  await dialog.getByRole("button", { name: "Create task" }).click();
  await expect(dialog).toHaveCount(0);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('[id^="task-"]').filter({ hasText: TITLE }).click();
  const drawer = page.getByRole("dialog", { name: TITLE });
  await expect(drawer.getByRole("switch")).toHaveText(["In-app", "Email"]);
  await expect(drawer.getByRole("switch", { name: "In-app" })).toHaveAttribute("aria-checked", "true");
  await expect(drawer.getByRole("switch", { name: "Email" })).toHaveAttribute("aria-checked", "true");
  await expect(drawer.getByText("WhatsApp")).toHaveCount(0);
});
