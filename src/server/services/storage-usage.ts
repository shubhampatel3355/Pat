import "server-only";
import { storageLevelReached, storageMessage, type StorageUsage } from "@/lib/storage-quota";
import { db, type Tx } from "../db";
import { env } from "../env";
import { logger } from "../logger";
import { notify } from "./notify";

/**
 * Each person's storage: the files they uploaded and haven't deleted (vault documents and invoice attachments), against
 * STORAGE_QUOTA_GB. Uploads past it are refused here, on the server, whatever the page or app sent.
 */

export const quotaBytes = () => Math.round(env().STORAGE_QUOTA_GB * 1e9);

export async function storageUsage(userId: string, client: Tx | typeof db = db): Promise<StorageUsage> {
  const sum = await client.file.aggregate({ where: { uploadedById: userId, deletedAt: null }, _sum: { sizeBytes: true } });
  return { usedBytes: sum._sum.sizeBytes ?? 0, quotaBytes: quotaBytes() };
}

/** One person's uploads at a time, inside a transaction: two at once can't both fit in the last of the space. */
export async function lockStorage(tx: Tx, userId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`storage:${userId}`}))`;
}

/** When an upload takes someone to 80%, 90% or full, the bell says so, once per level. */
export async function noteStorageLevel(userId: string, before: StorageUsage, after: StorageUsage): Promise<void> {
  if (!storageLevelReached(before, after)) return;
  const text = storageMessage(after);
  if (!text) return;
  try {
    await notify(db, [userId], { kind: "storage", text, href: "/vault" });
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "storage notification failed");
  }
}
