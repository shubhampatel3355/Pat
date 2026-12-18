import { expect, test, type Page } from "@playwright/test";
import { E2E } from "./accounts";
import { signIn, skipIntro } from "./helpers";

test.beforeEach(async ({ page, baseURL }) => skipIntro(page, baseURL!));

const text = (name: string, bytes: number) => ({ name, mimeType: "text/plain", buffer: Buffer.alloc(bytes, "a") });
const storageBar = (page: Page) => page.getByRole("progressbar", { name: "Storage used" });
const used = async (page: Page) => Number(await storageBar(page).getAttribute("aria-valuenow"));
const card = (page: Page, name: string) => page.getByRole("list", { name: "Folders" }).getByRole("link", { name: new RegExp(`\\b${name}\\b`) });

async function createFolder(page: Page, name: string) {
  // The last dialog has finished closing (its own "Create folder" button goes with it).
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Create folder" }).click();
  const dialog = page.getByRole("dialog", { name: "Create folder" });
  await dialog.getByLabel("Folder name").fill(name);
  await dialog.getByRole("button", { name: "Create folder" }).click();
}

test("folders beside the sections on Contracts & Vault: create, fill, rename and delete them, and the storage bar keeps up", async ({ page }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password);
  await page.goto("/vault");
  const before = await used(page);

  await createFolder(page, "Leases");
  await expect(page.getByText("Folder “Leases” created")).toBeVisible();
  await expect(card(page, "Leases")).toContainText("0 files");
  await createFolder(page, "Board papers");
  await expect(card(page, "Board papers")).toBeVisible();
  // One name per person.
  await createFolder(page, "leases");
  await expect(page.getByText("There's already a folder called “leases”")).toBeVisible();
  await page.getByRole("dialog", { name: "Create folder" }).getByRole("button", { name: "Cancel" }).click();

  // Inside a folder: files only, no folders.
  await card(page, "Leases").click();
  await expect(page.getByRole("heading", { name: "Leases" })).toBeVisible();
  await expect(page.getByRole("button", { name: /folder/i })).toHaveCount(0);
  await page.locator('input[type="file"][aria-label="Files to upload to Leases"]').setInputFiles([text("lease-2026.txt", 3000)]);
  await expect(page.getByRole("table", { name: "Leases files" }).getByText("lease-2026.txt")).toBeVisible();
  await expect(storageBar(page)).toHaveAttribute("aria-valuenow", String(before + 3000));

  // Renaming a file keeps its type.
  await page.getByRole("button", { name: "Rename lease-2026.txt" }).click();
  const rename = page.getByRole("dialog", { name: "Rename file" });
  await expect(rename).toContainText(".txt");
  await rename.getByLabel("File name").fill("Prestige lease");
  await rename.getByRole("button", { name: "Rename" }).click();
  await expect(page.getByRole("table", { name: "Leases files" }).getByText("Prestige lease.txt")).toBeVisible();

  // The card shows what's in it.
  await page.getByRole("link", { name: "‹ Contracts & Vault" }).click();
  await expect(card(page, "Leases")).toContainText("1 file");
  await expect(card(page, "Leases")).toContainText("3 KB");
  await expect(card(page, "Leases")).toContainText("Updated");

  await page.getByRole("button", { name: "More for Leases" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const renameFolder = page.getByRole("dialog", { name: "Rename folder" });
  await renameFolder.getByLabel("Folder name").fill("Lease agreements");
  await renameFolder.getByRole("button", { name: "Rename" }).click();
  await expect(card(page, "Lease agreements")).toBeVisible();

  // Deleting a folder takes its files, and frees the storage.
  await page.getByRole("button", { name: "More for Lease agreements" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.getByRole("dialog", { name: "Delete Lease agreements?" })).toContainText("1 file");
  await page.getByRole("button", { name: "Delete folder" }).click();
  await expect(page.getByText("Deleted “Lease agreements” and its 1 file")).toBeVisible();
  await expect(card(page, "Lease agreements")).toHaveCount(0);
  await expect(storageBar(page)).toHaveAttribute("aria-valuenow", String(before));
});

test("each person has 2 GB: warnings near the limit, and no uploads past it, on the page and on the server", async ({ page }) => {
  await signIn(page, E2E.storageFull.email, E2E.storageFull.password);
  await page.goto("/vault");
  // All but 10 KB of 2 GB is used.
  const meter = page.getByRole("region", { name: "Your storage" });
  await expect(meter.getByRole("alert")).toContainText("You've used 99% of your 2 GB storage. Delete files you no longer need");
  await expect(meter).toContainText("10 KB");
  // An admin's folders aren't hers to see.
  await expect(card(page, "Board papers")).toHaveCount(0);

  await page.goto("/vault/employee");
  await expect(page.getByText("Site survey photos (archive).zip")).toBeVisible();
  // Too big for what's left: the page says so before sending it, and the server refuses it anyway.
  await page.locator('input[type="file"][aria-label="Files to upload to Employee Documents"]').setInputFiles([text("big.txt", 20_000)]);
  await expect(page.getByText("This file needs 20 KB, but only 10 KB of your 2 GB is free. Delete files you no longer need to free up space.")).toBeVisible();
  const origin = new URL(page.url()).origin;
  const refused = await page.request.post("/api/files", { headers: { origin }, multipart: { folder: "EMPLOYEE_DOCUMENTS", files: text("big.txt", 20_000) } });
  expect(refused.status()).toBe(400);
  expect(((await refused.json()) as { errors: string[] }).errors[0]).toMatch(/^big\.txt: This file needs 20 KB, but only 10 KB/);

  // Her own folder, and what fits.
  await page.goto("/vault");
  await createFolder(page, "Payslips");
  await card(page, "Payslips").click();
  await page.locator('input[type="file"][aria-label="Files to upload to Payslips"]').setInputFiles([text("november.txt", 4000)]);
  await expect(page.getByRole("table", { name: "Payslips files" }).getByText("november.txt")).toBeVisible();
  await page.locator('input[type="file"][aria-label="Files to upload to Payslips"]').setInputFiles([text("december.txt", 6000)]);
  await expect(page.getByRole("table", { name: "Payslips files" }).getByText("december.txt")).toBeVisible();

  // Now full: no more uploads.
  await expect(page.getByRole("region", { name: "Your storage" }).getByRole("alert")).toContainText("Your storage is full (2 GB)");
  await expect(page.getByRole("button", { name: "Upload" })).toBeDisabled();
  const full = await page.request.post("/api/files", { headers: { origin }, multipart: { folder: "EMPLOYEE_DOCUMENTS", files: text("one-more.txt", 10) } });
  expect(full.status()).toBe(413);
  expect(((await full.json()) as { error: string }).error).toMatch(/^Your storage is full/);

  // Deleting frees the space at once.
  await page.goto("/vault/employee");
  await page.getByRole("button", { name: "Delete Site survey photos (archive).zip" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  // What's left is her other files: a few KB.
  await expect.poll(() => used(page)).toBeLessThan(100_000);
  await expect(page.getByRole("region", { name: "Your storage" }).getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Upload" })).toBeEnabled();
});

test("someone who sees everyone's documents sees each person's folders, marked as theirs", async ({ page }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password);
  await page.goto("/vault");
  await expect(card(page, "Payslips")).toContainText("Sana Khan");
  await expect(card(page, "Payslips")).toContainText("2 files");
});
