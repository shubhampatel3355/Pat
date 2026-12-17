"use client";

import { useCallback, useState } from "react";
import type { WipRemark } from "@/generated/prisma/enums";
import { Button } from "../ui/button";
import { Icon } from "../ui/icon";
import { useDismiss } from "../ui/use-dismiss";
import { useDownload } from "../ui/use-download";

type Format = "xlsx" | "csv";

const FORMATS: { format: Format; label: string; hint: string }[] = [
  { format: "xlsx", label: "Excel (.xlsx)", hint: "Formatted, with filters" },
  { format: "csv", label: "CSV (.csv)", hint: "Plain text, any app" },
];

const ITEM = "flex min-h-11 items-center gap-2.5 rounded-[14px] border-0 bg-transparent px-2 py-1 text-left text-sm text-ink transition-colors hover:bg-raised/70 disabled:cursor-wait disabled:opacity-60";

/**
 * Export menu: every row the person can see, or only the rows the search and remark filter show (offered only
 * while a filter is on). The server applies the same filter (wipMatches), so the file matches the screen.
 */
export function WipExport({ total, shown, query, remark }: { total: number; shown: number; query: string; remark: WipRemark | "ALL" }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ref = useDismiss(open, close);
  const { download, pending } = useDownload();
  const q = query.trim();
  const filtered = Boolean(q) || remark !== "ALL";

  const run = (format: Format, onlyShown: boolean) => {
    close();
    const params = new URLSearchParams({ format });
    if (onlyShown) {
      if (q) params.set("q", q);
      if (remark !== "ALL") params.set("remark", remark);
    }
    void download(`/api/wip/export?${params}`, `Pat-Michaels-WIP.${format}`, "export");
  };

  const groups = [
    { label: `All rows · ${total}`, onlyShown: false, empty: total === 0 },
    ...(filtered ? [{ label: `Filtered rows · ${shown}`, onlyShown: true, empty: shown === 0 }] : []),
  ];

  return (
    <div ref={ref} className="relative">
      <Button variant="surface" icon="download" loading={pending === "export"} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {pending === "export" ? "Exporting…" : "Export"}
        <Icon name="chevronDown" size={12} strokeWidth={2} className={open ? "rotate-180 transition-transform" : "transition-transform"} />
      </Button>
      {open && (
        <div
          role="menu"
          aria-label="Export WIP"
          className="glass-menu absolute left-0 top-12 z-40 flex w-[250px] origin-top-left animate-pop-in flex-col gap-0.5 rounded-[20px] p-2 shadow-glass sm:left-auto sm:right-0 sm:origin-top-right"
        >
          {groups.map((g) => (
            <div key={g.label} role="group" aria-label={g.label} className="flex flex-col gap-0.5">
              <span className="px-2.5 pb-1 pt-1.5 text-[11px] text-muted">{g.label}</span>
              {FORMATS.map((f) => (
                <button
                  key={f.format}
                  type="button"
                  role="menuitem"
                  disabled={g.empty}
                  aria-label={`${g.onlyShown ? "Filtered rows" : "All rows"} as ${f.label}`}
                  onClick={() => run(f.format, g.onlyShown)}
                  className={ITEM}
                >
                  <span className="flex h-7 w-7 flex-none items-center justify-center rounded-pill bg-surface">
                    <Icon name="sheet" size={14} />
                  </span>
                  <span className="flex min-w-0 flex-col leading-tight">
                    <span>{f.label}</span>
                    <span className="text-[11px] text-muted">{f.hint}</span>
                  </span>
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
