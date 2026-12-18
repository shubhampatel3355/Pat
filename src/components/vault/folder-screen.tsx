"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatDate, isoDateIST } from "@/lib/dates";
import { noRoomFor, storageLevel, storageMessage } from "@/lib/storage-quota";
import { deleteFile, formatBytes, UPLOAD_ACCEPT, uploadFiles, uploadSummary } from "@/lib/upload-client";
import { descendantIds } from "@/lib/vault-tree";
import { deleteVaultFolderAction, moveVaultFilesAction, moveVaultFolderAction } from "@/server/actions/vault";
import type { FileDto } from "@/server/services/files";
import type { FolderCardDto, FolderViewDto, VaultFolderDto } from "@/server/services/vault";
import type { UserOption } from "@/server/services/wip";
import { useLive } from "../shell/live";
import { EmptyState } from "../ui/bits";
import { Button } from "../ui/button";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { Icon } from "../ui/icon";
import { Presence } from "../ui/motion";
import { Page, PageHeader } from "../ui/page";
import { Cell, HeadCell, Row, RowHead, RowTable } from "../ui/row-table";
import { useAction, useToast } from "../ui/toast";
import { FolderMenu, FolderNameDialog, MoveDialog } from "./folder-dialogs";
import { StorageMeter } from "./storage-meter";
import { UploadModal, type UploadLimits } from "./upload-modal";

const ACTION = "hit-44 flex h-8 w-8 items-center justify-center rounded-pill border-0 bg-chip-2 transition-colors";

