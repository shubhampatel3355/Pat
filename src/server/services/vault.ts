import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import type { FolderKey } from "@/generated/prisma/enums";
import { isoDateIST } from "@/lib/dates";
import { db } from "../db";
import { can, has, type SessionUser } from "../policy";
import { invoiceScope } from "../policy/scopes";
import { canSeeOwnFolder, toFileDto, type FileDto } from "./files";

/** URL slugs for /vault/[folder]. */
export const FOLDER_BY_SLUG: Record<string, FolderKey> = { pm: "PM_DOCUMENTS", client: "CLIENT_DOCUMENTS", employee: "EMPLOYEE_DOCUMENTS" };
export const SLUG_BY_FOLDER: Record<FolderKey, string> = { PM_DOCUMENTS: "pm", CLIENT_DOCUMENTS: "client", EMPLOYEE_DOCUMENTS: "employee" };
const ORDER: FolderKey[] = ["PM_DOCUMENTS", "CLIENT_DOCUMENTS", "EMPLOYEE_DOCUMENTS"];

export interface FolderCardDto {
  key: FolderKey;
  slug: string;
  name: string;
  count: number;
  sizeBytes: number;
  /** Latest upload in what the viewer can see (ISO date), or null when empty. */
  updated: string | null;
}

const canOpenFolder = (user: SessionUser, key: FolderKey) => can(user, "view", { type: "vault", folder: key });

/**
 * Files of a folder the viewer may see: Employee Documents are limited to their own unless vault.employee_all,
 * and invoice attachments (filed under Client Documents) need "View invoices".
 */
function fileScope(user: SessionUser, key: FolderKey): Prisma.FileWhereInput {
  const invoiceFilter: Prisma.FileWhereInput = !can(user, "view", { type: "invoice" })
    ? { invoiceId: null }
    : has(user, "invoices.view_all")
      ? {}
      : { OR: [{ invoiceId: null }, { invoice: invoiceScope(user) }] };
  const base: Prisma.FileWhereInput = { deletedAt: null, folder: { key }, ...invoiceFilter };
  return key === "EMPLOYEE_DOCUMENTS" && !has(user, "vault.employee_all") ? { ...base, ownerUserId: user.id } : base;
}

/** Every file the viewer may open, across folders (for ⌘K search). */
export function searchableFiles(user: SessionUser): Prisma.FileWhereInput {
  return { OR: ORDER.filter((key) => canOpenFolder(user, key)).map((key) => fileScope(user, key)) };
}

export async function vaultFolders(user: SessionUser): Promise<FolderCardDto[]> {
  const folders = await db.folder.findMany();
  const visible = ORDER.flatMap((key) => {
    const f = folders.find((x) => x.key === key);
    return f && canOpenFolder(user, key) ? [f] : [];
  });
  const totals = await db.file.groupBy({ by: ["folderId"], where: searchableFiles(user), _count: { _all: true }, _sum: { sizeBytes: true }, _max: { createdAt: true } });
  return visible.map((f) => {
    const t = totals.find((x) => x.folderId === f.id);
    return { key: f.key, slug: SLUG_BY_FOLDER[f.key], name: f.name, count: t?._count._all ?? 0, sizeBytes: t?._sum.sizeBytes ?? 0, updated: t?._max.createdAt ? isoDateIST(t._max.createdAt) : null };
  });
}

export async function vaultFiles(user: SessionUser, key: FolderKey): Promise<FileDto[]> {
  const rows = await db.file.findMany({
    where: fileScope(user, key),
    orderBy: { createdAt: "desc" },
    take: 1000,
    include: {
      uploadedBy: { select: { name: true } },
      owner: { select: { name: true } },
      folder: { select: { key: true } },
      invoice: { select: { createdById: true, brokers: { select: { userId: true } } } },
    },
  });
  return rows.map((f) => toFileDto(user, f));
}

// ── People's own folders (made on the main page) ─────────────────────────────

