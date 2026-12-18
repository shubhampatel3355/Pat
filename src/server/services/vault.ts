import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import type { FolderKey } from "@/generated/prisma/enums";
import { isoDateIST } from "@/lib/dates";
import { pathTo, rollUp } from "@/lib/vault-tree";
import { db } from "../db";
import { can, has, type SessionUser } from "../policy";
import { invoiceScope } from "../policy/scopes";
import { toFileDto, type FileDto } from "./files";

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

// ── Folders made in the vault ─────────────────────────────────────────────────

interface FolderAccessRow {
  section: FolderKey;
  ownerUserId: string | null;
  createdById: string;
}

/**
 * Folders the viewer may see in a section: all of them, except in Employee Documents, where they see only folders of
 * their own documents unless vault.employee_all.
 */
function folderScope(user: SessionUser, key: FolderKey): Prisma.VaultFolderWhereInput {
  return key === "EMPLOYEE_DOCUMENTS" && !has(user, "vault.employee_all") ? { section: key, ownerUserId: user.id } : { section: key };
}

export function canSeeVaultFolder(user: SessionUser, f: Pick<FolderAccessRow, "section" | "ownerUserId">): boolean {
  if (!canOpenFolder(user, f.section)) return false;
  return f.section !== "EMPLOYEE_DOCUMENTS" || has(user, "vault.employee_all") || f.ownerUserId === user.id;
}

/** Renaming, moving and deleting a folder follow the rule for deleting files: their own, or anyone's with vault.delete_any. */
export function canManageVaultFolder(user: SessionUser, f: FolderAccessRow): boolean {
  return canSeeVaultFolder(user, f) && can(user, "delete", { type: "vault", folder: f.section, ownerUserId: f.ownerUserId, uploadedById: f.createdById });
}

/** May the viewer make folders here (in a section's top level when `parent` is null)? */
export function canCreateVaultFolder(user: SessionUser, key: FolderKey, ownerUserId: string | null): boolean {
  return can(user, "create", { type: "vault", folder: key, ownerUserId });
}

export async function findVaultFolder(id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  return db.vaultFolder.findUnique({ where: { id } });
}

export interface VaultFolderDto {
  id: string;
  name: string;
  /** Employee Documents, for viewers who see everyone's: whose documents it holds. */
  ownerName: string | null;
  ownerUserId: string | null;
  files: number;
  folders: number;
  sizeBytes: number;
  updated: string | null;
  canManage: boolean;
}

export interface VaultTreeNode {
  id: string;
  parentId: string | null;
  name: string;
  ownerUserId: string | null;
  ownerName: string | null;
  canManage: boolean;
}

export interface FolderViewDto {
  /** The folder open, or null at the section's top level. */
  current: VaultFolderDto | null;
  /** Folders from the section's top level down to the one open. */
  path: { id: string; name: string }[];
  /** Folders and files directly in it. */
  folders: VaultFolderDto[];
  files: FileDto[];
  /** Every folder the viewer sees in the section (for Move). */
  tree: VaultTreeNode[];
  canCreate: boolean;
}

const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name, "en", { sensitivity: "base", numeric: true });

/** A section's top level (folderId null) or one of its folders, as the viewer may see it; null for a folder they can't. */
export async function folderView(user: SessionUser, key: FolderKey, folderId: string | null): Promise<FolderViewDto | null> {
  const all = (await db.vaultFolder.findMany({ where: folderScope(user, key), include: { owner: { select: { name: true } } } })).sort(byName);
  const current = folderId ? all.find((f) => f.id === folderId) : null;
  if (folderId && !current) return null;

  const scope = fileScope(user, key);
  const [direct, rows] = await Promise.all([
    db.file.groupBy({ by: ["vaultFolderId"], where: { AND: [scope, { vaultFolderId: { not: null } }] }, _count: { _all: true }, _sum: { sizeBytes: true }, _max: { createdAt: true } }),
    db.file.findMany({
      where: { AND: [scope, { vaultFolderId: current?.id ?? null }] },
      orderBy: { createdAt: "desc" },
      take: 1000,
      include: {
        uploadedBy: { select: { name: true } },
        owner: { select: { name: true } },
        folder: { select: { key: true } },
        invoice: { select: { createdById: true, brokers: { select: { userId: true } } } },
      },
    }),
  ]);
  const totals = rollUp(all, new Map(direct.map((d) => [d.vaultFolderId!, { files: d._count._all, bytes: d._sum.sizeBytes ?? 0, updated: d._max.createdAt }])));
  const showOwners = key === "EMPLOYEE_DOCUMENTS" && has(user, "vault.employee_all");
  const dto = (f: (typeof all)[number]): VaultFolderDto => {
    const t = totals.get(f.id);
    return {
      id: f.id,
      name: f.name,
      ownerName: showOwners ? (f.owner?.name ?? null) : null,
      ownerUserId: f.ownerUserId,
      files: t?.files ?? 0,
      folders: t?.folders ?? 0,
      sizeBytes: t?.bytes ?? 0,
      updated: t?.updated ? isoDateIST(t.updated) : null,
      canManage: canManageVaultFolder(user, f),
    };
  };
  return {
    current: current ? dto(current) : null,
    path: current ? pathTo(all, current.id).map((f) => ({ id: f.id, name: f.name })) : [],
    folders: all.filter((f) => f.parentId === (current?.id ?? null)).map(dto),
    files: rows.map((f) => toFileDto(user, f)),
    tree: all.map((f) => ({ id: f.id, parentId: f.parentId, name: f.name, ownerUserId: f.ownerUserId, ownerName: showOwners ? (f.owner?.name ?? null) : null, canManage: canManageVaultFolder(user, f) })),
    canCreate: canCreateVaultFolder(user, key, current ? current.ownerUserId : key === "EMPLOYEE_DOCUMENTS" ? user.id : null),
  };
}
