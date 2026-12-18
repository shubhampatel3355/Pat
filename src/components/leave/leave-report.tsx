"use client";

import { useMemo, useState } from "react";
import { formatDate } from "@/lib/dates";
import { fmtDays, GENDER_LABEL, LEAVE_ALLOTMENT, MONTH_NAMES, toCsv, uncappedTypes } from "@/lib/leave";
import type { LeaveEmployeeDto } from "@/server/services/leave";
import { Avatar } from "../ui/bits";
import { Button } from "../ui/button";
import { cn } from "../ui/cn";
import { Icon } from "../ui/icon";
import { useToast } from "../ui/toast";
import type { LeaveModel } from "./model";

const pad2 = (n: number) => String(n).padStart(2, "0");
const SELECT = "h-10 cursor-pointer rounded-pill border-0 bg-surface px-3.5 text-[13px] text-ink shadow-raised outline-none focus:shadow-focus";

interface Filters {
  month: string;
  year: string;
  dept: string;
  type: string;
  emp: string;
}

interface Cell {
  na: boolean;
  taken: number;
  bal: number | null;
}

interface ReportRow {
  e: LeaveEmployeeDto;
  cells: Map<string, Cell>;
  total: number;
  last: string;
  /** More paid and unpaid leave taken in the year than the policy allots (poor attendance). */
  over: boolean;
}

const OVER_TIP = `Over the ${LEAVE_ALLOTMENT} days of leave allotted a year (12 paid + 20 unpaid): the poor attendance policy applies`;

type SortKey = string;

