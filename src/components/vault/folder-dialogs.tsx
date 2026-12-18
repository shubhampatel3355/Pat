"use client";

import { useCallback, useState } from "react";
import type { FolderKey } from "@/generated/prisma/enums";
import { folderNameProblem, FOLDER_NAME_MAX, inTreeOrder } from "@/lib/vault-tree";
import { createVaultFolderAction, renameVaultFolderAction } from "@/server/actions/vault";
import type { VaultTreeNode } from "@/server/services/vault";
import type { UserOption } from "@/server/services/wip";
import { Button } from "../ui/button";
import { FIELD, FormError, inputClass, LABEL } from "../ui/field";
import { Icon } from "../ui/icon";
import { Modal } from "../ui/overlay";
import { useAction } from "../ui/toast";
import { useDismiss } from "../ui/use-dismiss";

/** New folder (in `parentId`, or the section's top level) or Rename (`folder`). */
export function FolderNameDialog({
  section,
  parentId,
  folder,
  employees,
  me,
  onClose,
}: {
  section: FolderKey;
  parentId: string | null;
  /** Renaming this folder; a new folder when absent. */
  folder?: { id: string; name: string };
  /** Employee Documents' top level, for someone who files anyone's documents: whose the folder is for. */
  employees?: UserOption[] | null;
  me: string;
  onClose: () => void;
}) {
  const [name, setName] = useState(folder?.name ?? "");
  const [owner, setOwner] = useState(me);
  const [error, setError] = useState<string | null>(null);
  const create = useAction(createVaultFolderAction, { onSuccess: onClose, onError: (r) => setError(r.fieldErrors?.name ?? r.error) });
  const rename = useAction(renameVaultFolderAction, { onSuccess: onClose, onError: (r) => setError(r.fieldErrors?.name ?? r.error) });
  const pending = create.pending || rename.pending;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const problem = folderNameProblem(name);
    if (problem) return setError(problem);
    setError(null);
    if (folder) void rename.run({ id: folder.id, name });
    else void create.run({ section, parentId, name, ownerUserId: employees ? owner : null });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={folder ? "Rename folder" : "New folder"}
      width={440}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="folder-name" loading={pending}>
            {folder ? "Rename" : "Create folder"}
          </Button>
        </>
      }
    >
      <form id="folder-name" onSubmit={submit} className="flex flex-col gap-3.5" noValidate>
        <label className="flex flex-col gap-1.5">
          <span className={LABEL}>Folder name</span>
          <input
            data-autofocus
            value={name}
            maxLength={FOLDER_NAME_MAX}
            onChange={(e) => {
              setName(e.target.value);
              if (error) setError(null);
            }}
            placeholder="e.g. Lease agreements 2026"
            aria-invalid={Boolean(error)}
            className={FIELD}
          />
          <FormError message={error} />
        </label>
        {employees && !folder && (
          <label className="flex flex-col gap-1.5">
            <span className={LABEL}>Whose documents</span>
            <select value={owner} onChange={(e) => setOwner(e.target.value)} className={inputClass("light", "h-11 cursor-pointer px-3")}>
              {employees.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </form>
    </Modal>
  );
}

/**
 * Move a folder or file: to the section's top level or any folder of it that can take it (not into itself, and in
 * Employee Documents only among the same person's folders).
 */
export function MoveDialog({
  title,
  sectionName,
  tree,
  from,
  blocked,
  pending,
  onMove,
  onClose,
}: {
  title: string;
  sectionName: string;
  tree: VaultTreeNode[];
  /** Where it is now (null: the top level). */
  from: string | null;
  /** Folders it can't go into. */
  blocked: (node: VaultTreeNode) => boolean;
  pending: boolean;
  onMove: (to: string | null) => void;
  onClose: () => void;
}) {
  const [to, setTo] = useState<string | null>(from);
  const rows = inTreeOrder(tree);
  const option = (id: string | null, label: string, depth: number, disabled: boolean, meta?: string | null) => {
    const active = to === id;
    return (
      <button
        key={id ?? "top"}
        type="button"
        role="radio"
        aria-checked={active}
        disabled={disabled}
        onClick={() => setTo(id)}
        className="flex min-h-11 items-center gap-2.5 rounded-row border-0 py-1.5 pr-3 text-left text-sm disabled:cursor-not-allowed disabled:opacity-45"
        style={{ paddingLeft: 12 + depth * 18, background: active ? "var(--color-raised)" : "var(--color-surface)", boxShadow: active ? "0 0 0 1.5px var(--color-primary)" : "none" }}
      >
        <span className="flex h-7 w-7 flex-none items-center justify-center rounded-[9px] bg-primary">
          <Icon name={id ? "folder" : "vault"} size={13} color="#fff" />
        </span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {meta && <span className="flex-none text-[11px] text-muted">{meta}</span>}
        {from === id && <span className="flex-none text-[11px] text-muted">Here now</span>}
      </button>
    );
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      subtitle="Choose where it goes"
      width={480}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => onMove(to)} loading={pending} disabled={to === from}>
            Move here
          </Button>
        </>
      }
    >
      <div role="radiogroup" aria-label="Move to" className="-mx-1 flex max-h-[min(52vh,420px)] flex-col gap-1 overflow-y-auto px-1 py-0.5">
        {option(null, `Top of ${sectionName}`, 0, false)}
        {rows.map(({ folder, depth }) => option(folder.id, folder.name, depth + 1, blocked(folder), folder.ownerName))}
      </div>
    </Modal>
  );
}

/** The "⋯" menu on a folder: Rename, Move, Delete. `large` beside a page's header buttons. */
export function FolderMenu({ name, onRename, onMove, onDelete, large = false }: { name: string; onRename: () => void; onMove: () => void; onDelete: () => void; large?: boolean }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ref = useDismiss(open, close);
  const item = (icon: "edit" | "folderMove" | "trash", label: string, run: () => void, danger = false) => (
    <button
      type="button"
      role="menuitem"
      onClick={() => {
        close();
        run();
      }}
      className={`flex h-10 items-center gap-2.5 rounded-[14px] border-0 bg-transparent px-2 text-left text-sm hover:bg-raised/70 ${danger ? "text-danger" : ""}`}
    >
      <span className="flex h-7 w-7 items-center justify-center rounded-pill bg-surface">
        <Icon name={icon} size={14} />
      </span>
      {label}
    </button>
  );
  return (
    <div ref={ref} className="relative flex-none">
      <button
        type="button"
        aria-label={`More for ${name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => {
          e.preventDefault();
          setOpen((o) => !o);
        }}
        className={`hit-44 flex items-center justify-center rounded-pill border-0 text-ink transition-colors hover:bg-raised ${large ? "h-10 w-10 bg-surface" : "h-8 w-8 bg-chip-2"}`}
      >
        <Icon name="more" size={16} strokeWidth={2.4} />
      </button>
      {open && (
        <div role="menu" aria-label={`${name} actions`} className={`glass-menu absolute right-0 ${large ? "top-12" : "top-10"} z-40 flex w-[190px] origin-top-right animate-pop-in flex-col gap-0.5 rounded-[20px] p-2 shadow-glass`}>
          {item("edit", "Rename", onRename)}
          {item("folderMove", "Move to…", onMove)}
          {item("trash", "Delete", onDelete, true)}
        </div>
      )}
    </div>
  );
}
