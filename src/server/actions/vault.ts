"use server";

import { z } from "zod";
import { ok } from "@/lib/action-result";
import { depthOf, descendantIds, folderNameProblem, heightOf, MAX_FOLDER_DEPTH, sameFolderName } from "@/lib/vault-tree";
import { writeAudit } from "../audit";
import { db, type Tx } from "../db";
import { can, has, type SessionUser } from "../policy";
import { storage } from "../storage";
import { canDeleteFile } from "../services/files";
import { canCreateVaultFolder, canManageVaultFolder, canSeeVaultFolder, findVaultFolder } from "../services/vault";
import { defineAction, UserError } from "./define";
import { refresh } from "./refresh";

/**
 * Folders in Contracts & Vault: anyone who may upload to a section may make folders in it; renaming, moving and deleting
 * one follows the rule for deleting files (their own, or anyone's with vault.delete_any). In Employee Documents a folder
 * holds one employee's documents, so files and folders only move between folders of the same person.
 */

const SECTIONS = ["PM_DOCUMENTS", "CLIENT_DOCUMENTS", "EMPLOYEE_DOCUMENTS"] as const;
const section = z.enum(SECTIONS);
const folderName = z.string().superRefine((value, ctx) => {
  const problem = folderNameProblem(value);
  if (problem) ctx.addIssue({ code: "custom", message: problem });
});

/** Coarse check: they can open a section of the vault (each folder and file is checked in the handler). */
const inVault = (user: SessionUser) => SECTIONS.some((key) => can(user, "view", { type: "vault", folder: key }));

type VaultFolderRow = NonNullable<Awaited<ReturnType<typeof findVaultFolder>>>;

/** The folder, if the viewer may see it; otherwise as if it weren't there. */
async function visibleFolder(user: SessionUser, id: string): Promise<VaultFolderRow> {
  const folder = await findVaultFolder(id);
  if (!folder || !canSeeVaultFolder(user, folder)) throw new UserError("That folder is no longer there");
  return folder;
}

async function managedFolder(user: SessionUser, id: string): Promise<VaultFolderRow> {
  const folder = await visibleFolder(user, id);
  if (!canManageVaultFolder(user, folder)) throw new UserError("Only whoever made this folder can change it");
  return folder;
}

const sectionFolders = (client: Tx | typeof db, key: (typeof SECTIONS)[number]) => client.vaultFolder.findMany({ where: { section: key }, select: { id: true, parentId: true, name: true, ownerUserId: true } });

/** Refuses a second folder of the same name in one place (in Employee Documents' top level, per person). */
async function assertNameFree(client: Tx | typeof db, at: { section: (typeof SECTIONS)[number]; parentId: string | null; ownerUserId: string | null }, name: string, except?: string) {
  const siblings = await client.vaultFolder.findMany({
    where: { section: at.section, parentId: at.parentId, ...(at.section === "EMPLOYEE_DOCUMENTS" ? { ownerUserId: at.ownerUserId } : {}), ...(except ? { id: { not: except } } : {}) },
    select: { name: true },
  });
  if (siblings.some((s) => sameFolderName(s.name, name))) throw new UserError(`There's already a folder called “${name.trim()}” here`, { name: "Choose another name" });
}

export const createVaultFolderAction = defineAction({
  schema: z.object({ section, parentId: z.uuid().nullable(), name: folderName, ownerUserId: z.uuid().nullable().optional() }),
  authorize: (user, input) => canCreateVaultFolder(user, input.section, null) || (input.section === "EMPLOYEE_DOCUMENTS" && canCreateVaultFolder(user, input.section, user.id)),
  handler: async ({ user, input, meta }) => {
    const name = input.name.trim();
    let ownerUserId: string | null = null;
    if (input.parentId) {
      const parent = await visibleFolder(user, input.parentId);
      if (parent.section !== input.section) throw new UserError("That folder is in another section");
      ownerUserId = parent.ownerUserId;
      if (depthOf(await sectionFolders(db, input.section), parent.id) >= MAX_FOLDER_DEPTH) throw new UserError(`Folders go at most ${MAX_FOLDER_DEPTH} levels deep`);
    } else if (input.section === "EMPLOYEE_DOCUMENTS") {
      // Their own documents, unless they may file anyone's.
      ownerUserId = has(user, "vault.employee_all") ? (input.ownerUserId ?? user.id) : user.id;
      const owner = await db.user.findFirst({ where: { id: ownerUserId, deletedAt: null }, select: { id: true } });
      if (!owner) throw new UserError("Choose whose documents the folder is for");
    }
    if (!canCreateVaultFolder(user, input.section, ownerUserId)) throw new UserError("You can't make folders here");
    const folder = await db.$transaction(async (tx) => {
      await assertNameFree(tx, { section: input.section, parentId: input.parentId, ownerUserId }, name);
      const created = await tx.vaultFolder.create({ data: { section: input.section, parentId: input.parentId, name, ownerUserId, createdById: user.id } });
      await writeAudit(tx, {
        actor: user,
        module: "Vault",
        action: "create",
        text: `${user.name} made the folder ${name}`,
        entityType: "VaultFolder",
        entityId: created.id,
        after: { name, section: input.section, parentId: input.parentId, ownerUserId },
        meta,
        visibility: ownerUserId ? "RESTRICTED" : "PRIVATE",
        subjectUserIds: ownerUserId ? [ownerUserId] : [],
      });
      return created;
    });
    refresh();
    return ok(`Folder “${name}” made`, { id: folder.id });
  },
});

