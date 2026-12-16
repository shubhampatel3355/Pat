"use client";

import { useState } from "react";
import { formatDate, formatDayMonth } from "@/lib/dates";
import { backOn, formatRange, isSunday, MONTH_NAMES } from "@/lib/leave";
import type { LeaveRequestDto } from "@/server/services/leave";
import { Avatar } from "../ui/bits";
import { cn } from "../ui/cn";
import type { LeaveModel } from "./model";

const pad2 = (n: number) => String(n).padStart(2, "0");
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const NAV_BUTTON = "hit-44 h-9 rounded-pill border-0 bg-surface text-[13px] font-medium transition-colors hover:bg-raised";

const shiftMonth = (ym: string, by: number) => {
  const [y, mo] = ym.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, mo - 1 + by, 1));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}`;
};

/** "Who is on leave": the month at a glance, then who is away today and this week. */
export function LeaveCalendar({ m, onOpenHistory }: { m: LeaveModel; onOpenHistory: (userId: string) => void }) {
  const [ym, setYm] = useState(m.today.slice(0, 7));
  const [y, mo] = ym.split("-").map(Number) as [number, number];
  const daysInMonth = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const lead = (new Date(Date.UTC(y, mo - 1, 1)).getUTCDay() + 6) % 7;
  const types = m.data.types;

  const person = (r: LeaveRequestDto) => {
    const e = m.emp.get(r.userId)!;
    const t = m.type.get(r.typeId)!;
    return (
      <button
        key={r.id}
        type="button"
        onClick={() => onOpenHistory(e.id)}
        className="flex items-center gap-2.5 rounded-row border-0 bg-surface p-2.5 text-left transition-colors hover:bg-field"
      >
        <Avatar initials={e.initials} size={36} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-[13px] font-medium">{e.name}</span>
          <span className="text-xs text-muted">
            {formatRange(r.from, r.to)} · Back on {formatDate(backOn(r.to, m.holidays))}
          </span>
        </span>
        <span className="flex items-center gap-1.5 text-xs">
          <span className="h-2 w-2 rounded-pill" style={{ background: t.color }} />
          {t.name}
        </span>
      </button>
    );
  };
  const today = m.onLeave(m.today);
  const week = m.onLeaveBetween(m.week[0], m.week[1]);

  return (
    <section aria-label="Team leave calendar" className="flex flex-col gap-3">
      <div className="flex flex-col gap-3 rounded-card bg-card p-4 shadow-raised">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setYm((v) => shiftMonth(v, -1))} aria-label="Previous month" className={cn(NAV_BUTTON, "w-9 text-base")}>
              ‹
            </button>
            <span aria-live="polite" className="min-w-[150px] text-center text-lg font-normal">
              {MONTH_NAMES[mo - 1]} {y}
            </span>
            <button type="button" onClick={() => setYm((v) => shiftMonth(v, 1))} aria-label="Next month" className={cn(NAV_BUTTON, "w-9 text-base")}>
              ›
            </button>
            <button type="button" onClick={() => setYm(m.today.slice(0, 7))} className={cn(NAV_BUTTON, "px-3.5")}>
              Today
            </button>
          </div>
          <ul aria-label="Leave type colours" className="m-0 flex list-none flex-wrap gap-x-3.5 gap-y-1.5 p-0 text-xs">
            <li className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded bg-primary-tint shadow-[inset_0_0_0_1px_var(--color-primary)]" />
              Holiday
            </li>
            {types.map((t) => (
              <li key={t.id} className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded" style={{ background: t.color }} />
                {t.name}
              </li>
            ))}
          </ul>
        </div>
        <div className="pm-scroll-x overflow-x-auto">
          <div className="flex min-w-[560px] flex-col gap-1">
            <div aria-hidden="true" className="grid grid-cols-7 gap-1 text-center text-xs font-medium text-muted">
              {WEEKDAYS.map((w) => (
                <span key={w}>{w}</span>
              ))}
            </div>
            <div className="grid grid-cols-7 gap-1">
              {Array.from({ length: lead }, (_, i) => (
                <div key={`blank-${i}`} aria-hidden="true" />
              ))}
              {Array.from({ length: daysInMonth }, (_, i) => {
                const date = `${ym}-${pad2(i + 1)}`;
                const sunday = isSunday(date);
                const holiday = m.holidayName.get(date);
                const away = sunday ? [] : m.onLeave(date);
                const isToday = date === m.today;
                return (
                  <div
                    key={date}
                    role="group"
                    aria-label={`${formatDate(date)}${holiday ? `, holiday: ${holiday}` : ""}${away.length ? `, ${away.length} on leave` : ""}`}
                    className={cn(
                      "flex min-h-[92px] min-w-0 flex-col gap-1 rounded-[14px] p-1.5",
                      holiday ? "bg-primary-tint" : sunday ? "bg-chip-2" : "bg-surface",
                      isToday ? "shadow-[0_0_0_2px_var(--color-primary)]" : "shadow-[inset_0_1px_0_rgba(255,255,255,.7)]",
                    )}
                  >
                    <span className={cn("text-xs", isToday ? "font-semibold text-primary" : sunday ? "text-muted" : "")}>{i + 1}</span>
                    {holiday && (
                      <span title={holiday} className="truncate text-[10px] font-medium leading-[13px] text-primary">
                        {holiday}
                      </span>
                    )}
                    {away.slice(0, 3).map((r) => {
                      const e = m.emp.get(r.userId)!;
                      const t = m.type.get(r.typeId)!;
                      return (
                        <button
                          key={r.id}
                          type="button"
                          onClick={() => onOpenHistory(e.id)}
                          title={`${e.name} · ${t.name}`}
                          aria-label={`${e.name}, ${t.name}, ${formatDate(date)}`}
                          className="flex h-[22px] min-w-0 items-center rounded-lg border-0 pl-[9px] pr-1.5 text-left text-[11px] font-medium text-ink"
                          style={{ background: `${t.color}26`, boxShadow: `inset 3px 0 0 ${t.color}` }}
                        >
                          {e.initials}
                        </button>
                      );
                    })}
                    {away.length > 3 && (
                      <span
                        title={away
                          .slice(3)
                          .map((r) => m.emp.get(r.userId)?.name)
                          .join(", ")}
                        className="text-[11px] text-muted"
                      >
                        +{away.length - 3} more
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,340px),1fr))] gap-2">
        <section aria-label="On leave today" className="flex flex-col gap-2 rounded-[20px] bg-card p-4 shadow-raised">
          <h2 className="m-0 text-sm font-medium">On leave today · {formatDate(m.today)}</h2>
          {today.map(person)}
          {today.length === 0 && <span className="p-3.5 text-center text-[13px] text-muted">Everyone is in today.</span>}
        </section>
        <section aria-label="On leave this week" className="flex flex-col gap-2 rounded-[20px] bg-card p-4 shadow-raised">
          <h2 className="m-0 text-sm font-medium">
            On leave this week · {formatDayMonth(m.week[0])} – {formatDayMonth(m.week[1])}
          </h2>
          {week.map(person)}
          {week.length === 0 && <span className="p-3.5 text-center text-[13px] text-muted">No one is on leave this week.</span>}
        </section>
      </div>
    </section>
  );
}
