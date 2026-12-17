"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type { WipRemark } from "@/generated/prisma/enums";
import { WIP_REMARKS } from "@/lib/constants";
import { groupIndian } from "@/lib/money";
import { savePref, WIP_VIEW_COOKIE } from "@/lib/prefs";
import { wipMatches, type WipView } from "@/lib/wip";
import { setRemarkAction } from "@/server/actions/wip";
import type { UserOption, WipRowDto } from "@/server/services/wip";
import { EmptyState } from "../ui/bits";
import { Button } from "../ui/button";
import { Icon } from "../ui/icon";
import { FreshValue } from "../ui/motion";
import { Page, PageHeader } from "../ui/page";
import { Segmented } from "../ui/segmented";
import { useAction } from "../ui/toast";
import { useDeepLink, useFreshRow } from "../ui/use-deep-link";
import { WipDrawer } from "./wip-drawer";
import { WipExport } from "./wip-export";
import { WipImport } from "./wip-import";
import { WipGrid, WipList } from "./wip-records";

export interface WipCard {
  title: string;
  icon: "target" | "trend" | "clock";
  value: string;
  tag: string;
  widthPct: number;
  sub: string;
  bg: string;
}

interface WipScreenProps {
  rows: WipRowDto[];
  cards: WipCard[];
  users: UserOption[];
  me: string;
  today: string;
  monthEnd: string;
  defaultClosure: string;
  canCreate: boolean;
  canInvoice: boolean;
  /** The saved layout (cookie), so the first render is already the right one. */
  initialView: WipView;
  /** People who can't edit every row may import only rows they're a broker on. */
  importOnlyMine: boolean;
}

const VIEWS = [
  {
    value: "grid",
    label: (
      <span className="flex items-center gap-1.5">
        <Icon name="grid" size={14} />
        <span className="max-sm:sr-only">Grid</span>
      </span>
    ),
  },
  {
    value: "list",
    label: (
      <span className="flex items-center gap-1.5">
        <Icon name="list" size={14} />
        <span className="max-sm:sr-only">List</span>
      </span>
    ),
  },
] as const satisfies readonly { value: WipView; label: React.ReactNode }[];