export const renameVaultFolderAction = defineAction({
  schema: z.object({ id: z.uuid(), name: folderName }),
  authorize: inVault, // and against the folder in the handler
  handler: async ({ user, input, meta }) => {
    const folder = await managedFolder(user, input.id);
    const name = input.name.trim();
    if (name === folder.name) return ok();
    await db.$transaction(async (tx) => {
      await assertNameFree(tx, folder, name, folder.id);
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
        visibility: folder.ownerUserId ? "RESTRICTED" : "PRIVATE",
        subjectUserIds: folder.ownerUserId ? [folder.ownerUserId] : [],
      });
    });
    refresh();
    return ok(`Renamed to “${name}”`);
  },
});

/** Where a folder or file may go: the section's top level (null), or a folder of the same section (and person). */
async function destination(user: SessionUser, key: (typeof SECTIONS)[number], parentId: string | null) {
  if (!parentId) return null;
  const parent = await visibleFolder(user, parentId);
  if (parent.section !== key) throw new UserError("Folders and files stay in their section");
  return parent;
}

export const moveVaultFolderAction = defineAction({
  schema: z.object({ id: z.uuid(), parentId: z.uuid().nullable() }),
  authorize: inVault,
  handler: async ({ user, input, meta }) => {
    const folder = await managedFolder(user, input.id);
    if (folder.parentId === input.parentId) return ok();
    const parent = await destination(user, folder.section, input.parentId);
    if (parent && folder.section === "EMPLOYEE_DOCUMENTS" && parent.ownerUserId !== folder.ownerUserId) throw new UserError("A folder stays with the person whose documents it holds");
    await db.$transaction(async (tx) => {
      const all = await sectionFolders(tx, folder.section);
      if (parent && (parent.id === folder.id || descendantIds(all, folder.id).includes(parent.id))) throw new UserError("A folder can't go inside itself");
      if ((parent ? depthOf(all, parent.id) : 0) + 1 + heightOf(all, folder.id) > MAX_FOLDER_DEPTH) throw new UserError(`Folders go at most ${MAX_FOLDER_DEPTH} levels deep`);
      await assertNameFree(tx, { section: folder.section, parentId: input.parentId, ownerUserId: folder.ownerUserId }, folder.name, folder.id);
      await tx.vaultFolder.update({ where: { id: folder.id }, data: { parentId: input.parentId } });
      await writeAudit(tx, {
        actor: user,
        module: "Vault",
        action: "update",
        text: `${user.name} moved the folder ${folder.name} to ${parent ? parent.name : "the top level"}`,
        entityType: "VaultFolder",
        entityId: folder.id,
        before: { parentId: folder.parentId },
        after: { parentId: input.parentId },
        meta,
        visibility: folder.ownerUserId ? "RESTRICTED" : "PRIVATE",
        subjectUserIds: folder.ownerUserId ? [folder.ownerUserId] : [],
      });
    });
    refresh();
    return ok(`Moved “${folder.name}” to ${parent ? `“${parent.name}”` : "the top level"}`);
  },
});

