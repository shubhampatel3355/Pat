"use client";

import { useState } from "react";
import { formatDate } from "@/lib/dates";
import { dayWord, fmtDays, formatRange, isMenstrual, LEAVE_STATUS, type LeaveStatus } from "@/lib/leave";
import { decideLeaveAction } from "@/server/actions/leave";
import type { LeaveRequestDto } from "@/server/services/leave";
import { Avatar, EmptyState, StatusPill } from "../ui/bits";
import { Button } from "../ui/button";
import { cn } from "../ui/cn";
import { inputClass, LABEL } from "../ui/field";
import { Modal } from "../ui/overlay";
import { ChoiceChips } from "../ui/segmented";
import { useAction } from "../ui/toast";
import type { LeaveModel } from "./model";

export type LeaveFilter = LeaveStatus | "ALL";

const FILTERS: { value: LeaveFilter; label: string }[] = [
  { value: "PENDING", label: "Pending" },
  { value: "APPROVED", label: "Approved" },
  { value: "REJECTED", label: "Rejected" },
  { value: "ALL", label: "All" },
];

/** The type's colour dot and name, on a grey pill. */
export function TypePill({ color, name }: { color: string; name: string }) {
  return (
    <span className="inline-flex h-7 items-center gap-[7px] whitespace-nowrap rounded-pill bg-chip-2 px-3 text-xs font-medium">
      <span className="h-2 w-2 rounded-pill" style={{ background: color }} />
      {name}
    </span>
  );
}

const SOFT_TONES = { chip: "bg-chip-2", card: "bg-card", surface: "bg-surface" } as const;

