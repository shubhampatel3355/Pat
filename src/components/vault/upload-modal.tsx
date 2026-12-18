"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import type { FolderKey } from "@/generated/prisma/enums";
import { noRoomFor, storageFree, storageLevel, storageMessage } from "@/lib/storage-quota";
import { formatBytes, UPLOAD_ACCEPT, UPLOAD_TYPES_LABEL, uploadFiles, uploadSummary } from "@/lib/upload-client";
import type { FolderCardDto, OwnFolderCardDto } from "@/server/services/vault";
import type { UserOption } from "@/server/services/wip";
import { useLive } from "../shell/live";
import { inputClass, LABEL } from "../ui/field";
import { Icon } from "../ui/icon";
import { Modal } from "../ui/overlay";
import { useToast } from "../ui/toast";

export interface UploadLimits {
  maxMb: number;
  /** ClamAV is configured, so uploads are scanned. */
  scanned: boolean;
}

/** A section ("section:CLIENT_DOCUMENTS") or someone's own folder ("folder:<id>"). */
type Target = `section:${FolderKey}` | `folder:${string}`;

/**
 * "Upload to" picker (prototype vfUp): choose a folder — a section, or a folder someone made (and for Employee
 * Documents, whose documents) — then files.
 */
export function UploadModal({
  folders,
  own = [],
  initial,
  employees,
  me,
  limits,
  onClose,
}: {
  folders: FolderCardDto[];
  own?: OwnFolderCardDto[];
  initial?: FolderKey;
  /** Present when the viewer may file documents for any employee. */
  employees: UserOption[] | null;
  me: string;
  limits: UploadLimits;
  onClose: () => void;
}) {
  const router = useRouter();
  const { show } = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [target, setTarget] = useState<Target>(initial ? `section:${initial}` : folders[0] ? `section:${folders[0].key}` : `folder:${own[0]?.id ?? ""}`);
  const [owner, setOwner] = useState(me);
  const [busy, setBusy] = useState(false);
  const { storage } = useLive();
  const full = storageLevel(storage) === "full";
  const options = [
    ...folders.map((f) => ({ target: `section:${f.key}` as Target, name: f.name, owner: null as string | null, count: f.count, href: `/vault/${f.slug}` })),
    ...own.map((f) => ({ target: `folder:${f.id}` as Target, name: f.name, owner: f.ownerName, count: f.count, href: `/vault/${f.id}` })),
  ];
  const folder = options.find((o) => o.target === target) ?? options[0]!;
  const employeeDocs = target === "section:EMPLOYEE_DOCUMENTS";

  const upload = async (list: FileList | null) => {
    const files = Array.from(list ?? []);
    if (!files.length) return;
    // The server checks again; this saves sending files that can't fit.
    const noRoom = noRoomFor(
      files.map((f) => f.size),
      storage,
    );
    if (noRoom) return show(noRoom, "error");
    setBusy(true);
    const res = target.startsWith("folder:")
      ? await uploadFiles(files, { vaultFolderId: target.slice("folder:".length) })
      : await uploadFiles(files, { folder: target.slice("section:".length) as FolderKey, ownerUserId: employeeDocs ? owner : undefined });
    setBusy(false);
    const summary = uploadSummary(res, folder.name);
    if (summary) show(summary.message, summary.tone);
    if (res.files.length) {
      onClose();
      router.push(`${folder.href}?fresh=${res.files.map((f) => f.id).join(",")}`);
      router.refresh();
    }
  };

  return (
    <Modal open onClose={onClose} title="Upload to" width={440}>
      <div role="radiogroup" aria-label="Folder" className="-mx-1 flex max-h-[min(46vh,380px)] flex-col gap-1 overflow-y-auto px-1 py-0.5">
        {options.map((f) => {
          const active = f.target === target;
          return (
            <button
              key={f.target}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => setTarget(f.target)}
              className="flex min-h-12 items-center gap-2.5 rounded-row border-0 px-3 py-1.5 text-left text-sm"
              style={{ background: active ? "var(--color-raised)" : "var(--color-surface)", boxShadow: active ? "0 0 0 1.5px var(--color-primary)" : "none" }}
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-primary">
                <Icon name="folder" size={15} color="#fff" />
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{f.name}</span>
                {f.owner && <span className="truncate text-[11px] text-muted">{f.owner}</span>}
              </span>
              <span className="text-xs text-muted">
                {f.count} file{f.count === 1 ? "" : "s"}
              </span>
            </button>
          );
        })}
      </div>
      {employeeDocs && employees && (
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
      {full && (
        <p role="alert" className="m-0 rounded-row px-3 py-2 text-xs leading-4" style={{ background: "color-mix(in srgb, #E5484D 14%, transparent)" }}>
          {storageMessage(storage)}
        </p>
      )}
      <button
        type="button"
        disabled={busy || full}
        onClick={() => input.current?.click()}
        className="hit-44 flex h-11 items-center justify-center gap-2 rounded-pill border-0 bg-primary text-sm font-medium text-white shadow-primary hover:bg-primary-hover disabled:bg-steel"
      >
        <Icon name="upload" size={15} />
        {busy ? "Uploading…" : "Choose files"}
      </button>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept={UPLOAD_ACCEPT}
        onChange={(e) => {
          void upload(e.target.files);
          e.target.value = "";
        }}
      />
      <span className="text-center text-[11px] text-muted">
        {UPLOAD_TYPES_LABEL} · up to {limits.maxMb} MB each{limits.scanned ? " · virus-scanned before saving" : ""} · {formatBytes(storageFree(storage))} of your storage free
      </span>
    </Modal>
  );
}
