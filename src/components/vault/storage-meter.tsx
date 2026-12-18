"use client";

import { useEffect, useRef } from "react";
import { storageFree, storageLevel, storageMessage, storagePercent, storageRatio, type StorageLevel } from "@/lib/storage-quota";
import { formatBytes } from "@/lib/upload-client";
import { useLive } from "../shell/live";
import { cn } from "../ui/cn";
import { Icon } from "../ui/icon";
import { useToast } from "../ui/toast";

const COLOR: Record<StorageLevel, string> = {
  ok: "var(--color-primary)",
  high: "#F5B73B",
  critical: "#E5484D",
  full: "#E5484D",
};
const RANK: Record<StorageLevel, number> = { ok: 0, high: 1, critical: 2, full: 3 };

/**
 * The signed-in person's storage (used, available, total and the share used), kept current by the shell: an upload
 * or delete on this page updates it at once, and the 15-second poll brings in changes made elsewhere. From 80% it
 * says so, and reaching 80%, 90% or full pops up a toast as well. `compact` for a folder's page.
 */
export function StorageMeter({ compact = false }: { compact?: boolean }) {
  const { storage } = useLive();
  const { show } = useToast();
  const level = storageLevel(storage);
  const message = storageMessage(storage);
  const shown = useRef<StorageLevel | null>(null);

  // Only a level reached while the page is open pops up; the banner below says it on arrival.
  useEffect(() => {
    if (shown.current !== null && RANK[level] > RANK[shown.current] && message) show(message, level === "high" ? "info" : "error");
    shown.current = level;
  }, [level, message, show]);

  const pct = storagePercent(storage);
  const width = `${Math.max(storage.usedBytes > 0 ? 1.5 : 0, storageRatio(storage) * 100)}%`;
  const bar = (
    <div
      role="progressbar"
      aria-label="Storage used"
      aria-valuemin={0}
      aria-valuemax={storage.quotaBytes}
      aria-valuenow={Math.min(storage.usedBytes, storage.quotaBytes)}
      aria-valuetext={`${formatBytes(storage.usedBytes)} of ${formatBytes(storage.quotaBytes)} used (${pct})`}
      className={cn("relative overflow-hidden rounded-pill bg-surface shadow-inset", compact ? "h-1.5" : "h-2.5")}
    >
      <span className="absolute inset-y-0 left-0 rounded-pill transition-[width,background-color] duration-600 ease-spring" style={{ width, background: COLOR[level] }} />
    </div>
  );
  const warning = message && (
    <p role={level === "high" ? "status" : "alert"} className="m-0 flex items-start gap-2 rounded-row px-3 py-2 text-xs leading-4 text-ink" style={{ background: `color-mix(in srgb, ${COLOR[level]} 14%, transparent)` }}>
      <Icon name="warning" size={14} color={COLOR[level]} className="mt-px flex-none" />
      <span>{message}</span>
    </p>
  );

  if (compact) {
    return (
      <section aria-label="Your storage" className="flex flex-col gap-2 rounded-[18px] bg-card px-4 py-3 shadow-raised">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-xs">
          <span className="font-medium">Your storage</span>
          <span className="text-muted">
            {formatBytes(storage.usedBytes)} of {formatBytes(storage.quotaBytes)} · <span style={{ color: level === "ok" ? undefined : COLOR[level] }}>{pct} used</span>
          </span>
        </div>
        {bar}
        {warning}
      </section>
    );
  }

  return (
    <section aria-label="Your storage" className="flex flex-col gap-3.5 rounded-[20px] bg-card p-4 shadow-raised sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <span className="flex items-center gap-3">
          <span className="flex h-10 w-10 flex-none items-center justify-center rounded-[14px] bg-surface">
            <Icon name="vault" size={18} />
          </span>
          <span className="flex flex-col gap-0.5">
            <span className="text-sm font-medium">Your storage</span>
            <span className="text-[11px] text-muted">Your uploads here and on invoices · {formatBytes(storage.quotaBytes)} each</span>
          </span>
        </span>
        <span className="text-[28px] font-light leading-8 tracking-[-.02em] tabular-nums" style={{ color: level === "ok" ? undefined : COLOR[level] }}>
          {pct}
        </span>
      </div>
      {bar}
      <dl className="m-0 grid grid-cols-3 gap-2">
        {(
          [
            ["Used", formatBytes(storage.usedBytes)],
            ["Available", formatBytes(storageFree(storage))],
            ["Total", formatBytes(storage.quotaBytes)],
          ] as const
        ).map(([label, value]) => (
          <div key={label} className="flex flex-col gap-0.5 rounded-row bg-surface px-3 py-2">
            <dt className="text-[11px] text-muted">{label}</dt>
            <dd className="m-0 text-[13px] tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {warning}
    </section>
  );
}
