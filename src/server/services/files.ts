import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { FolderKey } from "@/generated/prisma/enums";
import { writeAudit } from "../audit";
import { db } from "../db";
import { env } from "../env";
import { logger } from "../logger";
import { can, has, type SessionUser } from "../policy";
import type { RequestMeta } from "../request";
import { scanBuffer } from "../storage/clamav";
import { storage } from "../storage";
import { ALLOWED_DESCRIPTION, sniffFile } from "../storage/sniff";
import { noRoomFor } from "@/lib/storage-quota";
import { lockStorage, storageUsage } from "./storage-usage";

export interface FileDto {
  id: string;
  name: string;
  ext: string;
  sizeBytes: number;
  mime: string;
  uploadedAt: string;
  uploadedBy: string;
  ownerName: string | null;
  /** Employee Documents: whose documents it is. */
  ownerUserId: string | null;
  canDelete: boolean;
}

export class UploadError extends Error {}

interface FileAccessRow {
  folder: { key: FolderKey } | null;
  ownerUserId: string | null;
  uploadedById: string;
  invoiceId: string | null;
  vaultFolderId: string | null;
  invoice?: { createdById: string; brokers: { userId: string | null }[] } | null;
}

function invoiceResource(f: FileAccessRow) {
  return {
    type: "invoice" as const,
    createdById: f.invoice?.createdById,
    brokerUserIds: f.invoice?.brokers.flatMap((b) => (b.userId ? [b.userId] : [])),
  };
}

/**
 * Someone's own folder (made on the main Contracts & Vault page) is like Employee Documents: theirs, and seen by people
 * with "All employee documents". Its files are the folder owner's (`ownerUserId`).
 */
export const canSeeOwnFolder = (user: SessionUser, ownerUserId: string | null) => ownerUserId === user.id || has(user, "vault.employee_all");

// Invoice attachments are filed under Client Documents but follow the invoice permissions, not the folder's.
export function canViewFile(user: SessionUser, f: FileAccessRow): boolean {
  if (f.invoiceId) return can(user, "view", invoiceResource(f));
  if (f.folder) return can(user, "view", { type: "vault", folder: f.folder.key, ownerUserId: f.ownerUserId });
  if (f.vaultFolderId) return canSeeOwnFolder(user, f.ownerUserId);
  return user.role === "OWNER" || user.role === "ADMIN";
}

/** Deleting, and renaming, a file: whoever uploaded it, or anyone's with "Delete anyone's documents" (where they see it). */
export function canDeleteFile(user: SessionUser, f: FileAccessRow): boolean {
  if (f.invoiceId) return can(user, "create", invoiceResource(f));
  if (f.folder) return can(user, "delete", { type: "vault", folder: f.folder.key, ownerUserId: f.ownerUserId, uploadedById: f.uploadedById });
  if (f.vaultFolderId) return canSeeOwnFolder(user, f.ownerUserId) && (f.uploadedById === user.id || has(user, "vault.delete_any"));
  return user.role === "OWNER";
}

/** A live (not deleted) file with its folder, or null for an unknown or malformed id. */
export async function findFile(id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  return db.file.findFirst({
    where: { id, deletedAt: null },
    include: { folder: { select: { key: true, name: true } }, vaultFolder: { select: { name: true } }, invoice: { select: { createdById: true, brokers: { select: { userId: true } } } } },
  });
}

/**
 * Download: permission check, audit, then a 60-second presigned URL (never served from the app disk in production).
 * Null when the file doesn't exist or the user may not see it. The web redirects to the URL; the mobile app opens it.
 */
export async function fileDownloadUrl(user: SessionUser, id: string, meta: RequestMeta): Promise<{ url: string; name: string; mime: string } | null> {
  const file = await findFile(id);
  if (!file || !canViewFile(user, file)) return null;
  await writeAudit(db, {
    actor: user,
    module: file.invoiceId ? "Invoices" : "Vault",
    action: "download",
    text: `${user.name} downloaded ${file.name}`,
    entityType: "File",
    entityId: file.id,
    meta,
  });
  return { url: await storage().signedDownloadUrl(file.storageKey, file.name, 60), name: file.name, mime: file.mime };
}

interface SaveInput {
  user: SessionUser;
  meta: RequestMeta;
  file: File;
  folderKey: FolderKey | null;
  ownerUserId: string | null;
  invoiceId: string | null;
  /** Someone's own folder (checked by the caller), with `folderKey` null. */
  vaultFolder?: { id: string; name: string } | null;
}

/** A refusal for want of space, raised inside the transaction (the stored object is then removed). */
class NoRoomError extends Error {}

/**
 * Validates, scans and stores one upload within the uploader's storage, then records it (and an audit entry). The
 * room left is checked before the file is read, and again under a per-person lock as it is recorded.
 */
