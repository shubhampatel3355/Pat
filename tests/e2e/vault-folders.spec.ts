import { expect, test, type Page } from "@playwright/test";
import { E2E } from "./accounts";
import { signIn, skipIntro } from "./helpers";

test.beforeEach(async ({ page, baseURL }) => skipIntro(page, baseURL!));

const text = (name: string, bytes: number) => ({ name, mimeType: "text/plain", buffer: Buffer.alloc(bytes, "a") });
const storageBar = (page: Page) => page.getByRole("progressbar", { name: "Storage used" });
const used = async (page: Page) => Number(await storageBar(page).getAttribute("aria-valuenow"));
const folderLink = (page: Page, name: string) => page.getByRole("list", { name: "Folders" }).getByRole("link", { name: new RegExp(`^${name}\\b`) });

async function newFolder(page: Page, name: string, owner?: string) {
  await page.getByRole("button", { name: "New folder" }).click();
  const dialog = page.getByRole("dialog", { name: "New folder" });
  await dialog.getByLabel("Folder name").fill(name);
  if (owner) await dialog.getByLabel("Whose documents").selectOption({ label: owner });
  await dialog.getByRole("button", { name: "Create folder" }).click();
}

test("folders in Contracts & Vault: make, rename, organise and delete them, and the storage bar keeps up", async ({ page }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password);
  await page.goto("/vault/client");
  const before = await used(page);

  await newFolder(page, "Leases");
  await expect(page.getByText("Folder “Leases” made")).toBeVisible();
  await folderLink(page, "Leases").click();
  await expect(page.getByRole("heading", { name: "Leases" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Folder path" }).getByRole("link", { name: "Client Documents" })).toBeVisible();
  await newFolder(page, "2026");
  await expect(folderLink(page, "2026")).toBeVisible();

  // Uploading into the folder: the storage bar takes it in at once, without reloading.
  await page.locator('input[type="file"][aria-label="Files to upload to Leases"]').setInputFiles([text("lease-2026.txt", 3000)]);
  await expect(page.getByRole("table", { name: "Leases files" }).getByText("lease-2026.txt")).toBeVisible();
  await expect(storageBar(page)).toHaveAttribute("aria-valuenow", String(before + 3000));

  // Rename the subfolder; a second folder of the same name in one place isn't allowed.
  await page.getByRole("button", { name: "More for 2026" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const rename = page.getByRole("dialog", { name: "Rename folder" });
  await rename.getByLabel("Folder name").fill("Signed 2026");
  await rename.getByRole("button", { name: "Rename" }).click();
  await expect(folderLink(page, "Signed 2026")).toBeVisible();
  await newFolder(page, "signed 2026");
  await expect(page.getByText("There's already a folder called “signed 2026” here")).toBeVisible();
  await page.getByRole("dialog", { name: "New folder" }).getByRole("button", { name: "Cancel" }).click();

  // Organise: the file goes into the subfolder.
  await page.getByRole("button", { name: "Move lease-2026.txt" }).click();
  const move = page.getByRole("dialog", { name: "Move lease-2026.txt" });
  await move.getByRole("radio", { name: /Signed 2026/ }).click();
  await move.getByRole("button", { name: "Move here" }).click();
  await expect(page.getByText("Moved lease-2026.txt to “Signed 2026”")).toBeVisible();
  await expect(page.getByRole("table", { name: "Leases files" }).getByText("lease-2026.txt")).toHaveCount(0);
  await folderLink(page, "Signed 2026").click();
  await expect(page.getByRole("table", { name: "Signed 2026 files" }).getByText("lease-2026.txt")).toBeVisible();

  // Deleting a folder takes what's in it, and frees the storage.
  await page.getByRole("navigation", { name: "Folder path" }).getByRole("link", { name: "Leases" }).click();
  await page.getByRole("button", { name: "More for Leases" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.getByRole("dialog", { name: "Delete Leases?" })).toContainText("1 folder and 1 file");
  await page.getByRole("button", { name: "Delete folder" }).click();
  await expect(page.getByText("Deleted “Leases” and its 1 file")).toBeVisible();
  await expect(page).toHaveURL(/\/vault\/client$/);
  await expect(folderLink(page, "Leases")).toHaveCount(0);
  await expect(storageBar(page)).toHaveAttribute("aria-valuenow", String(before));

  // Employee Documents: someone who files everyone's documents makes a folder for one person.
  await page.goto("/vault/employee");
  await newFolder(page, "HR letters", "Neha Sharma");
  await expect(folderLink(page, "HR letters")).toContainText("Neha Sharma");
});

test("each person has 2 GB: warnings near the limit, and no uploads past it, on the page and on the server", async ({ page }) => {
  await signIn(page, E2E.storageFull.email, E2E.storageFull.password);
  await page.goto("/vault");
  // All but 10 KB of 2 GB is used.
  const meter = page.getByRole("region", { name: "Your storage" });
  await expect(meter.getByRole("alert")).toContainText("You've used 99% of your 2 GB storage. Delete files you no longer need");
  await expect(meter).toContainText("10 KB");

  await page.goto("/vault/employee");
  await expect(page.getByText("Site survey photos (archive).zip")).toBeVisible();
  // Another employee's folders aren't hers to see.
  await expect(folderLink(page, "HR letters")).toHaveCount(0);

  // Too big for what's left: the page says so before sending it, and the server refuses it anyway.
  await page.locator('input[type="file"][aria-label="Files to upload to Employee Documents"]').setInputFiles([text("big.txt", 20_000)]);
  await expect(page.getByText("This file needs 20 KB, but only 10 KB of your 2 GB is free. Delete files you no longer need to free up space.")).toBeVisible();
  const origin = new URL(page.url()).origin;
  const refused = await page.request.post("/api/files", { headers: { origin }, multipart: { folder: "EMPLOYEE_DOCUMENTS", files: text("big.txt", 20_000) } });
  expect(refused.status()).toBe(400);
  expect(((await refused.json()) as { errors: string[] }).errors[0]).toMatch(/^big\.txt: This file needs 20 KB, but only 10 KB/);

  // Her own folder, and what fits.
  await newFolder(page, "Payslips");
  await folderLink(page, "Payslips").click();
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
  await page.getByRole("navigation", { name: "Folder path" }).getByRole("link", { name: "Employee Documents" }).click();
  await page.getByRole("button", { name: "Delete Site survey photos (archive).zip" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  // What's left is her other files: a few KB.
  await expect.poll(() => used(page)).toBeLessThan(100_000);
  await expect(page.getByRole("region", { name: "Your storage" }).getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Upload" })).toBeEnabled();
});
