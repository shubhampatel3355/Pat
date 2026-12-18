"use client";

import { useState } from "react";
import { formatDate } from "@/lib/dates";
import { dayWord, fmtDays, formatRange, isMenstrual, isPaidLeave, LEAVE_STATUS, type LeaveStatus, shortfallAdvice } from "@/lib/leave";
import { decideLeaveAction } from "@/server/actions/leave";
import type { LeaveRequestDto, LeaveTypeDto } from "@/server/services/leave";
import { Avatar, EmptyState, StatusPill } from "../ui/bits";
import { Button } from "../ui/button";
import { cn } from "../ui/cn";
import { inputClass, LABEL } from "../ui/field";
import { Modal } from "../ui/overlay";
import { ChoiceChips } from "../ui/segmented";
import { useAction } from "../ui/toast";
import type { LeaveModel } from "./model";

export type LeaveFilter = LeaveStatus | "ALL";
type Decision = "APPROVED" | "REJECTED";

const FILTERS: { value: LeaveFilter; label: string }[] = [
  { value: "PENDING", label: "Pending" },
  { value: "APPROVED", label: "Approved" },
  { value: "REJECTED", label: "Rejected" },
  { value: "CANCELLED", label: "Cancelled" },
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
  // Approving and rejecting both go through a short review, where the approver can add remarks for the employee.
  const [deciding, setDeciding] = useState<{ r: LeaveRequestDto; decision: Decision } | null>(null);
  const [remarks, setRemarks] = useState("");
  const decide = useAction(decideLeaveAction, {
    onSuccess: () => {
      setDeciding(null);
      setRemarks("");
    },
    onError: () => setDeciding(null),
  });
  const open = (r: LeaveRequestDto, decision: Decision) => {
    setRemarks("");
    setDeciding({ r, decision });
  };

  const all = m.data.requests;
  const count = (f: LeaveFilter) => (f === "ALL" ? all.length : all.filter((r) => r.status === f).length);
  const rows = all.filter((r) => filter === "ALL" || r.status === filter);
  const balanceOf = (r: LeaveRequestDto, t: LeaveTypeDto) => m.book.balance(t, r.userId, isMenstrual(t) ? r.from.slice(0, 7) : m.book.month);
  const review = deciding && (() => {
    const { r, decision } = deciding;
    const t = m.type.get(r.typeId)!;
    const e = m.emp.get(r.userId)!;
    const days = m.book.daysOf(m.span.get(r.id)!).length;
    const bal = balanceOf(r, t);
    return { r, decision, t, e, days, bal, after: bal.left - days, approve: decision === "APPROVED" };
  })();

  return (
    <section aria-label="Leave requests" className="flex flex-col gap-3">
      <ChoiceChips label="Filter requests by status" options={FILTERS.map((f) => ({ value: f.value, label: `${f.label} · ${count(f.value)}` }))} value={filter} onChange={onFilter} />
      <div className="flex flex-col gap-2">
        {rows.map((r) => {
          const e = m.emp.get(r.userId)!;
          const t = m.type.get(r.typeId)!;
          const st = LEAVE_STATUS[r.status];
          const days = m.book.daysOf(m.span.get(r.id)!).length;
          const bal = balanceOf(r, t);
          const own = r.userId === m.me;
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
                  <Button onClick={() => open(r, "APPROVED")} disabled={decide.pending} aria-label={`Approve ${e.name}'s ${t.name}`}>
                    Approve
                  </Button>
                  <SoftButton disabled={decide.pending} onClick={() => open(r, "REJECTED")} aria-label={`Reject ${e.name}'s ${t.name}`} className="h-10 px-5 text-[13px]">
                    Reject
                  </SoftButton>
                </div>
              )}
              {r.status === "PENDING" && own && <span className="text-xs text-muted">This is your own request, so another approver has to decide it.</span>}
              {r.status !== "PENDING" && (
                <div className="flex flex-col gap-0.5">
                  <span className="text-xs text-muted">
                    {r.status === "APPROVED" && !r.decidedBy ? "Approved automatically" : r.status === "CANCELLED" ? `Cancelled by ${e.name}` : `${st.label} by ${r.decidedBy ?? "—"}`}
                    {r.decidedAt ? ` · ${r.decidedAt}` : ""}
                  </span>
                  {r.remarks ? <span className="break-words text-[13px] leading-[19px]">Remarks: {r.remarks}</span> : r.status === "REJECTED" && <span className="text-xs text-muted">No remarks given</span>}
                </div>
              )}
            </article>
          );
        })}
        {rows.length === 0 && (
          <EmptyState className="rounded-[20px] bg-card text-sm">{filter === "PENDING" ? "All caught up. No requests are waiting for approval." : `No ${filter === "ALL" ? "" : `${LEAVE_STATUS[filter].label.toLowerCase()} `}requests.`}</EmptyState>
        )}
      </div>

      <Modal
        open={!!review}
        onClose={() => setDeciding(null)}
        title={review?.approve ? "Approve leave request" : "Reject leave request"}
        subtitle={review ? `${review.e.name} · ${review.t.name} · ${formatRange(review.r.from, review.r.to)} · ${dayWord(review.days)}` : undefined}
        width={460}
        footer={
          <>
            <Button variant="secondary" onClick={() => setDeciding(null)}>
              Cancel
            </Button>
            <Button onClick={() => review && void decide.run({ id: review.r.id, decision: review.decision, remarks })} loading={decide.pending} disabled={!!review?.approve && review.after < 0}>
              {review?.approve ? "Approve leave" : "Reject request"}
            </Button>
          </>
        }
      >
        {review?.approve &&
          (review.after < 0 ? (
            <span role="alert" className="rounded-[14px] bg-chip-2 px-3 py-2.5 text-[13px] leading-[19px] text-danger">
              {review.e.name} has only {dayWord(Math.max(0, review.bal.left))} of {review.t.name} left {review.bal.unit}, so this can&apos;t be approved. {shortfallAdvice(review.t)}
            </span>
          ) : (
            <span className="rounded-[14px] bg-primary-tint px-3 py-2.5 text-[13px] leading-[19px]">
              After approval:{" "}
              {isPaidLeave(review.t)
                ? `${dayWord(review.after)} of Paid Leave available (${fmtDays(review.bal.of)} credited so far this year)`
                : `${fmtDays(review.after)} of ${dayWord(review.bal.of)} of ${review.t.name} left ${review.bal.unit}`}
            </span>
          ))}
        <label className="flex flex-col gap-1.5">
          <span className={LABEL}>Remarks (optional)</span>
          <textarea
            value={remarks}
            onChange={(e) => setRemarks(e.target.value)}
            rows={3}
            maxLength={300}
            placeholder={review?.approve ? "e.g. Enjoy the time off" : "e.g. It's the month-end close; could you move it a week?"}
            className={inputClass("light", "resize-none px-3.5 py-2.5")}
            data-autofocus
          />
        </label>
        <span className="text-xs text-muted">
          {review ? review.e.name.split(" ")[0] : "They"} will be emailed{remarks.trim() ? " with your remarks" : ""} and notified in the app. The request leaves every approver&apos;s pending list.
        </span>
      </Modal>
    </section>
  );
}
