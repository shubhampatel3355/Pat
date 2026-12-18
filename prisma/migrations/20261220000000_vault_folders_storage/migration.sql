-- Folders inside the vault's sections, and the index for each person's storage used (2 GB each by default,
-- STORAGE_QUOTA_GB). Only adds: existing files stay where they are, at their section's top level.
-- pm_app gets access through the default privileges set up in docs/DEPLOY.md step 4.

-- AlterTable
ALTER TABLE "files" ADD COLUMN     "vault_folder_id" UUID;

-- CreateTable
CREATE TABLE "vault_folders" (
    "id" UUID NOT NULL,
    "section" "FolderKey" NOT NULL,
    "parent_id" UUID,
    "name" TEXT NOT NULL,
    "owner_user_id" UUID,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "vault_folders_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "vault_folders_section_parent_id_idx" ON "vault_folders"("section", "parent_id");

-- CreateIndex
CREATE INDEX "vault_folders_owner_user_id_idx" ON "vault_folders"("owner_user_id");

-- CreateIndex
CREATE INDEX "files_vault_folder_id_idx" ON "files"("vault_folder_id");

-- CreateIndex
CREATE INDEX "files_uploaded_by_id_deleted_at_idx" ON "files"("uploaded_by_id", "deleted_at");

-- AddForeignKey
ALTER TABLE "files" ADD CONSTRAINT "files_vault_folder_id_fkey" FOREIGN KEY ("vault_folder_id") REFERENCES "vault_folders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vault_folders" ADD CONSTRAINT "vault_folders_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "vault_folders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vault_folders" ADD CONSTRAINT "vault_folders_owner_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vault_folders" ADD CONSTRAINT "vault_folders_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