type Moving = { kind: "folder"; folder: VaultFolderDto } | { kind: "file"; file: FileDto };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** A section of Contracts & Vault, or a folder in it: its folders, its files, and the storage they take up. */
export function FolderScreen({
  section,
  sections,
  view,
  employees,
  me,
  limits,
}: {
  section: FolderCardDto;
  /** Every section the viewer may upload to (the Upload picker). */
  sections: FolderCardDto[];
  view: FolderViewDto;
  /** Present when the viewer may see and file every employee's documents. */
  employees: UserOption[] | null;
  me: string;
  limits: UploadLimits;
}) {
  const router = useRouter();
  const params = useSearchParams();
  const { show } = useToast();
  const { storage } = useLive();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [picker, setPicker] = useState(false);
  const [naming, setNaming] = useState<{ folder?: VaultFolderDto } | null>(null);
  const [moving, setMoving] = useState<Moving | null>(null);
  const [removing, setRemoving] = useState<FileDto | null>(null);
  const [removingFolder, setRemovingFolder] = useState<VaultFolderDto | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [fresh, setFresh] = useState<string[]>(() => params.get("fresh")?.split(",") ?? []);

  const current = view.current;
  const here = current ? `/vault/${section.slug}?folder=${current.id}` : `/vault/${section.slug}`;
  const hrefOf = (folderId: string | null) => (folderId ? `/vault/${section.slug}?folder=${folderId}` : `/vault/${section.slug}`);
  const employeeDocs = section.key === "EMPLOYEE_DOCUMENTS";
  // Everyone's employee documents at the top level: the uploader picks whose (inside a folder, it's that person's).
  const ownerPicker = employeeDocs && employees !== null && !current;
  const showOwner = employeeDocs && employees !== null;
  const full = storageLevel(storage) === "full";
  const columns = showOwner ? "minmax(260px,2fr) minmax(140px,1fr) 110px 150px minmax(140px,1fr) 120px" : "minmax(260px,2fr) 110px 150px minmax(140px,1fr) 120px";

  useEffect(() => {
    if (params.has("fresh")) router.replace(here, { scroll: false });
  }, [params, router, here]);

  useEffect(() => {
    if (!fresh.length) return;
    const t = setTimeout(() => setFresh([]), 1400);
    return () => clearTimeout(t);
  }, [fresh]);

  const q = query.trim().toLowerCase();
  const folders = useMemo(() => (q ? view.folders.filter((f) => `${f.name} ${f.ownerName ?? ""}`.toLowerCase().includes(q)) : view.folders), [view.folders, q]);
  const files = useMemo(() => (q ? view.files.filter((f) => `${f.name} ${f.ownerName ?? ""}`.toLowerCase().includes(q)) : view.files), [view.files, q]);

  const startUpload = () => {
    if (full) return show(storageMessage(storage) ?? "Your storage is full.", "error");
    if (ownerPicker) setPicker(true);
    else input.current?.click();
  };

  const upload = async (list: FileList | null) => {
    const picked = Array.from(list ?? []);
    if (!picked.length) return;
    // The server checks again; this saves sending files that can't fit.
    const noRoom = noRoomFor(
      picked.map((f) => f.size),
      storage,
    );
    if (noRoom) return show(noRoom, "error");
    setBusy(true);
    const res = await uploadFiles(picked, { folder: section.key, vaultFolderId: current?.id });
    setBusy(false);
    const summary = uploadSummary(res, current?.name ?? section.name);
    if (summary) show(summary.message, summary.tone);
    if (res.files.length) {
      setFresh(res.files.map((f) => f.id));
      router.refresh();
    }
  };

  const remove = async () => {
    if (!removing) return;
    setDeleting(true);
    const res = await deleteFile(removing.id);
    setDeleting(false);
    if (res.ok) {
      show(`${removing.name} deleted`);
      setRemoving(null);
      router.refresh();
    } else show(res.error, "error");
  };

  const moveFolder = useAction(moveVaultFolderAction, { onSuccess: () => setMoving(null) });
  const moveFiles = useAction(moveVaultFilesAction, { onSuccess: () => setMoving(null) });
  const deleteFolder = useAction(deleteVaultFolderAction, {
    onSuccess: () => {
      const gone = removingFolder;
      setRemovingFolder(null);
      // Deleting the folder that's open: back to where it was.
      if (gone && gone.id === current?.id) router.push(hrefOf(view.path.length > 1 ? view.path[view.path.length - 2]!.id : null));
    },
  });

  const folderCount = current ? current.folders : view.tree.length;
  const fileCount = current ? current.files : section.count;
  const size = current ? current.sizeBytes : section.sizeBytes;

  return (
    <Page>
      <div className="flex flex-col gap-1.5">
        <nav aria-label="Folder path" className="-ml-1.5 flex flex-wrap items-center gap-0.5 text-xs text-muted">
          <Link href="/vault" className="inline-flex h-7 items-center rounded-pill px-2.5 hover:bg-raised/45 hover:text-ink">
            Contracts &amp; Vault
          </Link>
          {[{ id: null as string | null, name: section.name }, ...view.path.slice(0, -1)].map((p) => (
            <span key={p.id ?? "top"} className="flex items-center gap-0.5">
              <Icon name="chevronRight" size={12} />
              <Link href={hrefOf(p.id)} className="inline-flex h-7 max-w-[220px] items-center truncate rounded-pill px-2.5 hover:bg-raised/45 hover:text-ink">
                {p.name}
              </Link>
            </span>
          ))}
        </nav>
        <PageHeader
          title={current?.name ?? section.name}
          meta={`${plural(folderCount, "folder")} · ${plural(fileCount, "file")} · ${formatBytes(size)}${current?.ownerName ? ` · ${current.ownerName}` : ""}`}
          actions={
            <>
              {current?.canManage && (
                <FolderMenu large name={current.name} onRename={() => setNaming({ folder: current })} onMove={() => setMoving({ kind: "folder", folder: current })} onDelete={() => setRemovingFolder(current)} />
              )}
              {view.canCreate && (
                <Button variant="secondary" icon="folderPlus" onClick={() => setNaming({})}>
                  New folder
                </Button>
              )}
              <Button icon="upload" loading={busy} disabled={full} title={full ? "Your storage is full" : undefined} onClick={startUpload}>
                Upload
              </Button>
            </>
          }
        />
      </div>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        aria-label={`Files to upload to ${current?.name ?? section.name}`}
        accept={UPLOAD_ACCEPT}
        onChange={(e) => {
          void upload(e.target.files);
          e.target.value = "";
        }}
      />

      <StorageMeter compact />

      <label className="flex h-10 min-w-[min(100%,320px)] items-center gap-2 self-start rounded-pill bg-surface px-3.5 shadow-inset focus-within:shadow-focus">
        <Icon name="search" size={15} color="var(--color-muted)" />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search in this folder" aria-label="Search in this folder" className="min-w-0 flex-1 border-0 bg-transparent text-[13px] outline-none" />
      </label>

      {folders.length > 0 && (
        <ul aria-label="Folders" className="pm-stagger m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,240px),1fr))] gap-3 p-0">
          {folders.map((f) => (
            <li key={f.id} className="relative flex items-center gap-1 rounded-[18px] bg-card py-2 pl-2 pr-2.5 shadow-raised transition-[translate,box-shadow] duration-(--duration-base) ease-spring hover:-translate-y-px has-[[aria-expanded=true]]:z-30">
              <Link href={hrefOf(f.id)} className="flex min-w-0 flex-1 items-center gap-3 rounded-[14px] px-1.5 py-1 text-ink hover:text-ink">
                <span className="flex h-10 w-10 flex-none items-center justify-center rounded-[13px] bg-primary">
                  <Icon name="folder" size={18} color="#fff" />
                </span>
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="truncate text-[13px] font-medium">{f.name}</span>
                  <span className="truncate text-[11px] text-muted">
                    {[f.folders ? plural(f.folders, "folder") : null, plural(f.files, "file"), f.files ? formatBytes(f.sizeBytes) : null, f.ownerName].filter(Boolean).join(" · ")}
                  </span>
                </span>
              </Link>
              {f.canManage && <FolderMenu name={f.name} onRename={() => setNaming({ folder: f })} onMove={() => setMoving({ kind: "folder", folder: f })} onDelete={() => setRemovingFolder(f)} />}
            </li>
          ))}
        </ul>
      )}

      <RowTable label={`${current?.name ?? section.name} files`} minWidth={showOwner ? 920 : 780} columns={columns}>
        <RowHead>
          <HeadCell>Name</HeadCell>
          {showOwner && <HeadCell>Employee</HeadCell>}
          <HeadCell>Size</HeadCell>
          <HeadCell>Uploaded</HeadCell>
          <HeadCell>Uploaded by</HeadCell>
          <HeadCell />
        </RowHead>
        {files.map((f) => (
          <Row key={f.id} id={`file-${f.id}`} highlighted={fresh.includes(f.id)}>
            <Cell className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 flex-none items-center justify-center rounded-[12px] bg-primary-tint text-[9px] font-semibold text-navy-950">{f.ext}</span>
              <span className="truncate">{f.name}</span>
            </Cell>
            {showOwner && <Cell className="truncate">{f.ownerName ?? "—"}</Cell>}
            <Cell className="text-muted">{formatBytes(f.sizeBytes)}</Cell>
            <Cell className="text-muted">{formatDate(isoDateIST(new Date(f.uploadedAt)))}</Cell>
            <Cell className="truncate">{f.uploadedBy}</Cell>
            <Cell className="flex justify-end gap-1">
              <a href={`/api/files/${f.id}`} download title="Download" aria-label={`Download ${f.name}`} className={`${ACTION} text-ink hover:bg-primary hover:text-white`}>
                <Icon name="download" size={14} />
              </a>
              {f.canDelete && (
                <>
                  <button type="button" title="Move" aria-label={`Move ${f.name}`} onClick={() => setMoving({ kind: "file", file: f })} className={`${ACTION} text-ink hover:bg-raised`}>
                    <Icon name="folderMove" size={14} />
                  </button>
                  <button type="button" title="Delete" aria-label={`Delete ${f.name}`} onClick={() => setRemoving(f)} className={`${ACTION} text-base text-danger hover:bg-raised`}>
                    ×
                  </button>
                </>
              )}
            </Cell>
          </Row>
        ))}
        {files.length === 0 && (
          <EmptyState>
            {view.files.length || view.folders.length
              ? q
                ? "No files match."
                : "No files here — they're in the folders above."
              : view.canCreate
                ? "This folder is empty. Upload files, or make a folder to organise them."
                : "This folder is empty. Use Upload to add files."}
          </EmptyState>
        )}
      </RowTable>

      <Presence value={picker}>{() => <UploadModal folders={sections} initial={section.key} employees={employees} me={me} limits={limits} onClose={() => setPicker(false)} />}</Presence>
      <Presence value={naming}>
        {(n) => <FolderNameDialog section={section.key} parentId={current?.id ?? null} folder={n.folder} employees={ownerPicker ? employees : null} me={me} onClose={() => setNaming(null)} />}
      </Presence>
      <Presence value={moving}>
        {(m) => {
          const exclude = m.kind === "folder" ? new Set([m.folder.id, ...descendantIds(view.tree, m.folder.id)]) : new Set<string>();
          // Employee Documents: only among the same person's folders.
          const owner = m.kind === "folder" ? m.folder.ownerUserId : m.file.ownerUserId;
          return (
            <MoveDialog
              title={`Move ${m.kind === "folder" ? m.folder.name : m.file.name}`}
              sectionName={section.name}
              tree={view.tree}
              from={m.kind === "folder" ? (view.tree.find((t) => t.id === m.folder.id)?.parentId ?? null) : (current?.id ?? null)}
              blocked={(node) => exclude.has(node.id) || (employeeDocs && node.ownerUserId !== owner)}
              pending={moveFolder.pending || moveFiles.pending}
              onMove={(to) => (m.kind === "folder" ? void moveFolder.run({ id: m.folder.id, parentId: to }) : void moveFiles.run({ ids: [m.file.id], section: section.key, vaultFolderId: to }))}
              onClose={() => setMoving(null)}
            />
          );
        }}
      </Presence>
      <ConfirmDialog
        open={!!removing}
        title={`Delete ${removing?.name ?? "this file"}?`}
        body="It is removed from the vault for everyone. The audit log records the deletion."
        confirmLabel="Delete"
        pending={deleting}
        onConfirm={() => void remove()}
        onClose={() => setRemoving(null)}
      />
      <ConfirmDialog
        open={!!removingFolder}
        title={`Delete ${removingFolder?.name ?? "this folder"}?`}
        body={
          removingFolder && (removingFolder.files || removingFolder.folders)
            ? `Everything in it goes too: ${[removingFolder.folders ? plural(removingFolder.folders, "folder") : null, removingFolder.files ? `${plural(removingFolder.files, "file")} (${formatBytes(removingFolder.sizeBytes)})` : null].filter(Boolean).join(" and ")}, for everyone. The audit log records the deletion.`
            : "It's empty. The audit log records the deletion."
        }
        confirmLabel="Delete folder"
        pending={deleteFolder.pending}
        onConfirm={() => removingFolder && void deleteFolder.run({ id: removingFolder.id })}
        onClose={() => setRemovingFolder(null)}
      />
    </Page>
  );
}