/** Their folder, or anyone's with vault.delete_any (where they see it): rename and delete. */
export function canManageVaultFolder(user: SessionUser, f: { ownerUserId: string }): boolean {
  return canSeeOwnFolder(user, f.ownerUserId) && (f.ownerUserId === user.id || has(user, "vault.delete_any"));
}

export async function findVaultFolder(id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  return db.vaultFolder.findUnique({ where: { id }, include: { owner: { select: { name: true } } } });
}

/** Folders the viewer sees: their own, and everyone's with vault.employee_all (like Employee Documents). */
const ownFolderScope = (user: SessionUser): Prisma.VaultFolderWhereInput => (has(user, "vault.employee_all") ? {} : { ownerUserId: user.id });

/** Files in the folders the viewer sees (for ⌘K search). */
export function ownFolderFiles(user: SessionUser): Prisma.FileWhereInput {
  return { deletedAt: null, vaultFolderId: { not: null }, ...(has(user, "vault.employee_all") ? {} : { ownerUserId: user.id }) };
}

export interface OwnFolderCardDto {
  id: string;
  name: string;
  /** Someone else's folder (seen with "All employee documents"): whose it is. */
  ownerName: string | null;
  count: number;
  sizeBytes: number;
  updated: string | null;
  canManage: boolean;
}

type FolderRow = NonNullable<Awaited<ReturnType<typeof findVaultFolder>>>;

function ownFolderCard(user: SessionUser, f: FolderRow, t?: { count: number; size: number; updated: Date | null }): OwnFolderCardDto {
  return {
    id: f.id,
    name: f.name,
    ownerName: f.ownerUserId === user.id ? null : f.owner.name,
    count: t?.count ?? 0,
    sizeBytes: t?.size ?? 0,
    updated: t?.updated ? isoDateIST(t.updated) : null,
    canManage: canManageVaultFolder(user, f),
  };
}

async function folderTotals(ids: string[]) {
  if (!ids.length) return new Map<string, { count: number; size: number; updated: Date | null }>();
  const rows = await db.file.groupBy({ by: ["vaultFolderId"], where: { deletedAt: null, vaultFolderId: { in: ids } }, _count: { _all: true }, _sum: { sizeBytes: true }, _max: { createdAt: true } });
  return new Map(rows.map((r) => [r.vaultFolderId!, { count: r._count._all, size: r._sum.sizeBytes ?? 0, updated: r._max.createdAt }]));
}

/** The viewer's folders first, then other people's (by whose, then name). */
export async function ownFolders(user: SessionUser): Promise<OwnFolderCardDto[]> {
  const folders = await db.vaultFolder.findMany({ where: ownFolderScope(user), include: { owner: { select: { name: true } } } });
  const totals = await folderTotals(folders.map((f) => f.id));
  const byName = (a: string, b: string) => a.localeCompare(b, "en", { sensitivity: "base", numeric: true });
  return folders
    .map((f) => ownFolderCard(user, f, totals.get(f.id)))
    .sort((a, b) => Number(a.ownerName !== null) - Number(b.ownerName !== null) || byName(a.ownerName ?? "", b.ownerName ?? "") || byName(a.name, b.name));
}

/** One of their folders (or one they may see) with its files; null when it's gone or not theirs to see. */
export async function ownFolderView(user: SessionUser, id: string): Promise<{ folder: OwnFolderCardDto; files: FileDto[] } | null> {
  const folder = await findVaultFolder(id);
  if (!folder || !canSeeOwnFolder(user, folder.ownerUserId)) return null;
  const [totals, rows] = await Promise.all([
    folderTotals([folder.id]),
    db.file.findMany({
      where: { vaultFolderId: folder.id, deletedAt: null },
      orderBy: { createdAt: "desc" },
      take: 1000,
      include: { uploadedBy: { select: { name: true } }, owner: { select: { name: true } }, folder: { select: { key: true } }, invoice: { select: { createdById: true, brokers: { select: { userId: true } } } } },
    }),
  ]);
  return { folder: ownFolderCard(user, folder, totals.get(folder.id)), files: rows.map((f) => toFileDto(user, f)) };
}