/** Grey pill on a light card (Reject, Edit, Delete): a shade off its card, white on hover. */
export function SoftButton({ className, tone = "chip", type = "button", ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { tone?: keyof typeof SOFT_TONES }) {
  return (
    <button
      type={type}
      className={cn(
        "hit-44 inline-flex items-center justify-center whitespace-nowrap rounded-pill border-0 font-medium text-ink transition-[background-color,scale] duration-(--duration-micro) hover:bg-raised active:scale-[.97] disabled:cursor-not-allowed disabled:opacity-60",
        SOFT_TONES[tone],
        className ?? "h-7 px-3 text-xs",
      )}
      {...rest}
    />
  );
}

function Fact({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-[11px] text-muted">{label}</span>
      <span className="text-[13px] font-medium">{value}</span>
      {sub && <span className="text-[11px] text-muted">{sub}</span>}
    </div>
  );
}

export function LeaveRequests({
  m,
  fresh,
  filter,
  onFilter,
  onOpenHistory,
}: {
  m: LeaveModel;
  fresh: string | null;
  filter: LeaveFilter;
  onFilter: (f: LeaveFilter) => void;
  onOpenHistory: (userId: string) => void;
}) {
  const [rejecting, setRejecting] = useState<LeaveRequestDto | null>(null);
  const [reason, setReason] = useState("");
  const [decided, setDecided] = useState<string | null>(null);
  const decide = useAction(decideLeaveAction, {
    onSuccess: () => {
      setRejecting(null);
      setReason("");
    },
    onError: () => setRejecting(null),
  });
  const run = (r: LeaveRequestDto, decision: "APPROVED" | "REJECTED", why = "") => {
    setDecided(r.id);
    void decide.run({ id: r.id, decision, reason: why });
  };

  const all = m.data.requests;
  const count = (f: LeaveFilter) => (f === "ALL" ? all.length : all.filter((r) => r.status === f).length);
  const rows = all.filter((r) => filter === "ALL" || r.status === filter);
  const rejectType = rejecting ? m.type.get(rejecting.typeId) : null;

  return (
    <section aria-label="Leave requests" className="flex flex-col gap-3">
      <ChoiceChips label="Filter requests by status" options={FILTERS.map((f) => ({ value: f.value, label: `${f.label} · ${count(f.value)}` }))} value={filter} onChange={onFilter} />
      <div className="flex flex-col gap-2">
        {rows.map((r) => {
          const e = m.emp.get(r.userId)!;
          const t = m.type.get(r.typeId)!;
          const st = LEAVE_STATUS[r.status];
          const days = m.book.daysOf(m.span.get(r.id)!).length;
          const bal = m.book.balance(t, r.userId, isMenstrual(t) ? r.from.slice(0, 7) : m.book.month);
          const own = r.userId === m.me;
          const busy = decide.pending && decided === r.id;
          return (
            <article
              key={r.id}
              id={`leave-${r.id}`}
              aria-label={`${e.name}, ${t.name}, ${st.label}`}
              className={cn("flex flex-col gap-3 rounded-[20px] p-4 shadow-raised transition-[background-color] duration-1000", fresh === r.id ? "bg-primary-tint" : "bg-surface")}
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <button type="button" onClick={() => onOpenHistory(e.id)} aria-label={`View ${e.name}'s leave history`} className="flex min-w-0 items-center gap-2.5 border-0 bg-transparent p-0 text-left">
                  <Avatar initials={e.initials} size={40} />
                  <span className="flex min-w-0 flex-col">
                    <span className="text-[15px] font-medium">{e.name}</span>
                    <span className="text-xs text-muted">
                      {e.title}
                      {e.department ? ` · ${e.department}` : ""}
                    </span>
                  </span>
                </button>
                <div className="flex flex-wrap items-center gap-1.5">
                  <TypePill color={t.color} name={t.name} />
                  <StatusPill color={st.color} className="h-7 px-3 text-xs">
                    {st.label}
                  </StatusPill>
                </div>
              </div>
              <div className="grid grid-cols-[repeat(auto-fit,minmax(130px,1fr))] gap-3">
                <Fact label="From" value={formatDate(r.from)} />
                <Fact label="To" value={formatDate(r.to)} />
                <Fact label="Number of days" value={dayWord(days)} />
                <Fact label="Applied on" value={formatDate(r.appliedOn)} />
                <Fact label={`Balance · ${t.name}`} value={`${fmtDays(bal.left)} of ${fmtDays(bal.of)} left`} sub={bal.unit} />
              </div>
              <div className="flex flex-col gap-0.5">
                <span className="text-[11px] text-muted">Reason</span>
                <span className="text-[13px] leading-[19px] [text-wrap:pretty]">{isMenstrual(t) ? "No reason needed" : r.reason || "—"}</span>
              </div>
              {r.status === "PENDING" && !own && (
                <div className="flex flex-wrap gap-2">
                  <Button onClick={() => run(r, "APPROVED")} loading={busy && !rejecting} disabled={decide.pending} aria-label={`Approve ${e.name}'s ${t.name}`}>
                    Approve
                  </Button>
                  <SoftButton
                    disabled={decide.pending}
                    onClick={() => {
                      setReason("");
                      setRejecting(r);
                    }}
                    aria-label={`Reject ${e.name}'s ${t.name}`}
                    className="h-10 px-5 text-[13px]"
                  >
                    Reject
                  </SoftButton>
                </div>
              )}
              {r.status === "PENDING" && own && <span className="text-xs text-muted">This is your own request, so another approver has to decide it.</span>}
              {r.status !== "PENDING" && (
                <span className="text-xs text-muted">
                  {r.status === "APPROVED" && !r.decidedBy ? "Approved automatically" : `${st.label} by ${r.decidedBy ?? "—"}`}
                  {r.decidedAt ? ` · ${r.decidedAt}` : ""}
                  {r.status === "REJECTED" ? (r.rejectionReason ? ` · ${r.rejectionReason}` : " · No reason given") : ""}
                </span>
              )}
            </article>
          );
        })}
        {rows.length === 0 && (
          <EmptyState className="rounded-[20px] bg-card text-sm">{filter === "PENDING" ? "All caught up. No requests are waiting for approval." : `No ${filter === "ALL" ? "" : `${LEAVE_STATUS[filter].label.toLowerCase()} `}requests.`}</EmptyState>
        )}
      </div>

      <Modal
        open={!!rejecting}
        onClose={() => setRejecting(null)}
        title="Reject leave request"
        subtitle={rejecting && rejectType ? `${m.emp.get(rejecting.userId)?.name} · ${rejectType.name} · ${formatRange(rejecting.from, rejecting.to)} · ${dayWord(m.book.daysOf(m.span.get(rejecting.id)!).length)}` : undefined}
        width={460}
        footer={
          <>
            <Button variant="secondary" onClick={() => setRejecting(null)}>
              Cancel
            </Button>
            <Button onClick={() => rejecting && run(rejecting, "REJECTED", reason)} loading={decide.pending}>
              Reject request
            </Button>
          </>
        }
      >
        <label className="flex flex-col gap-1.5">
          <span className={LABEL}>Reason (optional)</span>
          <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={300} placeholder="Shared with the employee in the email" className={inputClass("light", "resize-none px-3.5 py-2.5")} data-autofocus />
        </label>
        <span className="text-xs text-muted">The employee is emailed and notified in-app. The request leaves every approver&apos;s pending list.</span>
      </Modal>
    </section>
  );
}
