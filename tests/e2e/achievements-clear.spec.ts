import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { E2E } from "./accounts";
import { signIn, skipIntro } from "./helpers";

test.beforeEach(async ({ page, baseURL }) => skipIntro(page, baseURL!));

const hero = (page: Page) => page.getByRole("button", { name: /^Achievements/ });

/** A deal Divya closed just now, the way "Payment Collected" records one (src/server/services/wip-effects.ts). */
async function recordAchievement(title: string) {
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    await db.query(
      `INSERT INTO achievements (id, kind, user_id, title, meta, value_paise, created_at)
       SELECT gen_random_uuid(), 'DEAL_CLOSED', u.id, $1, 'E2E test deal', 50000000, now()
       FROM users u WHERE u.email = 'divya@patmichaels.in'`,
      [title],
    );
  } finally {
    await db.end();
  }
}

// Divya's deals show for her and for her partner, Arjun.
const divya = { email: "divya@patmichaels.in", password: E2E.employee.password };

test("Clear all takes achievements out of the pop-ups for good, for that person only; new ones still appear", async ({ page, browser, baseURL }) => {
  await recordAchievement("Divya Nair closed E2E Plaza");
  // Signing in pops the celebration; the sign-in helper closes it with "Keep going" (seen, not cleared).
  await signIn(page, E2E.partner.email, E2E.partner.password);
  await page.goto("/dashboard");
  await expect(hero(page)).toContainText(/\d+ this month/);
  await hero(page).click();
  const popup = page.getByRole("dialog", { name: "Achievements" });
  await expect(popup).toContainText("Divya Nair closed E2E Plaza");
  await popup.getByRole("button", { name: "Clear all achievements" }).click();
  await expect(page.getByText("Achievements cleared")).toBeVisible();
  await expect(popup).toHaveCount(0);
  await expect(hero(page)).toContainText("Nothing new");

  // Cleared for good: after a reload the list has nothing new, and Clear all has nothing to clear.
  await page.reload();
  await expect(hero(page)).toContainText("Nothing new");
  await hero(page).click();
  await expect(popup).toContainText("No new achievements");
  await expect(popup).not.toContainText("E2E Plaza");
  await expect(popup.getByRole("button", { name: "Clear all achievements" })).toHaveCount(0);
  await popup.getByRole("button", { name: "Keep going" }).click();

  // Only for him: Divya still sees her own.
  const other = await browser.newContext({ baseURL });
  const her = await other.newPage();
  await skipIntro(her, baseURL!);
  await signIn(her, divya.email, divya.password);
  await her.goto("/dashboard");
  await expect(hero(her)).toContainText(/\d+ this month/);
  await other.close();

  // A new achievement pops up again, on its own, and the celebration's Clear all clears it too.
  await recordAchievement("Divya Nair closed E2E Towers");
  await page.reload();
  const celebration = page.getByRole("dialog", { name: "Achievements" });
  await expect(celebration).toContainText("Divya Nair closed E2E Towers");
  await expect(celebration).not.toContainText("E2E Plaza");
  await expect(hero(page)).toContainText("1 this month");
  await celebration.getByRole("button", { name: "Clear all achievements" }).click();
  await expect(page.getByText("Achievements cleared")).toBeVisible();
  await expect(hero(page)).toContainText("Nothing new");
  await page.reload();
  await expect(page.getByRole("dialog", { name: "Achievements" })).toHaveCount(0);
  await expect(hero(page)).toContainText("Nothing new");
});
