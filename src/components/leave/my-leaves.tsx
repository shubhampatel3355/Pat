"use client";

import { useId, useMemo, useState } from "react";
import { canCancel, dayWord, fmtDays, formatRange, isMenstrual, isPaidLeave, LEAVE_STATUS, LeaveBook, leaveDays, MONTH_NAMES, MONTHLY_LEAVE_LIMIT, requestProblem, uncappedTypes } from "@/lib/leave";
import { MONTHS_SHORT } from "@/lib/date-input";
import { applyForLeaveAction, cancelLeaveAction } from "@/server/actions/leave";
import type { LeaveRequestDto, MyLeaveData } from "@/server/services/leave";
import { useLive, useRefreshOnChange } from "../shell/live";
import { StatusPill } from "../ui/bits";
import { Button } from "../ui/button";
import { DateField } from "../ui/date-time-field";
import { FormError, LABEL } from "../ui/field";
import { Icon } from "../ui/icon";
import { Modal } from "../ui/overlay";
import { Page, PageHeader } from "../ui/page";
import { useAction } from "../ui/toast";
import { SoftButton } from "./leave-requests";
import { LeavePolicy } from "./leave-policy";
import { decisionLine } from "./model";
import { type SummaryCard, SummaryCards } from "./summary-cards";

const PANEL = "flex min-w-0 flex-col rounded-[24px] bg-surface p-4 shadow-lifted";
const INPUT = "h-11 w-full min-w-0 rounded-[14px] border-0 bg-field px-3 text-sm shadow-inset outline-none transition-shadow focus:shadow-focus disabled:opacity-60";

interface Form {
  type: string;
  from: string;
  to: string;
  reason: string;
}

/**
 * Prototype "Leaves" (Employee View): a Paid Leave summary, the other balances, applying for leave and the history of
 * your own requests (which you can cancel while they're pending, or before approved leave begins).
 */
