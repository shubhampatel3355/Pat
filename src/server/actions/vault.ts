"use server";

import { z } from "zod";
import { ok } from "@/lib/action-result";
import { folderNameProblem, renamedFile, sameFolderName } from "@/lib/vault-names";
import { writeAudit } from "../audit";
import { db } from "../db";
import { can, type SessionUser } from "../policy";
import { storage } from "../storage";
import { canDeleteFile, canSeeOwnFolder, canViewFile, findFile } from "../services/files";
import { canManageVaultFolder, findVaultFolder } from "../services/vault";
import { defineAction, UserError } from "./define";
import { refresh } from "./refresh";

/**
 * Contracts & Vault. Everyone can make folders on the main page, beside the sections: a folder is theirs (people with
 * "All employee documents" see it too), and folders don't go inside one another. Renaming or deleting a folder is for
 * its owner, or anyone with "Delete anyone's documents"; renaming a file follows the rule for deleting it.
 */

const SECTIONS = ["PM_DOCUMENTS", "CLIENT_DOCUMENTS", "EMPLOYEE_DOCUMENTS"] as const;

/** Coarse check: they can open the vault (each folder and file is checked in the handler). */
const inVault = (user: SessionUser) => SECTIONS.some((key) => can(user, "view", { type: "vault", folder: key }));

const folderName = z.string().superRefine((value, ctx) => {
  const problem = folderNameProblem(value);
  if (problem) ctx.addIssue({ code: "custom", message: problem });
});

/** One person's folders have different names (whatever the case). */
async function assertNameFree(ownerUserId: string, name: string, except?: string) {
  const mine = await db.vaultFolder.findMany({ where: { ownerUserId, ...(except ? { id: { not: except } } : {}) }, select: { name: true } });
  if (mine.some((f) => sameFolderName(f.name, name))) throw new UserError(`There's already a folder called “${name.trim()}”`, { name: "Choose another name" });
}

async function managedFolder(user: SessionUser, id: string) {
  const folder = await findVaultFolder(id);
  if (!folder || !canSeeOwnFolder(user, folder.ownerUserId)) throw new UserError("That folder is no longer there");
  if (!canManageVaultFolder(user, folder)) throw new UserError(`Only ${folder.owner.name} can change this folder`);
  return folder;
}

const auditFor = (ownerUserId: string) => ({ visibility: "RESTRICTED" as const, subjectUserIds: [ownerUserId] });

export const createVaultFolderAction = defineAction({
  schema: z.object({ name: folderName }),
  authorize: inVault,
  handler: async ({ user, input, meta }) => {
    const name = input.name.trim();
    await assertNameFree(user.id, name);
    const folder = await db.$transaction(async (tx) => {
      const created = await tx.vaultFolder.create({ data: { name, ownerUserId: user.id, createdById: user.id } });
      await writeAudit(tx, { actor: user, module: "Vault", action: "create", text: `${user.name} made the folder ${name}`, entityType: "VaultFolder", entityId: created.id, after: { name }, meta, ...auditFor(user.id) });
      return created;
    });
    refresh();
    return ok(`Folder “${name}” created`, { id: folder.id });
  },
});

export const renameVaultFolderAction = defineAction({
  schema: z.object({ id: z.uuid(), name: folderName }),
  authorize: inVault,
  handler: async ({ user, input, meta }) => {
    const folder = await managedFolder(user, input.id);
    const name = input.name.trim();
    if (name === folder.name) return ok();
    await assertNameFree(folder.ownerUserId, name, folder.id);
    await db.$transaction(async (tx) => {
      await tx.vaultFolder.update({ where: { id: folder.id }, data: { name } });
      await writeAudit(tx, {
        actor: user,
        module: "Vault",
        action: "update",
        text: `${user.name} renamed the folder ${folder.name} to ${name}`,
        entityType: "VaultFolder",
        entityId: folder.id,
        before: { name: folder.name },
        after: { name },
        meta,
        ...auditFor(folder.ownerUserId),
      });
    });
    refresh();
    return ok(`Renamed to “${name}”`);
  },
});

export const deleteVaultFolderAction = defineAction({
  schema: z.object({ id: z.uuid() }),
  authorize: inVault,
  handler: async ({ user, input, meta }) => {
    const folder = await managedFolder(user, input.id);
    const files = await db.file.findMany({ where: { vaultFolderId: folder.id, deletedAt: null }, include: { folder: { select: { key: true } }, uploadedBy: { select: { name: true } } } });
    // Its files go with it, so they must be able to delete every one.
    const kept = files.filter((f) => !canDeleteFile(user, f));
    if (kept.length) {
      const who = [...new Set(kept.map((f) => f.uploadedBy.name))].join(", ");
      throw new UserError(`“${folder.name}” holds ${kept.length} file${kept.length === 1 ? "" : "s"} you can't delete (uploaded by ${who})`);
    }
    await db.$transaction(async (tx) => {
      if (files.length) await tx.file.updateMany({ where: { id: { in: files.map((f) => f.id) } }, data: { deletedAt: new Date() } });
      await tx.vaultFolder.delete({ where: { id: folder.id } });
      await writeAudit(tx, {
        actor: user,
        module: "Vault",
        action: "delete",
        text: `${user.name} deleted the folder ${folder.name}${files.length ? ` and its ${files.length} file${files.length === 1 ? "" : "s"}` : ""}`,
        entityType: "VaultFolder",
        entityId: folder.id,
        before: { name: folder.name, files: files.map((f) => f.name) },
        meta,
        ...auditFor(folder.ownerUserId),
      });
    });
    // With bucket versioning on, each leaves a recoverable delete marker.
    for (const f of files) await storage().remove(f.storageKey).catch(() => {});
    refresh();
    return ok(`Deleted “${folder.name}”${files.length ? ` and its ${files.length} file${files.length === 1 ? "" : "s"}` : ""}`);
  },
});

/** Renames a file in a section or someone's folder, keeping its extension; who may follows who may delete it. */
export const renameFileAction = defineAction({
  schema: z.object({ id: z.uuid(), name: z.string().max(400) }),
  authorize: inVault,
  handler: async ({ user, input, meta }) => {
    const file = await findFile(input.id);
    if (!file || !canViewFile(user, file)) throw new UserError("That file is no longer there");
    if (!canDeleteFile(user, file)) throw new UserError("Only whoever uploaded this file can rename it");
    const next = renamedFile(file.name, input.name);
    if ("problem" in next) throw new UserError(next.problem, { name: next.problem });
    if (next.name === file.name) return ok();
    await db.$transaction(async (tx) => {
      await tx.file.update({ where: { id: file.id }, data: { name: next.name } });
      await writeAudit(tx, {
        actor: user,
        module: file.invoiceId ? "Invoices" : "Vault",
        action: "update",
        text: `${user.name} renamed ${file.name} to ${next.name}`,
        entityType: "File",
        entityId: file.id,
        before: { name: file.name },
        after: { name: next.name },
        meta,
        visibility: file.ownerUserId ? "RESTRICTED" : "PRIVATE",
        subjectUserIds: file.ownerUserId ? [file.ownerUserId] : [],
      });
    });
    refresh();
    return ok(`Renamed to “${next.name}”`);
  },
});
