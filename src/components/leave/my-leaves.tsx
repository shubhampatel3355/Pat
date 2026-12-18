"use client";

import { useId, useMemo, useState } from "react";
import { dayWord, fmtDays, formatRange, isMenstrual, LEAVE_STATUS, LeaveBook, leaveDays, MONTH_NAMES, requestProblem } from "@/lib/leave";
import { applyForLeaveAction } from "@/server/actions/leave";
import type { MyLeaveData } from "@/server/services/leave";
import { useLive, useRefreshOnChange } from "../shell/live";
import { EmptyState, StatusPill } from "../ui/bits";
import { Button } from "../ui/button";
import { FormError, LABEL } from "../ui/field";
import { Icon } from "../ui/icon";
import { Page, PageHeader } from "../ui/page";
import { useAction } from "../ui/toast";
import { decisionLine } from "./model";

const PANEL = "flex min-w-0 flex-col rounded-[24px] bg-surface p-4 shadow-lifted";
const INPUT = "h-11 w-full min-w-0 rounded-[14px] border-0 bg-field px-3 text-sm shadow-inset outline-none transition-shadow focus:shadow-focus disabled:opacity-60";

interface Form {
  type: string;
  from: string;
  to: string;
  reason: string;
}

/** Prototype "Leaves" (Employee View): balances, applying for leave and the history of your own requests. */
export function MyLeavesScreen({ data }: { data: MyLeaveData }) {
  const { me, today } = data;
  const holidays = useMemo(() => new Set(data.holidays.map((h) => h.date)), [data.holidays]);
  const book = useMemo(
    () => new LeaveBook(data.requests.map((r) => ({ id: r.id, userId: r.userId, typeId: r.typeId, from: r.from, to: r.to, status: r.status })), holidays, today),
    [data.requests, holidays, today],
  );
  const types = useMemo(() => new Map(data.types.map((t) => [t.id, t])), [data.types]);
  // As in the design, Menstrual Leave comes after the leave everyone has.
  const offered = data.types.filter((t) => t.open).sort((a, b) => Number(isMenstrual(a)) - Number(isMenstrual(b)));
  const year = String(book.year);
  const monthName = `${MONTH_NAMES[Number(book.month.slice(5)) - 1]} ${year}`;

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

  const apply = useAction(applyForLeaveAction, { onSuccess: () => setForm(blank(form.type)), onError: (r) => setError(r.error) });

  const set = <K extends keyof Form>(k: K, v: Form[K]) => {
    setError(null);
    setForm((f) => ({ ...f, [k]: v }));
  };

  const submit = () => {
    const problem = requestProblem({ employee: me, type: t, from: form.from, to: form.to, reason: form.reason }, book, "self");
    if (problem) return setError(problem);
    void apply.run({ typeId: t!.id, from: form.from, to: form.to, reason: menstrual ? "" : form.reason.trim() });
  };

  const history = [...data.requests].sort((a, b) => b.from.localeCompare(a.from) || b.createdAt.localeCompare(a.createdAt));

  return (
    <Page>
      <PageHeader title="Leaves" meta={`${me.name} · Calendar year ${year}`} />

      {offered.length ? (
        <div role="list" aria-label="Leave balances" className="pm-stagger grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-2">
          {offered.map((type) => {
            // The balance only goes down once leave is approved; days waiting for a decision are shown beside it.
            const avail = book.available(type, me.id, book.month);
            const left = book.balance(type, me.id, book.month).left;
            const taken = book.taken(me.id, type.id, year);
            const pending = avail.held ? ` · ${fmtDays(avail.held)} pending approval` : "";
            const sub = isMenstrual(type) ? `this month · ${fmtDays(taken)} of ${fmtDays(type.quota)} taken this year${pending}` : `of ${fmtDays(avail.of)} days · ${fmtDays(taken)} taken${pending}`;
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
      ) : (
        <EmptyState className="rounded-[20px] bg-card text-sm">No leave types are set up yet. Your approvers add them in Leave Management.</EmptyState>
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
              {!offered.length && <option value="">No leave types yet</option>}
              {offered.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="flex min-w-0 flex-col gap-1.5">
              <span className={LABEL}>From</span>
              <input
                type="date"
                value={form.from}
                onChange={(ev) => {
                  const from = ev.target.value;
                  setError(null);
                  setForm((f) => ({ ...f, from, to: !f.to || f.to < from || menstrual ? from : f.to }));
                }}
                className={INPUT}
              />
            </label>
            <label className="flex min-w-0 flex-col gap-1.5">
              <span className={LABEL}>To</span>
              <input type="date" value={form.to} min={form.from} disabled={menstrual} onChange={(ev) => set("to", ev.target.value)} className={INPUT} />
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
                  </li>
                );
              })}
            </ul>
          ) : (
            <span className="p-2 text-xs text-muted">No leave taken yet.</span>
          )}
        </section>
      </div>
    </Page>
  );
}
