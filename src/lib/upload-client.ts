import type { FolderKey } from "@/generated/prisma/enums";
import type { StorageUsage } from "./storage-quota";

interface UploadedFile {
  id: string;
  name: string;
  ext: string;
  sizeBytes: number;
  uploadedAt: string;
  uploadedBy: string;
  ownerName: string | null;
  canDelete: boolean;
}

/** File-picker filter mirroring the server allow-list in src/server/storage/sniff.ts. */
export const UPLOAD_ACCEPT = ".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip,.csv,.txt";
export const UPLOAD_TYPES_LABEL = "PDF, images, Word, Excel, PowerPoint, ZIP, CSV or TXT";

/** One toast for a batch: success, or the problems (with how many still went through). */
export function uploadSummary(res: { files: UploadedFile[]; errors: string[] }, where: string): { message: string; tone: "info" | "error" } | null {
  const done = res.files.length ? `${res.files.length} file${res.files.length === 1 ? "" : "s"} uploaded to ${where}` : "";
  if (!res.errors.length) return done ? { message: done, tone: "info" } : null;
  return { message: [done, ...res.errors].filter(Boolean).join(" · "), tone: "error" };
}

/** The browser event that carries the signed-in person's storage after an upload or delete (the shell keeps it). */
export const STORAGE_EVENT = "pm:storage";

function announceStorage(storage: StorageUsage | undefined) {
  if (storage && typeof window !== "undefined") window.dispatchEvent(new CustomEvent<StorageUsage>(STORAGE_EVENT, { detail: storage }));
}

/**
 * POST files to /api/files (validated, scanned and stored server-side, within the person's storage). `vaultFolderId`
 * puts them in a vault folder; the storage they then take up is announced to the page.
 */
export async function uploadFiles(
  files: File[],
  target: { folder?: FolderKey; ownerUserId?: string; invoiceId?: string; vaultFolderId?: string },
): Promise<{ files: UploadedFile[]; errors: string[]; storage?: StorageUsage }> {
  if (!files.length) return { files: [], errors: [] };
  const body = new FormData();
  for (const f of files) body.append("files", f);
  if (target.folder) body.append("folder", target.folder);
  if (target.ownerUserId) body.append("ownerUserId", target.ownerUserId);
  if (target.invoiceId) body.append("invoiceId", target.invoiceId);
  if (target.vaultFolderId) body.append("vaultFolderId", target.vaultFolderId);
  try {
    const res = await fetch("/api/files", { method: "POST", body });
    const json = (await res.json()) as { files?: UploadedFile[]; errors?: string[]; error?: string; storage?: StorageUsage };
    announceStorage(json.storage);
    if (json.error) return { files: [], errors: [json.error], storage: json.storage };
    return { files: json.files ?? [], errors: json.errors ?? [], storage: json.storage };
  } catch {
    return { files: [], errors: ["Upload failed — check your connection and try again."] };
  }
}

/** Deletes a file (the server checks who may); the storage freed is announced to the page. */
export async function deleteFile(id: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await fetch(`/api/files/${id}`, { method: "DELETE" });
    const json = (await res.json().catch(() => null)) as { error?: string; storage?: StorageUsage } | null;
    announceStorage(json?.storage);
    return res.ok ? { ok: true } : { ok: false, error: json?.error ?? "The file could not be deleted." };
  } catch {
    return { ok: false, error: "The file could not be deleted — check your connection and try again." };
  }
}

export function formatBytes(bytes: number): string {
  // A tiny file still reads "1 KB", but an empty folder reads "0 KB", not "1 KB".
  if (bytes <= 0) return "0 KB";
  // Storage allowances and big folders: "2 GB", "1.25 GB". Rounded down, so 1.999 GB used doesn't read as a full 2 GB.
  if (bytes >= 1e9) return `${Math.floor(bytes / 1e7) / 100} GB`;
  return bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

export function fileExt(name: string): string {
  return (name.split(".").pop() ?? "FILE").slice(0, 4).toUpperCase();
}
