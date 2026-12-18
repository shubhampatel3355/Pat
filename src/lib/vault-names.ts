/**
 * Names in Contracts & Vault (pure, shared by the page and the server): folders people make on the main page, and
 * files they rename.
 */

export const FOLDER_NAME_MAX = 80;
/** Stored file names are cut at 180 characters (src/server/services/files.ts). */
export const FILE_NAME_MAX = 180;

const BAD = /[\\/:*?"<>|\u0000-\u001f]/;
const BAD_MESSAGE = 'A name can\'t contain / \\ : * ? " < > |';

/** What a person would type for a folder, without the characters that make a path or a file name ambiguous. */
export function folderNameProblem(name: string): string | null {
  const n = name.trim();
  if (!n) return "Give the folder a name";
  if (n.length > FOLDER_NAME_MAX) return `Use at most ${FOLDER_NAME_MAX} characters`;
  if (BAD.test(n)) return BAD_MESSAGE;
  return null;
}

/** Two names are the same folder whatever their case or spacing ("Leases" and " leases "). */
export const sameFolderName = (a: string, b: string) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

/** "Lease (signed).pdf" → { base: "Lease (signed)", ext: ".pdf" }; no extension → ext "". */
export function splitFileName(name: string): { base: string; ext: string } {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return { base: name, ext: "" };
  return { base: name.slice(0, dot), ext: name.slice(dot) };
}

/** A file's new name keeps its extension (the file's type can't change by renaming it); null when the base is unusable. */
export function renamedFile(current: string, base: string): { name: string } | { problem: string } {
  const b = base.trim();
  const { ext } = splitFileName(current);
  if (!b) return { problem: "Give the file a name" };
  if (BAD.test(b)) return { problem: BAD_MESSAGE };
  if ((b + ext).length > FILE_NAME_MAX) return { problem: `Use at most ${FILE_NAME_MAX - ext.length} characters` };
  return { name: b + ext };
}