export const deleteVaultFolderAction = defineAction({
  schema: z.object({ id: z.uuid() }),
  authorize: inVault,
  handler: async ({ user, input, meta }) => {
    const folder = await managedFolder(user, input.id);
    const inside = [folder.id, ...descendantIds(await sectionFolders(db, folder.section), folder.id)];
    const files = await db.file.findMany({
      where: { vaultFolderId: { in: inside }, deletedAt: null },
      include: { folder: { select: { key: true } }, uploadedBy: { select: { name: true } }, invoice: { select: { createdById: true, brokers: { select: { userId: true } } } } },
    });
    // Everything inside goes with it, so they must be able to delete every file in it.
    const kept = files.filter((f) => !canDeleteFile(user, f));
    if (kept.length) {
      const who = [...new Set(kept.map((f) => f.uploadedBy.name))].join(", ");
      throw new UserError(`“${folder.name}” holds ${kept.length} file${kept.length === 1 ? "" : "s"} you can't delete (uploaded by ${who}). Move or delete ${kept.length === 1 ? "it" : "them"} first.`);
    }
    const now = new Date();
    await db.$transaction(async (tx) => {
      if (files.length) await tx.file.updateMany({ where: { id: { in: files.map((f) => f.id) } }, data: { deletedAt: now } });
      // Its subfolders go with it (ON DELETE CASCADE); the files keep their row, marked deleted.
      await tx.vaultFolder.delete({ where: { id: folder.id } });
      await writeAudit(tx, {
        actor: user,
        module: "Vault",
        action: "delete",
        text: `${user.name} deleted the folder ${folder.name}${files.length ? ` and its ${files.length} file${files.length === 1 ? "" : "s"}` : ""}`,
        entityType: "VaultFolder",
        entityId: folder.id,
        before: { name: folder.name, section: folder.section, folders: inside.length, files: files.map((f) => f.name) },
        meta,
        visibility: folder.ownerUserId ? "RESTRICTED" : "PRIVATE",
        subjectUserIds: folder.ownerUserId ? [folder.ownerUserId] : [],
      });
    });
    // With bucket versioning on, each leaves a recoverable delete marker.
    for (const f of files) await storage().remove(f.storageKey).catch(() => {});
    refresh();
    return ok(`Deleted “${folder.name}”${files.length ? ` and its ${files.length} file${files.length === 1 ? "" : "s"}` : ""}`);
  },
});

export const moveVaultFilesAction = defineAction({
  schema: z.object({ ids: z.array(z.uuid()).min(1).max(200), section, vaultFolderId: z.uuid().nullable() }),
  authorize: inVault,
  handler: async ({ user, input, meta }) => {
    const parent = await destination(user, input.section, input.vaultFolderId);
    const files = await db.file.findMany({
      where: { id: { in: input.ids }, deletedAt: null },
      include: { folder: { select: { key: true } }, invoice: { select: { createdById: true, brokers: { select: { userId: true } } } } },
    });
    if (files.length !== input.ids.length) throw new UserError("Some of those files are no longer there");
    for (const f of files) {
      if (f.folder?.key !== input.section) throw new UserError("Files stay in their section");
      // Moving a file is managing it: the same rule as deleting it.
      if (!canDeleteFile(user, f)) throw new UserError(`You can't move ${f.name}`);
      if (parent && input.section === "EMPLOYEE_DOCUMENTS" && f.ownerUserId !== parent.ownerUserId) throw new UserError(`${f.name} belongs to someone else's documents than “${parent.name}”`);
    }
    const moving = files.filter((f) => f.vaultFolderId !== input.vaultFolderId);
    if (!moving.length) return ok();
    await db.$transaction(async (tx) => {
      await tx.file.updateMany({ where: { id: { in: moving.map((f) => f.id) } }, data: { vaultFolderId: input.vaultFolderId } });
      for (const f of moving) {
        await writeAudit(tx, {
          actor: user,
          module: "Vault",
          action: "update",
          text: `${user.name} moved ${f.name} to ${parent ? parent.name : "the top level"}`,
          entityType: "File",
          entityId: f.id,
          before: { vaultFolderId: f.vaultFolderId },
          after: { vaultFolderId: input.vaultFolderId },
          meta,
          visibility: f.ownerUserId ? "RESTRICTED" : "PRIVATE",
          subjectUserIds: f.ownerUserId ? [f.ownerUserId] : [],
        });
      }
    });
    refresh();
    const what = moving.length === 1 ? moving[0]!.name : `${moving.length} files`;
    return ok(`Moved ${what} to ${parent ? `“${parent.name}”` : "the top level"}`);
  },
});
