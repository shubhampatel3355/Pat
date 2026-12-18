-- Folders become flat: each is made on the main Contracts & Vault page, beside the sections, and belongs to whoever
-- made it (seen by them and by people with "All employee documents", like Employee Documents). Folders no longer go
-- inside sections or inside each other. Files are kept:
--   * a folder at the top of Employee Documents becomes its owner's own folder, with its files;
--   * files in any other folder (inside Pat Michaels or Client Documents, or inside another folder) go back to the
--     top level of their section, and those folders go.
-- pm_app gets access through the default privileges set up in docs/DEPLOY.md step 4.

UPDATE "files" SET "vault_folder_id" = NULL
WHERE "vault_folder_id" IN (
  SELECT "id" FROM "vault_folders" WHERE "parent_id" IS NOT NULL OR "section" <> 'EMPLOYEE_DOCUMENTS' OR "owner_user_id" IS NULL
);
DELETE FROM "vault_folders" WHERE "parent_id" IS NOT NULL;
DELETE FROM "vault_folders" WHERE "section" <> 'EMPLOYEE_DOCUMENTS' OR "owner_user_id" IS NULL;

-- Files in someone's own folder belong to the folder, not to a section.
UPDATE "files" SET "folder_id" = NULL WHERE "vault_folder_id" IS NOT NULL;

-- DropForeignKey
ALTER TABLE "vault_folders" DROP CONSTRAINT "vault_folders_parent_id_fkey";

-- DropForeignKey
ALTER TABLE "vault_folders" DROP CONSTRAINT "vault_folders_owner_user_id_fkey";

-- DropIndex
DROP INDEX "vault_folders_section_parent_id_idx";

-- AlterTable
ALTER TABLE "vault_folders" DROP COLUMN "parent_id",
DROP COLUMN "section",
ALTER COLUMN "owner_user_id" SET NOT NULL;

-- AddForeignKey
ALTER TABLE "vault_folders" ADD CONSTRAINT "vault_folders_owner_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
