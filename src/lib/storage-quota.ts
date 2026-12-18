import { formatBytes } from "./upload-client";

/**
 * Each person's storage: what their uploads take up (vault documents and invoice attachments they uploaded and haven't
 * deleted) against their allowance, STORAGE_QUOTA_GB (2 GB unless set). Shared by the server, which enforces it, and
 * the browser, which shows it and checks a batch before uploading it.
 */
export interface StorageUsage {
  usedBytes: number;
  quotaBytes: number;
}

/** ok below 80%; high from 80%; critical from 90%; full when nothing more fits. */
export type StorageLevel = "ok" | "high" | "critical" | "full";

const RANK: Record<StorageLevel, number> = { ok: 0, high: 1, critical: 2, full: 3 };

export const storageFree = (u: StorageUsage) => Math.max(0, u.quotaBytes - u.usedBytes);

/** Share of the allowance used, 0–1. */
export const storageRatio = (u: StorageUsage) => (u.quotaBytes > 0 ? Math.min(1, u.usedBytes / u.quotaBytes) : 1);

export function storageLevel(u: StorageUsage): StorageLevel {
  if (storageFree(u) <= 0) return "full";
  const r = storageRatio(u);
  return r >= 0.9 ? "critical" : r >= 0.8 ? "high" : "ok";
}

/** "37%", "<1%" for a sliver, "100%" only when full (99.6% reads 99%). */
export function storagePercent(u: StorageUsage): string {
  if (storageLevel(u) === "full") return "100%";
  const pct = storageRatio(u) * 100;
  if (u.usedBytes > 0 && pct < 1) return "<1%";
  return `${Math.min(99, Math.floor(pct))}%`;
}

/** What the vault says at each level (and the notification when one is reached); null while there's room. */
export function storageMessage(u: StorageUsage): string | null {
  const quota = formatBytes(u.quotaBytes);
  switch (storageLevel(u)) {
    case "full":
      return `Your storage is full (${quota}). Delete files you no longer need to free up space before uploading more.`;
    case "critical":
      return `You've used ${storagePercent(u)} of your ${quota} storage. Delete files you no longer need before it fills up.`;
    case "high":
      return `You've used ${storagePercent(u)} of your ${quota} storage.`;
    default:
      return null;
  }
}

/** The warning level a change has just reached (once per level, as usage grows), or null. */
export function storageLevelReached(before: StorageUsage, after: StorageUsage): Exclude<StorageLevel, "ok"> | null {
  const level = storageLevel(after);
  return level !== "ok" && RANK[level] > RANK[storageLevel(before)] ? level : null;
}

/** Why a batch of uploads can't fit, or null when it does. */
export function noRoomFor(sizes: number[], u: StorageUsage): string | null {
  const need = sizes.reduce((a, s) => a + s, 0);
  const free = storageFree(u);
  if (need <= free) return null;
  if (free <= 0) return storageMessage({ ...u, usedBytes: u.quotaBytes });
  const what = sizes.length === 1 ? "This file needs" : "These files need";
  return `${what} ${formatBytes(need)}, but only ${formatBytes(free)} of your ${formatBytes(u.quotaBytes)} is free. Delete files you no longer need to free up space.`;
}
