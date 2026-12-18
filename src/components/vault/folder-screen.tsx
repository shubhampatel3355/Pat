"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatDate, isoDateIST } from "@/lib/dates";
import { noRoomFor, storageLevel, storageMessage } from "@/lib/storage-quota";
import { deleteFile, formatBytes, UPLOAD_ACCEPT, uploadFiles, uploadSummary } from "@/lib/upload-client";
import { deleteVaultFolderAction } from "@/server/actions/vault";
import type { FileDto } from "@/server/services/files";
import type { FolderCardDto, OwnFolderCardDto } from "@/server/services/vault";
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
import { FileRenameDialog, FolderMenu, FolderNameDialog } from "./folder-dialogs";
import { StorageMeter } from "./storage-meter";
import { UploadModal, type UploadLimits } from "./upload-modal";

const ACTION = "hit-44 flex h-8 w-8 items-center justify-center rounded-pill border-0 bg-chip-2 transition-colors";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * A folder's files: one of the sections (Pat Michaels, Client or Employee Documents), or a folder someone made. Files
 * can be uploaded, downloaded, renamed and deleted here; folders don't go inside folders.
 */
export function FolderScreen({
  section,
  folder,
  files,
  sections,
  employees,
  me,
  limits,
}: {
  /** The section open, or null for someone's own folder (`folder`). */
  section: FolderCardDto | null;
  folder: OwnFolderCardDto | null;
  files: FileDto[];
  /** Every section the viewer may upload to (the Upload picker in Employee Documents). */
  sections: FolderCardDto[];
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
  const [renaming, setRenaming] = useState<FileDto | null>(null);
  const [renamingFolder, setRenamingFolder] = useState(false);
  const [removing, setRemoving] = useState<FileDto | null>(null);
  const [removingFolder, setRemovingFolder] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [fresh, setFresh] = useState<string[]>(() => params.get("fresh")?.split(",") ?? []);

  const name = section?.name ?? folder?.name ?? "";
  const href = section ? `/vault/${section.slug}` : `/vault/${folder?.id}`;
  // Everyone's employee documents: the uploader picks whose, and the list says whose each is.
  const ownerPicker = section?.key === "EMPLOYEE_DOCUMENTS" && employees !== null;
  const full = storageLevel(storage) === "full";
  const columns = ownerPicker ? "minmax(260px,2fr) minmax(140px,1fr) 110px 150px minmax(140px,1fr) 128px" : "minmax(260px,2fr) 110px 150px minmax(140px,1fr) 128px";

  useEffect(() => {
    if (params.has("fresh")) router.replace(href, { scroll: false });
  }, [params, router, href]);

  useEffect(() => {
    if (!fresh.length) return;
    const t = setTimeout(() => setFresh([]), 1400);
    return () => clearTimeout(t);
  }, [fresh]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? files.filter((f) => `${f.name} ${f.ownerName ?? ""}`.toLowerCase().includes(q)) : files;
  }, [files, query]);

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
    const res = await uploadFiles(picked, section ? { folder: section.key } : { vaultFolderId: folder!.id });
    setBusy(false);
    const summary = uploadSummary(res, name);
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

  const deleteFolder = useAction(deleteVaultFolderAction, {
    onSuccess: () => {
      setRemovingFolder(false);
      router.push("/vault");
    },
  });

  const count = section?.count ?? folder?.count ?? 0;
  const size = section?.sizeBytes ?? folder?.sizeBytes ?? 0;

  return (
    <Page>
      <div className="flex flex-col gap-1.5">
        <Link href="/vault" className="-ml-1.5 inline-flex h-7 items-center self-start rounded-pill px-2.5 text-xs text-muted hover:bg-raised/45 hover:text-ink">
          ‹ Contracts &amp; Vault
        </Link>
        <PageHeader
          title={name}
          meta={`${plural(count, "file")} · ${formatBytes(size)}${folder?.ownerName ? ` · ${folder.ownerName}` : ""}`}
          actions={
            <>
              {folder?.canManage && <FolderMenu name={folder.name} onRename={() => setRenamingFolder(true)} onDelete={() => setRemovingFolder(true)} />}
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
        aria-label={`Files to upload to ${name}`}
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

      <RowTable label={`${name} files`} minWidth={ownerPicker ? 920 : 780} columns={columns}>
        <RowHead>
          <HeadCell>Name</HeadCell>
          {ownerPicker && <HeadCell>Employee</HeadCell>}
          <HeadCell>Size</HeadCell>
          <HeadCell>Uploaded</HeadCell>
          <HeadCell>Uploaded by</HeadCell>
          <HeadCell />
        </RowHead>
        {visible.map((f) => (
          <Row key={f.id} id={`file-${f.id}`} highlighted={fresh.includes(f.id)}>
            <Cell className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 flex-none items-center justify-center rounded-[12px] bg-primary-tint text-[9px] font-semibold text-navy-950">{f.ext}</span>
              <span className="truncate">{f.name}</span>
            </Cell>
            {ownerPicker && <Cell className="truncate">{f.ownerName ?? "—"}</Cell>}
            <Cell className="text-muted">{formatBytes(f.sizeBytes)}</Cell>
            <Cell className="text-muted">{formatDate(isoDateIST(new Date(f.uploadedAt)))}</Cell>
            <Cell className="truncate">{f.uploadedBy}</Cell>
            <Cell className="flex justify-end gap-1">
              <a href={`/api/files/${f.id}`} download title="Download" aria-label={`Download ${f.name}`} className={`${ACTION} text-ink hover:bg-primary hover:text-white`}>
                <Icon name="download" size={14} />
              </a>
              {f.canDelete && (
                <>
                  <button type="button" title="Rename" aria-label={`Rename ${f.name}`} onClick={() => setRenaming(f)} className={`${ACTION} text-ink hover:bg-raised`}>
                    <Icon name="edit" size={14} />
                  </button>
                  <button type="button" title="Delete" aria-label={`Delete ${f.name}`} onClick={() => setRemoving(f)} className={`${ACTION} text-base text-danger hover:bg-raised`}>
                    ×
                  </button>
                </>
              )}
            </Cell>
          </Row>
        ))}
        {visible.length === 0 && <EmptyState>{files.length ? "No files match." : "This folder is empty. Use Upload to add files."}</EmptyState>}
      </RowTable>

      <Presence value={picker}>{() => <UploadModal folders={sections} initial={section?.key} employees={employees} me={me} limits={limits} onClose={() => setPicker(false)} />}</Presence>
      <Presence value={renaming}>{(f) => <FileRenameDialog file={f} onClose={() => setRenaming(null)} />}</Presence>
      <Presence value={renamingFolder && folder}>{(f) => <FolderNameDialog folder={f} onClose={() => setRenamingFolder(false)} />}</Presence>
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
        open={removingFolder}
        title={`Delete ${name}?`}
        body={count ? `Its ${plural(count, "file")} (${formatBytes(size)}) are deleted too, for everyone. The audit log records the deletion.` : "It's empty. The audit log records the deletion."}
        confirmLabel="Delete folder"
        pending={deleteFolder.pending}
        onConfirm={() => folder && void deleteFolder.run({ id: folder.id })}
        onClose={() => setRemovingFolder(false)}
      />
    </Page>
  );
}
