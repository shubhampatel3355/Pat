/**
 * Vault folders as a tree (pure: no database, so it can be tested). Folders sit in a section (Pat Michaels, Client or
 * Employee Documents) or inside another folder, to any depth up to MAX_FOLDER_DEPTH.
 */

export interface TreeFolder {
  id: string;
  parentId: string | null;
  name: string;
}

/** Deep enough for any filing scheme; stops a runaway chain of folders. */
export const MAX_FOLDER_DEPTH = 8;

/** Folder names: what a person would type, without the characters that make a path or a file name ambiguous. */
export const FOLDER_NAME_MAX = 80;
export function folderNameProblem(name: string): string | null {
  const n = name.trim();
  if (!n) return "Give the folder a name";
  if (n.length > FOLDER_NAME_MAX) return `Use at most ${FOLDER_NAME_MAX} characters`;
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(n)) return 'A folder name can\'t contain / \\ : * ? " < > |';
  return null;
}

/** Two names are the same folder name whatever their case or spacing ("Leases" and " leases "). */
export const sameFolderName = (a: string, b: string) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

/** Every folder inside `id`, at any depth (not `id` itself). */
export function descendantIds(folders: TreeFolder[], id: string): string[] {
  const children = new Map<string, string[]>();
  for (const f of folders) if (f.parentId) children.set(f.parentId, [...(children.get(f.parentId) ?? []), f.id]);
  const out: string[] = [];
  const stack = [...(children.get(id) ?? [])];
  while (stack.length) {
    const next = stack.pop()!;
    if (out.includes(next)) continue;
    out.push(next);
    stack.push(...(children.get(next) ?? []));
  }
  return out;
}

/** The folders from the section down to `id`, `id` last; empty when it isn't among `folders`. */
export function pathTo<T extends TreeFolder>(folders: T[], id: string): T[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const out: T[] = [];
  let at = byId.get(id);
  while (at && !out.includes(at)) {
    out.unshift(at);
    at = at.parentId ? byId.get(at.parentId) : undefined;
  }
  return out;
}

/** How many levels deep `id` is: 1 for a folder at the section's top level. */
export const depthOf = (folders: TreeFolder[], id: string) => pathTo(folders, id).length;

/** How many levels a folder's own subfolders go below it (0 when it has none). */
export function heightOf(folders: TreeFolder[], id: string): number {
  const base = depthOf(folders, id);
  return Math.max(0, ...descendantIds(folders, id).map((d) => depthOf(folders, d) - base));
}

/** Folders in reading order (each followed by its subfolders, by name), with how deep each sits (0 = top level). */
export function inTreeOrder<T extends TreeFolder>(folders: T[]): { folder: T; depth: number }[] {
  const ids = new Set(folders.map((f) => f.id));
  const children = new Map<string | null, T[]>();
  for (const f of folders) {
    const parent = f.parentId && ids.has(f.parentId) ? f.parentId : null;
    children.set(parent, [...(children.get(parent) ?? []), f]);
  }
  const out: { folder: T; depth: number }[] = [];
  const visit = (parent: string | null, depth: number) => {
    for (const f of (children.get(parent) ?? []).sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base", numeric: true }))) {
      if (out.some((o) => o.folder.id === f.id)) continue;
      out.push({ folder: f, depth });
      visit(f.id, depth + 1);
    }
  };
  visit(null, 0);
  return out;
}

export interface FolderTotals {
  files: number;
  bytes: number;
  folders: number;
  /** Latest upload inside, at any depth. */
  updated: Date | null;
}

/** Each folder's files, size and subfolders, counting everything inside it; `direct` is what sits in it directly. */
export function rollUp(folders: TreeFolder[], direct: Map<string, { files: number; bytes: number; updated: Date | null }>): Map<string, FolderTotals> {
  const out = new Map<string, FolderTotals>();
  for (const f of folders) {
    const inside = [f.id, ...descendantIds(folders, f.id)];
    const totals: FolderTotals = { files: 0, bytes: 0, folders: inside.length - 1, updated: null };
    for (const id of inside) {
      const d = direct.get(id);
      if (!d) continue;
      totals.files += d.files;
      totals.bytes += d.bytes;
      if (d.updated && (!totals.updated || d.updated > totals.updated)) totals.updated = d.updated;
    }
    out.set(f.id, totals);
  }
  return out;
}
