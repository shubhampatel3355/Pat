"use client";

import { useState } from "react";
import { formatDayMonth } from "@/lib/dates";
import { fmtDays, MONTH_NAMES } from "@/lib/leave";
import type { LeaveData } from "@/server/services/leave";
import { useLive, useRefreshOnChange } from "../shell/live";
import { Button } from "../ui/button";
import { cn } from "../ui/cn";
import { Icon } from "../ui/icon";
import { Page, PageHeader } from "../ui/page";
import { Segmented } from "../ui/segmented";
import { LeaveCalendar } from "./leave-calendar";
import { HistoryDrawer, NewRequestDrawer } from "./leave-drawers";
import { LeaveReport } from "./leave-report";
import { type LeaveFilter, LeaveRequests } from "./leave-requests";
import { HolidaysTab, LeaveTypesTab } from "./leave-setup";
import { uniquePeople, useLeaveModel } from "./model";

type Tab = "req" | "who" | "cal" | "hol" | "types";

/** Shown instead of the page to anyone who can't decide leave. */
export function LeaveBlocked() {
  return (
    <Page>
      <PageHeader title="Leave Management" />
      <div className="flex max-w-[560px] flex-col items-start gap-3 rounded-[20px] bg-card p-7 shadow-raised">
        <span className="flex h-12 w-12 items-center justify-center rounded-pill bg-surface text-primary">
          <Icon name="lock" size={20} />
        </span>
        <span className="text-xl font-normal">Leave Management is for approvers only</span>
        <span className="text-sm leading-5 text-muted">Only the Owner, Partner and Admin roles can open this section.</span>
      </div>
    </Page>
  );
}

export function LeaveScreen({ data, me }: { data: LeaveData; me: string }) {
  const m = useLeaveModel(data, me);
  // A new request (or a decision by another approver) shows up here without a reload.
  useRefreshOnChange(useLive().leave);
  const [tab, setTab] = useState<Tab>("req");
  const [newOpen, setNewOpen] = useState(false);
  const [historyOf, setHistoryOf] = useState<string | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  const [filter, setFilter] = useState<LeaveFilter>("PENDING");

  const { today, book, week } = m;
  const year = today.slice(0, 4);
  const month = today.slice(0, 7);
  const pending = data.requests.filter((r) => r.status === "PENDING");
  const forMe = pending.filter((r) => r.userId !== me);
  const awayToday = uniquePeople(m.onLeave(today));
  const awayWeek = uniquePeople(m.onLeaveBetween(week[0], week[1]));
  const takenIn = (prefix: string) => data.employees.reduce((n, e) => n + book.taken(e.id, null, prefix), 0);
  const noLeave = data.employees.filter((e) => book.taken(e.id, null, year) === 0);
  const names = (ids: string[]) => (ids.length ? ids.map((id) => m.emp.get(id)?.name).join(", ") : "Nobody");

  const cards = [
    { k: "Pending requests", v: String(pending.length), sub: forMe.length ? `${forMe.length} waiting for your decision` : "Nothing waiting on you", blue: true },
    { k: "On leave today", v: String(awayToday.length), sub: names(awayToday) },
    { k: "On leave this week", v: String(awayWeek.length), sub: `${formatDayMonth(week[0])} – ${formatDayMonth(week[1])}` },
    { k: "Days taken this month", v: fmtDays(takenIn(month)), sub: `${MONTH_NAMES[Number(month.slice(5)) - 1]} ${year}` },
    { k: "Days taken this year", v: fmtDays(takenIn(year)), sub: `Jan – Dec ${year}` },
    { k: "No leave this year", v: String(noLeave.length), sub: names(noLeave.map((e) => e.id)) },
  ];

  const tabs: { value: Tab; label: string }[] = [
    { value: "req", label: `Leave requests${pending.length ? ` · ${pending.length}` : ""}` },
    { value: "who", label: "Who has taken leave" },
    { value: "cal", label: "Who is on leave" },
    { value: "hol", label: "Holidays" },
    { value: "types", label: "Leave types" },
  ];

  return (
    <Page>
      <PageHeader
        title="Leave Management"
        meta={`${year} · ${data.employees.length} employees · any one approver's decision is final`}
        actions={
          <Button onClick={() => setNewOpen(true)} icon="plus">
            New request
          </Button>
        }
      />

      <section aria-label="Leave summary" className="pm-stagger grid grid-cols-[repeat(auto-fit,minmax(min(100%,190px),1fr))] gap-2">
        {cards.map((c) => (
          <div key={c.k} className={cn("flex min-h-28 flex-col gap-1.5 rounded-[20px] p-4", c.blue ? "bg-blue-hero text-white shadow-blue" : "bg-card shadow-raised")}>
            <span className="text-[13px] font-medium">{c.k}</span>
            <span className="text-4xl font-light leading-10 tracking-[-.02em]">{c.v}</span>
            <span className={cn("line-clamp-2 text-xs", c.blue ? "text-white/88" : "text-muted")} title={c.sub}>
              {c.sub}
            </span>
          </div>
        ))}
      </section>

      <Segmented label="Leave sections" options={tabs} value={tab} onChange={setTab} className="pm-scroll max-w-full overflow-x-auto overflow-y-hidden" />

      {tab === "req" && <LeaveRequests m={m} fresh={fresh} filter={filter} onFilter={setFilter} onOpenHistory={setHistoryOf} />}
      {tab === "who" && <LeaveReport m={m} onOpenHistory={setHistoryOf} />}
      {tab === "cal" && <LeaveCalendar m={m} onOpenHistory={setHistoryOf} />}
      {tab === "hol" && <HolidaysTab m={m} />}
      {tab === "types" && <LeaveTypesTab m={m} />}

      <NewRequestDrawer
        open={newOpen}
        m={m}
        onClose={() => setNewOpen(false)}
        onCreated={(id) => {
          setNewOpen(false);
          setTab("req");
          setFilter("PENDING");
          setFresh(id);
          setTimeout(() => setFresh(null), 1600);
        }}
      />
      <HistoryDrawer m={m} userId={historyOf} onClose={() => setHistoryOf(null)} />
    </Page>
  );
}