export function WipScreen({ rows, cards, users, me, today, monthEnd, defaultClosure, canCreate, canInvoice, initialView, importOnlyMine }: WipScreenProps) {
  const params = useSearchParams();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<WipRemark | "ALL">("ALL");
  const [view, setView] = useState<WipView>(initialView);
  const [drawer, setDrawer] = useState<{ open: boolean; row: WipRowDto | null }>(() => ({ open: params.get("new") === "1" && canCreate, row: null }));
  // A new key each time the import opens, so it starts empty.
  const [importer, setImporter] = useState({ open: false, key: 0 });
  const [fresh, setFresh] = useFreshRow(params.get("focus"));
  const remark = useAction(setRemarkAction);
  useDeepLink("/wip", "wip");

  // Typing stays quick on a long WIP: the cards follow the search a moment later.
  const search = useDeferredValue(query);
  const visible = useMemo(() => rows.filter((r) => wipMatches(r, search, filter)), [rows, search, filter]);
  const counts = useMemo(() => {
    const byRemark = new Map<WipRemark, number>();
    for (const r of rows) byRemark.set(r.remark, (byRemark.get(r.remark) ?? 0) + 1);
    return byRemark;
  }, [rows]);
  const filtered = Boolean(query.trim()) || filter !== "ALL";

  const changeView = (next: WipView) => {
    setView(next);
    savePref(WIP_VIEW_COOKIE, next);
  };
  const runRemark = remark.run;
  const onEdit = useCallback((row: WipRowDto) => setDrawer({ open: true, row }), []);
  const onRemark = useCallback(
    (row: WipRowDto, next: WipRemark) => {
      setFresh(row.id);
      void runRemark({ id: row.id, remark: next });
    },
    [runRemark, setFresh],
  );
  const records = { rows: visible, today, monthEnd, fresh, remarkPending: remark.pending, onEdit, onRemark };
  // Stable, so an open drawer doesn't re-run its focus handling whenever this screen re-renders.
  const closeDrawer = useCallback(() => setDrawer({ open: false, row: null }), []);
  const closeImport = useCallback(() => setImporter((s) => ({ ...s, open: false })), []);

  // After an import, the first new row glows and scrolls into view once the refreshed rows arrive.
  const arriving = useRef<string | null>(null);
  useEffect(() => {
    const id = arriving.current;
    if (!id || !rows.some((r) => r.id === id)) return;
    arriving.current = null;
    setFresh(id);
    requestAnimationFrame(() => document.getElementById(`wip-${id}`)?.scrollIntoView({ block: "center", behavior: "smooth" }));
  }, [rows, setFresh]);

  return (
    <Page>
      <PageHeader
        title="WIP"
        actions={
          <>
            {canCreate && (
              <Button variant="surface" icon="upload" onClick={() => setImporter((s) => ({ open: true, key: s.key + 1 }))}>
                Import
              </Button>
            )}
            <WipExport total={rows.length} shown={visible.length} query={search} remark={filter} />
            {canCreate && (
              <Button onClick={() => setDrawer({ open: true, row: null })}>
                {/* Phones show "+ New"; the full name is still read out. */}
                <span>
                  + New<span className="max-sm:sr-only"> Tenant / Lead</span>
                </span>
              </Button>
            )}
          </>
        }
      />

      <div className="pm-stagger grid grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))] gap-2">
        {cards.map((c) => (
          <div key={c.title} className="flex min-h-[150px] flex-col gap-2.5 rounded-[20px] p-[18px] text-white shadow-[inset_0_1px_0_rgba(255,255,255,.12),0_10px_28px_rgba(0,18,51,.22)]" style={{ background: c.bg }}>
            <div className="flex items-center gap-2.5">
              <span className="flex h-8 w-8 flex-none items-center justify-center rounded-pill bg-white/14">
                <Icon name={c.icon} size={14} color="#fff" />
              </span>
              <span className="flex-1 text-sm font-medium">{c.title}</span>
              <span className="text-xs text-white/88">{c.tag}</span>
            </div>
            <span className="text-[32px] font-semibold leading-9 tracking-[-.02em]">
              <FreshValue value={c.value} />
            </span>
            <div className="flex-1" />
            <div className="flex flex-col gap-1.5">
              <div className="relative h-1.5 rounded-pill bg-white/18" role="progressbar" aria-valuenow={Math.round(c.widthPct)} aria-valuemin={0} aria-valuemax={100} aria-label={c.title}>
                <span className="absolute inset-y-0 left-0 rounded-pill bg-white transition-[width] duration-600 ease-spring" style={{ width: `${c.widthPct}%` }} />
              </div>
              <span className="text-xs text-white/88">{c.sub}</span>
            </div>
          </div>
        ))}
      </div>

      {/* Phones: the search on its own line, then the filter, the count and the layout switch. */}
      <div className="flex flex-wrap items-center gap-2">
        <div role="search" aria-label="WIP rows" className="flex h-10 min-w-0 flex-[1_1_100%] items-center gap-2 rounded-pill bg-surface pl-3.5 pr-1.5 shadow-inset sm:max-w-[420px] sm:flex-[1_1_260px]">
          <Icon name="search" size={15} color="var(--color-muted)" />
          <input
            aria-label="Search WIP"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && query) {
                e.preventDefault();
                setQuery("");
              }
            }}
            placeholder="Tenant, building, location or broker"
            enterKeyHint="search"
            className="h-full min-w-0 flex-1 border-0 bg-transparent text-[13px] outline-none"
          />
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              title="Clear search"
              onClick={() => setQuery("")}
              className="hit-44 flex h-7 w-7 flex-none animate-pop-in items-center justify-center rounded-pill border-0 bg-chip-2 text-muted transition-colors hover:bg-raised hover:text-ink"
            >
              <Icon name="close" size={11} strokeWidth={2.2} />
            </button>
          )}
        </div>
        <select
          aria-label="Filter by remark"
          value={filter}
          onChange={(e) => setFilter(e.target.value as WipRemark | "ALL")}
          className="hit-44 h-10 min-w-0 cursor-pointer rounded-pill border-0 bg-surface px-3.5 text-[13px] text-ink shadow-raised outline-none focus:shadow-focus max-sm:flex-1"
        >
          <option value="ALL">All remarks · {rows.length}</option>
          {WIP_REMARKS.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label} · {counts.get(r.value) ?? 0}
            </option>
          ))}
        </select>
        <div className="ml-auto flex items-center gap-3">
          <span className="whitespace-nowrap text-xs tabular-nums text-muted" aria-live="polite">
            {filtered ? `${groupIndian(String(visible.length))} of ${groupIndian(String(rows.length))}` : `${groupIndian(String(rows.length))} ${rows.length === 1 ? "row" : "rows"}`}
          </span>
          <div className="flex items-center">
            <Segmented label="Layout" options={VIEWS} value={view} onChange={changeView} />
          </div>
        </div>
      </div>

      {/* Keyed by layout, so switching plays the arrival once (cards one after another, the table as a whole). */}
      <div key={view} className={view === "list" ? "animate-item-in" : undefined}>
        {visible.length === 0 ? (
          <EmptyState className="rounded-card bg-card">
            {rows.length ? (
              <>
                No WIP rows match.{" "}
                <button
                  type="button"
                  onClick={() => {
                    setQuery("");
                    setFilter("ALL");
                  }}
                  className="border-0 bg-transparent p-0 text-link underline-offset-2 hover:underline"
                >
                  Clear the search and filter
                </button>
              </>
            ) : canCreate ? (
              "No WIP entries yet. Add your first tenant / lead, or import them from a file."
            ) : (
              "No WIP entries yet."
            )}
          </EmptyState>
        ) : view === "grid" ? (
          <WipGrid {...records} />
        ) : (
          <WipList {...records} />
        )}
      </div>

      <WipDrawer
        open={drawer.open}
        row={drawer.row}
        users={users}
        me={me}
        defaultClosure={defaultClosure}
        canInvoice={canInvoice}
        onClose={closeDrawer}
        onSaved={(id) => {
          setDrawer({ open: false, row: null });
          if (id) setFresh(id);
        }}
      />
      {canCreate && (
        <WipImport
          key={importer.key}
          open={importer.open}
          mustIncludeMe={importOnlyMine}
          onClose={closeImport}
          onImported={(ids) => {
            closeImport();
            // Clear the search and filter so the new rows are on screen.
            setQuery("");
            setFilter("ALL");
            arriving.current = ids[0] ?? null;
          }}
        />
      )}
    </Page>
  );
}
