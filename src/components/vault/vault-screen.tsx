"use client";

import Link from "next/link";
import { useState } from "react";
import { formatDate } from "@/lib/dates";
import { storageLevel } from "@/lib/storage-quota";
import { formatBytes } from "@/lib/upload-client";
import { deleteVaultFolderAction } from "@/server/actions/vault";
import type { FolderCardDto, OwnFolderCardDto } from "@/server/services/vault";
import type { UserOption } from "@/server/services/wip";
import { useLive } from "../shell/live";
import { EmptyState } from "../ui/bits";
import { Button } from "../ui/button";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { Icon } from "../ui/icon";
import { Presence } from "../ui/motion";
import { Page, PageHeader } from "../ui/page";
import { useAction } from "../ui/toast";
import { FolderMenu, FolderNameDialog } from "./folder-dialogs";
import { StorageMeter } from "./storage-meter";
import { UploadModal, type UploadLimits } from "./upload-modal";

const CHIP = "flex h-6 items-center rounded-pill bg-white/16 px-2.5 text-xs";
const CARD =
  "bg-blue-chip relative flex min-h-[220px] flex-col gap-3.5 rounded-panel p-[22px] text-left text-white shadow-[inset_0_1px_0_rgba(255,255,255,.14),0_18px_40px_rgba(0,18,51,.24)] transition-[transform,translate,scale,box-shadow] duration-(--duration-base) ease-spring hover:-translate-y-[3px] hover:text-white hover:shadow-[inset_0_1px_0_rgba(255,255,255,.14),0_24px_56px_rgba(0,18,51,.32)] active:scale-[.98]";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** A folder card: the sections, and the folders people make, look the same. */
function FolderCard({ href, name, owner, count, sizeBytes, updated, corner }: { href: string; name: string; owner?: string | null; count: number; sizeBytes: number; updated: string | null; corner: boolean }) {
  return (
    <Link href={href} className={CARD}>
      <span className="flex items-center justify-between">
        <span className="flex h-[52px] w-[52px] items-center justify-center rounded-[16px] bg-white/16">
          <Icon name="folder" size={24} color="#fff" />
        </span>
        {/* Folders that can be managed show their menu here instead (outside the link). */}
        {corner && (
          <span className="flex h-8 w-8 items-center justify-center rounded-pill bg-white/16">
            <Icon name="arrowUpRight" size={14} color="#fff" />
          </span>
        )}
      </span>
      <span className="flex-1" />
      <span className="flex min-w-0 flex-col gap-1">
        {owner && <span className="truncate text-xs opacity-[.88]">{owner}</span>}
        <span className="truncate text-[22px] font-medium leading-7 tracking-[-.01em]">{name}</span>
      </span>
      <span className="flex flex-wrap gap-2">
        <span className={CHIP}>{plural(count, "file")}</span>
        <span className={CHIP}>{formatBytes(sizeBytes)}</span>
        <span className="flex h-6 items-center px-2.5 text-xs opacity-[.88]">{updated ? `Updated ${formatDate(updated)}` : "Empty"}</span>
      </span>
    </Link>
  );
}

export function VaultScreen({
  folders,
  own,
  employees,
  me,
  encrypted,
  limits,
}: {
  /** The sections the viewer may open (Pat Michaels, Client and Employee Documents). */
  folders: FolderCardDto[];
  /** Folders people made: the viewer's, and everyone's with "All employee documents". */
  own: OwnFolderCardDto[];
  employees: UserOption[] | null;
  me: string;
  encrypted: boolean;
  limits: UploadLimits;
}) {
  const [upload, setUpload] = useState(false);
  const [naming, setNaming] = useState<{ folder?: OwnFolderCardDto } | null>(null);
  const [removing, setRemoving] = useState<OwnFolderCardDto | null>(null);
  const remove = useAction(deleteVaultFolderAction, { onSuccess: () => setRemoving(null) });
  const { storage } = useLive();
  const full = storageLevel(storage) === "full";
  const total = folders.reduce((a, f) => a + f.count, 0) + own.reduce((a, f) => a + f.count, 0);
  const count = folders.length + own.length;

  return (
    <Page>
      <PageHeader
        title="Contracts & Vault"
        meta={`${plural(count, "folder")} · ${plural(total, "file")}${encrypted ? " · encrypted at rest" : ""}`}
        actions={
          <>
            <Button variant="secondary" icon="folderPlus" onClick={() => setNaming({})}>
              Create folder
            </Button>
            {count > 0 && (
              <Button icon="upload" disabled={full} title={full ? "Your storage is full" : undefined} onClick={() => setUpload(true)}>
                Upload
              </Button>
            )}
          </>
        }
      />
      <StorageMeter />
      {count === 0 ? (
        <EmptyState className="rounded-card bg-card">No folders yet. Use Create folder to make one for your documents.</EmptyState>
      ) : (
        <ul aria-label="Folders" className="pm-stagger m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))] gap-4 p-0">
          {folders.map((f) => (
            <li key={f.key} className="flex flex-col">
              <FolderCard href={`/vault/${f.slug}`} name={f.name} count={f.count} sizeBytes={f.sizeBytes} updated={f.updated} corner />
            </li>
          ))}
          {own.map((f) => (
            // A card moves on hover (its own stacking context): lift it while its menu is open, above the next cards.
            <li key={f.id} className="relative flex flex-col has-[[aria-expanded=true]]:z-30">
              <FolderCard href={`/vault/${f.id}`} name={f.name} owner={f.ownerName} count={f.count} sizeBytes={f.sizeBytes} updated={f.updated} corner={!f.canManage} />
              {f.canManage && (
                <div className="absolute right-[22px] top-[32px]">
                  <FolderMenu onBlue name={f.name} onRename={() => setNaming({ folder: f })} onDelete={() => setRemoving(f)} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <Presence value={upload}>{() => <UploadModal folders={folders} own={own} employees={employees} me={me} limits={limits} onClose={() => setUpload(false)} />}</Presence>
      <Presence value={naming}>{(n) => <FolderNameDialog folder={n.folder} onClose={() => setNaming(null)} />}</Presence>
      <ConfirmDialog
        open={!!removing}
        title={`Delete ${removing?.name ?? "this folder"}?`}
        body={removing?.count ? `Its ${plural(removing.count, "file")} (${formatBytes(removing.sizeBytes)}) are deleted too, for everyone. The audit log records the deletion.` : "It's empty. The audit log records the deletion."}
        confirmLabel="Delete folder"
        pending={remove.pending}
        onConfirm={() => removing && void remove.run({ id: removing.id })}
        onClose={() => setRemoving(null)}
      />
    </Page>
  );
}