export async function saveUpload({ user, meta, file, folderKey, ownerUserId, invoiceId, vaultFolder = null }: SaveInput): Promise<FileDto> {
  const maxBytes = env().UPLOAD_MAX_MB * 1024 * 1024;
  if (file.size === 0) throw new UploadError(`${file.name} is empty`);
  if (file.size > maxBytes) throw new UploadError(`${file.name} is larger than ${env().UPLOAD_MAX_MB} MB`);
  const name = file.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").slice(0, 180) || "file";
  const noRoom = noRoomFor([file.size], await storageUsage(user.id));
  if (noRoom) throw new UploadError(`${name}: ${noRoom}`);
  const buf = Buffer.from(await file.arrayBuffer());

  const type = sniffFile(name, buf);
  if (!type) throw new UploadError(`${name}: only ${ALLOWED_DESCRIPTION} files are allowed`);

  let verdict;
  try {
    verdict = await scanBuffer(buf);
  } catch (err) {
    logger.error({ err: (err as Error).message }, "virus scan failed");
    throw new UploadError("The virus scanner is unavailable. Try again shortly.");
  }
  if (verdict.status === "INFECTED") {
    await writeAudit(db, { actor: user, module: "Vault", action: "create", text: `Blocked infected upload ${name} (${verdict.signature})`, meta });
    throw new UploadError(`${name} was blocked by the virus scanner`);
  }

  const folder = folderKey ? await db.folder.findUnique({ where: { key: folderKey } }) : null;
  if (folderKey && !folder) throw new UploadError("Unknown folder");

  const sha256 = createHash("sha256").update(buf).digest("hex");
  const prefix = folderKey ? folderKey.toLowerCase().replace(/_/g, "-") : vaultFolder ? "own-folders" : "attachments";
  const storageKey = `${prefix}/${new Date().toISOString().slice(0, 7)}/${randomUUID()}.${type.ext}`;
  await storage().put(storageKey, buf, type.mime);

  let row;
  try {
    row = await db.$transaction(async (tx) => {
      await lockStorage(tx, user.id);
      const full = noRoomFor([buf.length], await storageUsage(user.id, tx));
      if (full) throw new NoRoomError(`${name}: ${full}`);
      const created = await tx.file.create({
        data: {
          folderId: folder?.id ?? null,
          vaultFolderId: vaultFolder?.id ?? null,
          name,
          storageKey,
          sizeBytes: buf.length,
          mime: type.mime,
          sha256,
          ownerUserId,
          invoiceId,
          uploadedById: user.id,
          scanStatus: verdict.status,
        },
        include: {
          uploadedBy: { select: { name: true } },
          owner: { select: { name: true } },
          folder: { select: { key: true } },
          invoice: { select: { createdById: true, brokers: { select: { userId: true } } } },
        },
      });
      const where = folder?.name ?? vaultFolder?.name;
      await writeAudit(tx, {
        actor: user,
        module: invoiceId ? "Invoices" : "Vault",
        action: "create",
        text: `${user.name} uploaded ${name}${where ? ` to ${where}` : ""}`,
        entityType: "File",
        entityId: created.id,
        after: { name, sizeBytes: buf.length, mime: type.mime, folder: folderKey, vaultFolderId: vaultFolder?.id ?? null, ownerUserId, invoiceId },
        meta,
        visibility: ownerUserId ? "RESTRICTED" : "PRIVATE",
        subjectUserIds: ownerUserId ? [ownerUserId] : [],
      });
      return created;
    });
  } catch (err) {
    // Nothing points at the stored object any more.
    await storage()
      .remove(storageKey)
      .catch(() => {});
    if (err instanceof NoRoomError) throw new UploadError(err.message);
    throw err;
  }

  return toFileDto(user, row);
}

export function toFileDto(
  user: SessionUser,
  f: {
    id: string;
    name: string;
    sizeBytes: number;
    mime: string;
    createdAt: Date;
    ownerUserId: string | null;
    uploadedById: string;
    invoiceId: string | null;
    vaultFolderId: string | null;
    invoice?: { createdById: string; brokers: { userId: string | null }[] } | null;
    uploadedBy: { name: string };
    owner: { name: string } | null;
    folder: { key: FolderKey } | null;
  },
): FileDto {
  return {
    id: f.id,
    name: f.name,
    ext: (f.name.split(".").pop() ?? "FILE").slice(0, 4).toUpperCase(),
    sizeBytes: f.sizeBytes,
    mime: f.mime,
    uploadedAt: f.createdAt.toISOString(),
    uploadedBy: f.uploadedBy.name,
    ownerName: f.owner?.name ?? null,
    ownerUserId: f.ownerUserId,
    canDelete: canDeleteFile(user, f),
  };
}