/** "Who has taken leave": days taken and what's left, per person and leave type, with filters and a CSV export. */
export function LeaveReport({ m, onOpenHistory }: { m: LeaveModel; onOpenHistory: (userId: string) => void }) {
  const { show } = useToast();
  const thisYear = m.today.slice(0, 4);
  const blank: Filters = { month: "All", year: thisYear, dept: "All", type: "All", emp: "All" };
  const [f, setF] = useState<Filters>(blank);
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ k: SortKey; d: 1 | -1 }>({ k: "name", d: 1 });
  // Types that are turned off and were never used would only add empty columns.
  const types = useMemo(() => m.data.types.filter((t) => t.active || t.used), [m.data.types]);
  // Menstrual Leave isn't counted toward the yearly allotment.
  const uncapped = useMemo(() => uncappedTypes(m.data.types), [m.data.types]);

  const years = useMemo(() => {
    const ys = new Set([thisYear, String(Number(thisYear) - 1), ...m.data.requests.map((r) => r.from.slice(0, 4))]);
    return [...ys].sort().reverse();
  }, [m.data.requests, thisYear]);
  const departments = useMemo(() => [...new Set(m.data.employees.map((e) => e.department).filter((d): d is string => !!d))].sort(), [m.data.employees]);

  const prefix = f.month === "All" ? f.year : `${f.year}-${f.month}`;
  const isCurrent = f.year === thisYear;
  const needle = q.trim().toLowerCase();

  const rows = useMemo(() => {
    const out: ReportRow[] = [];
    for (const e of m.data.employees) {
      if (f.dept !== "All" && e.department !== f.dept) continue;
      if (f.emp !== "All" && e.id !== f.emp) continue;
      if (needle && !e.name.toLowerCase().includes(needle)) continue;
      const cells = new Map<string, Cell>();
      for (const t of types) {
        const na = !!t.gender && t.gender !== e.gender;
        cells.set(t.id, { na, taken: na ? 0 : m.book.taken(e.id, t.id, prefix), bal: na || !isCurrent ? null : m.book.balance(t, e.id).left });
      }
      const total = f.type === "All" ? [...cells.values()].reduce((n, c) => n + c.taken, 0) : (cells.get(f.type)?.taken ?? 0);
      if (f.type !== "All" && total === 0) continue;
      out.push({ e, cells, total, last: m.book.lastLeave(e.id), over: m.book.allotmentTaken(e.id, f.year, uncapped) > LEAVE_ALLOTMENT });
    }
    const value = (r: ReportRow): string | number => {
      if (sort.k === "name") return r.e.name;
      if (sort.k === "gender") return r.e.gender ? GENDER_LABEL[r.e.gender] : "";
      if (sort.k === "dept") return r.e.department ?? "";
      if (sort.k === "total") return r.total;
      if (sort.k === "last") return r.last;
      const c = r.cells.get(sort.k.slice(2));
      if (!c || c.na) return -1;
      return sort.k.startsWith("T:") ? c.taken : (c.bal ?? -1);
    };
    return out.sort((a, b) => {
      const x = value(a);
      const y = value(b);
      const by = typeof x === "string" ? x.localeCompare(String(y)) : x - (y as number);
      return by * sort.d || a.e.name.localeCompare(b.e.name);
    });
  }, [m, f, needle, prefix, isCurrent, types, uncapped, sort]);

  const period = `${f.month === "All" ? "" : `${MONTH_NAMES[Number(f.month) - 1]} `}${f.year}`;
  const grid = `minmax(190px,1.3fr) 76px 108px ${types.length ? `repeat(${types.length * 2},62px) ` : ""}92px 124px`;
  const minWidth = 590 + types.length * 124 + (types.length * 2 + 4) * 12 + 60;
  const set = (k: keyof Filters) => (e: React.ChangeEvent<HTMLSelectElement>) => setF((x) => ({ ...x, [k]: e.target.value }));

  const heads: { k: SortKey; label: string; tip: string; left?: boolean }[] = [
    { k: "name", label: "Employee", tip: "Employee", left: true },
    { k: "gender", label: "Gender", tip: "Gender", left: true },
    { k: "dept", label: "Department", tip: "Department", left: true },
    ...types.flatMap((t) => [
      { k: `T:${t.id}`, label: "Taken", tip: `${t.name}: days taken` },
      { k: `B:${t.id}`, label: "Balance", tip: `${t.name}: balance left` },
    ]),
    { k: "total", label: "Total days", tip: "Total days" },
    { k: "last", label: "Last leave", tip: "Last leave" },
  ];
  const sortBy = (k: SortKey) => setSort((s) => (s.k === k ? { k, d: s.d === 1 ? -1 : 1 } : { k, d: ["name", "gender", "dept"].includes(k) ? 1 : -1 }));

  const exportCsv = () => {
    const head = ["Employee", "Gender", "Department", ...types.flatMap((t) => [`${t.name} taken`, `${t.name} balance`]), "Total days taken", "Last leave date", `Over the ${LEAVE_ALLOTMENT}-day allotment`];
    const body = rows.map((r) => [
      r.e.name,
      r.e.gender ? GENDER_LABEL[r.e.gender] : "",
      r.e.department ?? "",
      ...types.flatMap((t) => {
        const c = r.cells.get(t.id)!;
        return c.na ? ["N/A", "N/A"] : [fmtDays(c.taken), c.bal === null ? "" : fmtDays(c.bal)];
      }),
      fmtDays(r.total),
      r.last,
      r.over ? "Yes" : "",
    ]);
    const url = URL.createObjectURL(new Blob([toCsv([head, ...body])], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `leave-report-${period.replace(/\s+/g, "-").toLowerCase()}.csv`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    show(`Exported ${rows.length} employee${rows.length === 1 ? "" : "s"} · CSV opens in Excel`);
  };

  const filter = (label: string, k: keyof Filters, options: { v: string; label: string }[]) => (
    <label className="flex flex-col gap-1">
      <span className="text-[11px] text-muted">{label}</span>
      <select value={f[k]} onChange={set(k)} className={SELECT}>
        {options.map((o) => (
          <option key={o.v} value={o.v}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <section aria-label="Who has taken leave" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-muted">Search by name</span>
          <span className="flex h-10 items-center gap-2 rounded-pill bg-surface px-3.5 shadow-inset">
            <Icon name="search" size={15} className="text-muted" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Employee name" className="w-[150px] border-0 bg-transparent text-[13px] outline-none" />
          </span>
        </label>
        {filter("Month", "month", [{ v: "All", label: "All months" }, ...MONTH_NAMES.map((name, i) => ({ v: pad2(i + 1), label: name }))])}
        {filter(
          "Year",
          "year",
          years.map((y) => ({ v: y, label: y })),
        )}
        {filter("Department", "dept", [{ v: "All", label: "All departments" }, ...departments.map((d) => ({ v: d, label: d }))])}
        {filter("Leave type", "type", [{ v: "All", label: "All leave types" }, ...types.map((t) => ({ v: t.id, label: t.name }))])}
        {filter("Employee", "emp", [{ v: "All", label: "All employees" }, ...m.data.employees.map((e) => ({ v: e.id, label: e.name }))])}
        <Button
          variant="surface"
          onClick={() => {
            setF(blank);
            setQ("");
          }}
        >
          Reset
        </Button>
        <Button icon="download" iconSize={14} onClick={exportCsv} disabled={!rows.length}>
          Export CSV
        </Button>
      </div>

      <span className="text-xs text-muted">
        {rows.length} of {m.data.employees.length} employees · {period}
        {f.type === "All" ? "" : ` · ${m.type.get(f.type)?.name ?? ""}`}
      </span>

      <div className="pm-scroll-x overflow-x-auto rounded-card bg-card p-2">
        <div role="table" aria-label="Leave taken and balance by employee" className="flex flex-col gap-1" style={{ minWidth }}>
          {types.length > 0 && (
            <div aria-hidden="true" className="grid gap-3 px-3 text-xs font-medium" style={{ gridTemplateColumns: grid }}>
              <span className="col-span-3" />
              {types.map((t) => (
                <span key={t.id} title={t.name} className="col-span-2 truncate rounded-pill bg-chip-2 px-1.5 py-1 text-center">
                  {t.name}
                </span>
              ))}
              <span className="col-span-2" />
            </div>
          )}
          <div role="row" className="grid h-10 items-center gap-3 px-3 text-xs font-medium text-muted" style={{ gridTemplateColumns: grid }}>
            {heads.map((h) => {
              const active = sort.k === h.k;
              return (
                <span key={h.k} role="columnheader" aria-sort={active ? (sort.d === 1 ? "ascending" : "descending") : "none"} className={h.left ? "text-left" : "text-center"}>
                  <button type="button" onClick={() => sortBy(h.k)} title={h.tip} aria-label={`Sort by ${h.tip.replace(": ", " ")}`} className="whitespace-nowrap rounded-lg border-0 bg-transparent px-1 py-0.5 text-xs font-medium text-ink hover:bg-raised/55">
                    {h.label} {active ? (sort.d === 1 ? "↑" : "↓") : ""}
                  </button>
                </span>
              );
            })}
          </div>
          {rows.map((r) => (
            <div key={r.e.id} role="row" className="grid min-h-14 items-center gap-3 rounded-row bg-surface px-3 text-[13px] transition-shadow hover:shadow-hover" style={{ gridTemplateColumns: grid }}>
              <span role="cell" className="min-w-0">
                <button type="button" onClick={() => onOpenHistory(r.e.id)} aria-label={`View ${r.e.name}'s leave history`} className="flex w-full min-w-0 items-center gap-2.5 border-0 bg-transparent p-0 text-left">
                  <Avatar initials={r.e.initials} />
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate font-medium text-link">{r.e.name}</span>
                    <span className="truncate text-[11px] text-muted">{r.e.title}</span>
                  </span>
                </button>
              </span>
              <span role="cell">{r.e.gender ? GENDER_LABEL[r.e.gender] : "—"}</span>
              <span role="cell" className="truncate">
                {r.e.department ?? "—"}
              </span>
              {types.flatMap((t) => {
                const c = r.cells.get(t.id)!;
                return [
                  <span key={`${t.id}T`} role="cell" title={c.na ? `${t.name} is not applicable` : `${t.name}: ${fmtDays(c.taken)} taken`} className={cn("text-center", c.na ? "text-muted" : c.taken > 0 && "font-medium")}>
                    {c.na ? "—" : fmtDays(c.taken)}
                  </span>,
                  <span
                    key={`${t.id}B`}
                    role="cell"
                    title={c.na ? `${t.name} is not applicable` : c.bal === null ? "Balance shows for the current year" : `${t.name}: ${fmtDays(c.bal)} left`}
                    className={cn("text-center", c.na ? "text-muted" : c.bal !== null && c.bal <= 0 && "text-danger-ink")}
                  >
                    {c.na || c.bal === null ? "—" : fmtDays(c.bal)}
                  </span>,
                ];
              })}
              <span role="cell" className="flex flex-col items-center justify-center gap-0.5 text-center font-medium" title={r.over ? OVER_TIP : undefined}>
                {fmtDays(r.total)}
                {r.over && <span className="rounded-pill bg-[rgba(201,60,55,.14)] px-1.5 text-[10px] font-medium leading-4 text-danger-ink">Over {LEAVE_ALLOTMENT}</span>}
              </span>
              <span role="cell" className="text-center">
                {r.last ? formatDate(r.last) : "—"}
              </span>
            </div>
          ))}
          {rows.length === 0 && <div className="p-10 text-center text-[13px] text-muted">No employees match these filters.</div>}
        </div>
      </div>
    </section>
  );
}