export function MyLeavesScreen({ data }: { data: MyLeaveData }) {
  const { me, today } = data;
  const holidays = useMemo(() => new Set(data.holidays.map((h) => h.date)), [data.holidays]);
  const book = useMemo(
    () => new LeaveBook(data.requests.map((r) => ({ id: r.id, userId: r.userId, typeId: r.typeId, from: r.from, to: r.to, status: r.status })), holidays, today, data.credits),
    [data.requests, data.credits, holidays, today],
  );
  const types = useMemo(() => new Map(data.types.map((t) => [t.id, t])), [data.types]);
  // Menstrual Leave isn't counted toward the 5-days-a-month limit.
  const uncapped = useMemo(() => uncappedTypes(data.types), [data.types]);
  // Paid Leave first, then the rest, with Menstrual Leave last (as in the design).
  const offered = data.types.filter((t) => t.open).sort((a, b) => Number(isMenstrual(a)) - Number(isMenstrual(b)));
  const paid = data.types.find(isPaidLeave);
  const others = offered.filter((t) => !isPaidLeave(t));
  const year = String(book.year);
  const monthNo = Number(book.month.slice(5));
  const monthName = `${MONTH_NAMES[monthNo - 1]} ${year}`;
  const [cancelling, setCancelling] = useState<LeaveRequestDto | null>(null);
  const cancel = useAction(cancelLeaveAction, { onSuccess: () => setCancelling(null), onError: () => setCancelling(null) });

  const blank = (type = (offered.find((t) => !isMenstrual(t)) ?? offered[0])?.id ?? ""): Form => ({ type, from: today, to: today, reason: "" });
  const [form, setForm] = useState<Form>(() => blank());
  const [error, setError] = useState<string | null>(null);
  const ids = useId();
  // An approver's decision (or a change to the leave types) shows up here without a reload.
  useRefreshOnChange(useLive().leave);

  // The chosen type, or (if it was just turned off) the first one still offered.
  const t = offered.find((x) => x.id === form.type) ?? offered.find((x) => !isMenstrual(x)) ?? offered[0] ?? null;
  const menstrual = isMenstrual(t);
  const days = leaveDays(form.from, form.to, holidays).length;
  const fromMonth = form.from ? `${MONTH_NAMES[Number(form.from.slice(5, 7)) - 1]} ${form.from.slice(0, 4)}` : "";
  const bookedThatMonth = form.from ? book.monthDays(me.id, form.from.slice(0, 7), uncapped) : 0;

  const apply = useAction(applyForLeaveAction, { onSuccess: () => setForm(blank(form.type)), onError: (r) => setError(r.error) });

  const set = <K extends keyof Form>(k: K, v: Form[K]) => {
    setError(null);
    setForm((f) => ({ ...f, [k]: v }));
  };

  const submit = () => {
    const problem = requestProblem({ employee: me, type: t, from: form.from, to: form.to, reason: form.reason }, book, "self", uncapped);
    if (problem) return setError(problem);
    void apply.run({ typeId: t!.id, from: form.from, to: form.to, reason: menstrual ? "" : form.reason.trim() });
  };

  const history = [...data.requests].sort((a, b) => b.from.localeCompare(a.from) || b.createdAt.localeCompare(a.createdAt));
  const pending = data.requests.filter((r) => r.status === "PENDING");
  const pendingDays = pending.reduce((n, r) => n + leaveDays(r.from, r.to, holidays).length, 0);

  // Paid Leave at a glance: what's left, what's waiting, and how the year's credits have built up.
  let summary: SummaryCard[] = [];
  if (paid) {
    const s = book.paidSummary(paid, me.id);
    const other = book.taken(me.id, null, year) - s.taken;
    summary = [
      { k: "Available leaves", v: fmtDays(s.available), sub: s.held ? `${dayWord(s.held)} on hold for pending requests · use by 31 Dec ${year}` : `Paid Leave · use by 31 Dec ${year}`, blue: true },
      { k: "Pending requests", v: String(pending.length), sub: pending.length ? `${dayWord(pendingDays)} waiting for approval` : "Nothing waiting for approval" },
      { k: "Carried forward", v: fmtDays(s.carried), sub: monthNo === 1 ? "Last year's unused days lapsed on 31 Dec" : `Unused from ${monthNo === 2 ? "Jan" : `Jan – ${MONTHS_SHORT[monthNo - 2]}`} ${year}` },
      { k: "Leaves taken", v: fmtDays(s.taken), sub: `Paid Leave in ${year}${other ? ` · plus ${dayWord(other)} of other leave` : ""}` },
      { k: "Annual leave quota", v: fmtDays(s.quota), sub: `${dayWord(paid.credit)} credited on the 1st of each month` },
      { k: "Monthly leave credit", v: fmtDays(s.thisMonth), sub: s.thisMonth ? `Credited for ${monthName}` : `Nothing credited for ${monthName}` },
    ];
  }

  return (
    <Page>
      <PageHeader title="Leaves" meta={`${me.name} · Calendar year ${year}`} />

      {summary.length > 0 && <SummaryCards label="Your Paid Leave" cards={summary} />}

      {others.length > 0 && (
        <div role="list" aria-label="Leave balances" className="pm-stagger grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-2">
          {others.map((type) => {
            // The balance only goes down once leave is approved; days waiting for a decision are shown beside it.
            const avail = book.available(type, me.id, book.month);
            const left = book.balance(type, me.id, book.month).left;
            const taken = book.taken(me.id, type.id, year);
            const pendingNote = avail.held ? ` · ${fmtDays(avail.held)} pending approval` : "";
            const sub = isMenstrual(type) ? `this month · ${fmtDays(taken)} of ${fmtDays(type.quota)} taken this year${pendingNote}` : `of ${fmtDays(avail.of)} days · ${fmtDays(taken)} taken${pendingNote}`;
            const whole = isMenstrual(type) ? type.quota : avail.of;
            const share = (n: number) => `${Math.round(Math.min(1, whole ? n / whole : 0) * 100)}%`;
            const tag = isMenstrual(type) ? "Paid" : type.paid ? null : "Unpaid";
            return (
              <div key={type.id} role="listitem" aria-label={`${type.name}: ${fmtDays(left)} left`} className="flex flex-col gap-1.5 rounded-[20px] bg-card p-4 shadow-raised">
                <div className="flex h-5 items-center gap-2">
                  <span className="flex-1 truncate text-xs text-muted">{type.name}</span>
                  {tag && <span className={`flex h-5 items-center rounded-pill px-2 text-[10px] font-medium ${tag === "Paid" ? "bg-[rgba(62,155,82,.22)]" : "bg-chip-2"}`}>{tag}</span>}
                </div>
                <span className="text-[28px] font-light leading-[34px]">
                  {fmtDays(left)}
                  <span className="text-xs text-muted"> left</span>
                </span>
                <div className="flex h-1.5 overflow-hidden rounded-pill bg-surface" aria-hidden="true">
                  <div className="h-full bg-primary transition-[width] duration-500" style={{ width: share(taken) }} />
                  <div className="h-full bg-primary/35 transition-[width] duration-500" style={{ width: share(avail.held) }} />
                </div>
                <span className="text-[11px] text-muted">{sub}</span>
              </div>
            );
          })}
        </div>
      )}

      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,340px),1fr))] items-start gap-2">
        <section aria-labelledby={`${ids}-apply`} className={`${PANEL} gap-3`}>
          <h2 id={`${ids}-apply`} className="m-0 text-sm font-medium">
            Apply for leave
          </h2>
          <label className="flex flex-col gap-1.5">
            <span className={LABEL}>Leave type</span>
            <select
              value={t?.id ?? ""}
              disabled={!offered.length}
              onChange={(ev) => {
                const next = offered.find((x) => x.id === ev.target.value);
                setError(null);
                setForm((f) => ({ ...f, type: ev.target.value, to: isMenstrual(next) ? f.from : f.to }));
              }}
              className={`${INPUT} cursor-pointer`}
            >
              {!offered.length && <option value="">No leave types available to you</option>}
              {offered.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
            {!offered.length && <span className="text-[11px] text-muted">None of the leave types apply to you right now. Ask an approver if that looks wrong.</span>}
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="flex min-w-0 flex-col gap-1.5">
              <span className={LABEL}>From</span>
              <DateField
                value={form.from}
                onChange={(from) => {
                  setError(null);
                  setForm((f) => ({ ...f, from, to: !f.to || f.to < from || menstrual ? from : f.to }));
                }}
                className={INPUT}
              />
            </label>
            <label className="flex min-w-0 flex-col gap-1.5">
              <span className={LABEL}>To</span>
              <DateField value={form.to} min={form.from} disabled={menstrual} onChange={(v) => set("to", v)} className={INPUT} />
            </label>
          </div>
          {!menstrual && (
            <label className="flex flex-col gap-1.5">
              <span className={LABEL}>Reason (optional)</span>
              <input value={form.reason} maxLength={500} onChange={(ev) => set("reason", ev.target.value)} placeholder="Add a short note" className={`${INPUT} px-3.5`} />
            </label>
          )}
          <span className="text-[11px] text-muted">
            {menstrual
              ? `Menstrual Leave is 1 paid day, credited monthly. Pick a date in ${monthName}.`
              : `${days ? `${dayWord(days)}, Sundays and holidays excluded.` : "No working days selected."} Leave is deducted from your balance once approved.`}
          </span>
          {!menstrual && fromMonth && (
            <span className="-mt-1.5 text-[11px] text-muted">
              At most {MONTHLY_LEAVE_LIMIT} days of leave a month: {dayWord(bookedThatMonth)} booked in {fromMonth}.
            </span>
          )}
          <p className="m-0 flex items-center gap-2.5 rounded-[12px] bg-field px-3 py-2.5 text-xs leading-[17px] text-muted">
            <Icon name="email" size={15} className="flex-none text-primary" />
            Your leave request will be sent to the designated approver via email.
          </p>
          <FormError message={error} />
          <Button onClick={submit} loading={apply.pending} disabled={!offered.length} className="w-full">
            Submit leave request
          </Button>
        </section>

        <section aria-labelledby={`${ids}-history`} className={`${PANEL} gap-2`}>
          <h2 id={`${ids}-history`} className="m-0 text-sm font-medium">
            Leave history
          </h2>
          {history.length ? (
            <ul aria-label="Your leave requests" className="m-0 flex list-none flex-col gap-2 p-0">
              {history.map((r) => {
                const type = types.get(r.typeId);
                const st = LEAVE_STATUS[r.status];
                const n = leaveDays(r.from, r.to, holidays).length;
                const note = isMenstrual(type) ? "Paid leave" : r.reason || "No reason given";
                return (
                  <li key={r.id} className="flex flex-col gap-1 rounded-[14px] bg-chip-2 px-3 py-2.5">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="min-w-0 flex-1 truncate text-[13px]">
                        {type?.name ?? "Leave"} · {dayWord(n)}
                      </span>
                      <StatusPill color={st.color}>{st.label}</StatusPill>
                    </div>
                    <span className="break-words text-[11px] text-muted">
                      {formatRange(r.from, r.to)} · {note}
                    </span>
                    <span className="text-[11px] text-muted">{decisionLine(r, st.label)}</span>
                    {r.remarks && <span className="break-words text-xs">Remarks: {r.remarks}</span>}
                    {canCancel(r, today) && (
                      <SoftButton tone="card" onClick={() => setCancelling(r)} aria-label={`Cancel ${type?.name ?? "leave"} on ${formatRange(r.from, r.to)}`} className="mt-0.5 h-7 self-start px-3 text-[11px]">
                        {r.status === "PENDING" ? "Cancel request" : "Cancel leave"}
                      </SoftButton>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <span className="p-2 text-xs text-muted">No leave taken yet.</span>
          )}
        </section>
      </div>

      <LeavePolicy />

      <Modal
        open={!!cancelling}
        onClose={() => setCancelling(null)}
        title={cancelling?.status === "APPROVED" ? "Cancel this leave?" : "Cancel this request?"}
        subtitle={cancelling ? `${types.get(cancelling.typeId)?.name ?? "Leave"} · ${formatRange(cancelling.from, cancelling.to)} · ${dayWord(leaveDays(cancelling.from, cancelling.to, holidays).length)}` : undefined}
        width={440}
        footer={
          <>
            <Button variant="secondary" onClick={() => setCancelling(null)}>
              Keep it
            </Button>
            <Button onClick={() => cancelling && void cancel.run({ id: cancelling.id })} loading={cancel.pending}>
              {cancelling?.status === "APPROVED" ? "Cancel leave" : "Cancel request"}
            </Button>
          </>
        }
      >
        <span className="text-[13px] leading-[19px]">
          {cancelling?.status === "APPROVED"
            ? "It was approved, so the days go back into your balance. Your approvers are emailed that you won't be away."
            : "It's still waiting for approval, so nothing was deducted. Your approvers are emailed that there's nothing to decide."}
        </span>
      </Modal>
    </Page>
  );
}
