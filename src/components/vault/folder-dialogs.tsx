"use client";

import { useCallback, useState } from "react";
import { folderNameProblem, FOLDER_NAME_MAX, renamedFile, splitFileName } from "@/lib/vault-names";
import { createVaultFolderAction, renameFileAction, renameVaultFolderAction } from "@/server/actions/vault";
import { Button } from "../ui/button";
import { FIELD, FormError, LABEL } from "../ui/field";
import { Icon } from "../ui/icon";
import { Modal } from "../ui/overlay";
import { useAction } from "../ui/toast";
import { useDismiss } from "../ui/use-dismiss";

/** Create folder (on the main Contracts & Vault page), or rename one (`folder`). */
export function FolderNameDialog({ folder, onClose }: { folder?: { id: string; name: string }; onClose: () => void }) {
  const [name, setName] = useState(folder?.name ?? "");
  const [error, setError] = useState<string | null>(null);
  const onError = (r: { error: string; fieldErrors?: Record<string, string> }) => setError(r.fieldErrors?.name ?? r.error);
  const create = useAction(createVaultFolderAction, { onSuccess: onClose, onError });
  const rename = useAction(renameVaultFolderAction, { onSuccess: onClose, onError });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const problem = folderNameProblem(name);
    if (problem) return setError(problem);
    setError(null);
    if (folder) void rename.run({ id: folder.id, name });
    else void create.run({ name });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={folder ? "Rename folder" : "Create folder"}
      width={440}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="folder-name" loading={create.pending || rename.pending}>
            {folder ? "Rename" : "Create folder"}
          </Button>
        </>
      }
    >
      <form id="folder-name" onSubmit={submit} className="flex flex-col gap-1.5" noValidate>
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
            placeholder="e.g. Lease agreements"
            aria-invalid={Boolean(error)}
            className={FIELD}
          />
        </label>
        <FormError message={error} />
        {!folder && <span className="text-[11px] text-muted">It appears beside the other folders, for you (and for people who see everyone&rsquo;s documents).</span>}
      </form>
    </Modal>
  );
}

/** Rename a file: its name only; the extension (the file's type) stays. */
export function FileRenameDialog({ file, onClose }: { file: { id: string; name: string }; onClose: () => void }) {
  const { base, ext } = splitFileName(file.name);
  const [name, setName] = useState(base);
  const [error, setError] = useState<string | null>(null);
  const rename = useAction(renameFileAction, { onSuccess: onClose, onError: (r) => setError(r.fieldErrors?.name ?? r.error) });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const next = renamedFile(file.name, name);
    if ("problem" in next) return setError(next.problem);
    setError(null);
    void rename.run({ id: file.id, name });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Rename file"
      width={460}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="file-name" loading={rename.pending}>
            Rename
          </Button>
        </>
      }
    >
      <form id="file-name" onSubmit={submit} className="flex flex-col gap-1.5" noValidate>
        <label className="flex flex-col gap-1.5">
          <span className={LABEL}>File name</span>
          <span className="flex items-center gap-2">
            <input
              data-autofocus
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (error) setError(null);
              }}
              aria-invalid={Boolean(error)}
              className={`${FIELD} min-w-0 flex-1`}
            />
            {ext && <span className="flex-none text-sm text-muted">{ext}</span>}
          </span>
        </label>
        <FormError message={error} />
      </form>
    </Modal>
  );
}

/** The "⋯" menu on someone's own folder: Rename, Delete. `onBlue` on a folder card. */
export function FolderMenu({ name, onRename, onDelete, onBlue = false }: { name: string; onRename: () => void; onDelete: () => void; onBlue?: boolean }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ref = useDismiss(open, close);
  const item = (icon: "edit" | "trash", label: string, run: () => void, danger = false) => (
    <button
      type="button"
      role="menuitem"
      onClick={() => {
        close();
        run();
      }}
      className={`flex h-10 items-center gap-2.5 rounded-[14px] border-0 bg-transparent px-2 text-left text-sm hover:bg-raised/70 ${danger ? "text-danger" : "text-ink"}`}
    >
      <span className="flex h-7 w-7 items-center justify-center rounded-pill bg-surface text-ink">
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
        className={`hit-44 flex items-center justify-center rounded-pill border-0 transition-colors ${onBlue ? "h-8 w-8 bg-white/16 text-white hover:bg-white/24" : "h-10 w-10 bg-surface text-ink hover:bg-raised"}`}
      >
        <Icon name="more" size={16} strokeWidth={2.4} />
      </button>
      {open && (
        <div role="menu" aria-label={`${name} actions`} className={`glass-menu absolute right-0 ${onBlue ? "top-10" : "top-12"} z-40 flex w-[180px] origin-top-right animate-pop-in flex-col gap-0.5 rounded-[20px] p-2 text-left shadow-glass`}>
          {item("edit", "Rename", onRename)}
          {item("trash", "Delete", onDelete, true)}
        </div>
      )}
    </div>
  );
}
