"use client";

import { useId, useMemo, useRef, useState } from "react";
import { dayWord, fmtDays, formatRange, isMenstrual, LEAVE_STATUS, LeaveBook, leaveDays, MONTH_NAMES, requestProblem } from "@/lib/leave";
import { applyForLeaveAction } from "@/server/actions/leave";
import type { MyLeaveData } from "@/server/services/leave";
import { EmptyState, StatusPill } from "../ui/bits";
import { Button } from "../ui/button";
import { FormError, LABEL } from "../ui/field";
import { Page, PageHeader } from "../ui/page";
import { useAction } from "../ui/toast";

type LeaveTypeItem = MyLeaveData["types"][number];

const PANEL = "flex min-w-0 flex-col rounded-[24px] bg-surface p-4 shadow-lifted";
const INPUT = "h-11 w-full min-w-0 rounded-[14px] border-0 bg-field px-3 text-sm shadow-inset outline-none transition-shadow focus:shadow-focus disabled:opacity-60";
const CHECK_ROW = "flex min-h-10 items-center gap-2.5 rounded-[12px] bg-field px-3 text-[13px]";
const CHECKBOX = "h-[18px] w-[18px] accent-primary";

interface Form {
  type: string;
  from: string;
  to: string;
  reason: string;
  inApp: boolean;
  whatsapp: boolean;
}

/** What the approvers get on WhatsApp (*…* is bold there). */
function whatsappText(name: string, t: LeaveTypeItem, from: string, to: string, days: number, reason: string) {
  if (isMenstrual(t)) return [`*Leave taken · ${name}*`, `Type: ${t.name}`, `Date: ${formatRange(from, to)}`, "Approved automatically: 1 paid day a month."].join("\n");
  return [
    `*Leave request · ${name}*`,
    `Type: ${t.name}`,
    `Dates: ${formatRange(from, to)} (${dayWord(days)})`,
    ...(reason.trim() ? [`Reason: ${reason.trim()}`] : []),
    "Please approve or reject it in Pat Michaels OS → Leave Management.",
  ].join("\n");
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

  const blank = (type = (offered.find((t) => !isMenstrual(t)) ?? offered[0])?.id ?? ""): Form => ({ type, from: today, to: today, reason: "", inApp: true, whatsapp: false });
  const [form, setForm] = useState<Form>(() => blank());
  const [error, setError] = useState<string | null>(null);
  const chat = useRef<Window | null>(null);
  const notifyId = useId();

  const t = offered.find((x) => x.id === form.type) ?? null;
  const menstrual = isMenstrual(t);
  const days = leaveDays(form.from, form.to, holidays).length;

  const apply = useAction(applyForLeaveAction, {
    onSuccess: () => {
      const tab = chat.current;
      chat.current = null;
      if (tab && t) tab.location.href = `https://wa.me/?text=${encodeURIComponent(whatsappText(me.name, t, form.from, form.to, days, form.reason))}`;
      setForm(blank(form.type));
    },
    onError: (r) => {
      chat.current?.close();
      chat.current = null;
      setError(r.error);
    },
  });

  const set = <K extends keyof Form>(k: K, v: Form[K]) => {
    setError(null);
    setForm((f) => ({ ...f, [k]: v }));
  };

  const submit = () => {
    const problem = requestProblem({ employee: me, type: t, from: form.from, to: form.to, reason: form.reason }, book, "self");
    if (problem) return setError(problem);
    if (form.whatsapp) {
      // Opened now, while this still counts as the click (browsers block tabs opened after waiting for the server).
      const tab = window.open("about:blank", "_blank");
      if (tab) tab.opener = null;
      chat.current = tab;
    }
    void apply.run({ typeId: t!.id, from: form.from, to: form.to, reason: menstrual ? "" : form.reason.trim(), notifyInApp: form.inApp, notifyWhatsapp: form.whatsapp });
  };

  const history = [...data.requests].sort((a, b) => b.from.localeCompare(a.from) || b.createdAt.localeCompare(a.createdAt));

  return (
    <Page>
      <PageHeader title="Leaves" meta={`${me.name} · Calendar year ${year}`} />

      {offered.length ? (
        <div role="list" aria-label="Leave balances" className="pm-stagger grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-2">
          {offered.map((type) => {
            const avail = book.available(type, me.id, book.month);
            const taken = book.taken(me.id, type.id, year);
            const sub = isMenstrual(type)
              ? `this month · ${fmtDays(taken)} of ${fmtDays(type.quota)} taken this year`
              : `of ${fmtDays(avail.of)} days · ${fmtDays(taken)} taken${avail.held ? ` · ${fmtDays(avail.held)} pending` : ""}`;
            const share = isMenstrual(type) ? (type.quota ? taken / type.quota : 0) : avail.of ? (taken + avail.held) / avail.of : 0;
            const tag = isMenstrual(type) ? "Paid" : type.paid ? null : "Unpaid";
            return (
              <div key={type.id} role="listitem" aria-label={`${type.name}: ${fmtDays(avail.left)} available`} className="flex flex-col gap-1.5 rounded-[20px] bg-card p-4 shadow-raised">
                <div className="flex h-5 items-center gap-2">
                  <span className="flex-1 truncate text-xs text-muted">{type.name}</span>
                  {tag && <span className={`flex h-5 items-center rounded-pill px-2 text-[10px] font-medium ${tag === "Paid" ? "bg-[rgba(62,155,82,.22)]" : "bg-chip-2"}`}>{tag}</span>}
                </div>
                <span className="text-[28px] font-light leading-[34px]">
                  {fmtDays(avail.left)}
                  <span className="text-xs text-muted"> available</span>
                </span>
                <div className="h-1.5 overflow-hidden rounded-pill bg-surface">
                  <div className="h-full rounded-pill bg-primary" style={{ width: `${Math.round(Math.min(1, share) * 100)}%` }} />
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
        <section aria-labelledby={`${notifyId}-apply`} className={`${PANEL} gap-3`}>
          <h2 id={`${notifyId}-apply`} className="m-0 text-sm font-medium">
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
          <div role="group" aria-labelledby={notifyId} className="flex flex-col gap-1.5 pt-1.5">
            <span id={notifyId} className={LABEL}>
              Notify approvers by
            </span>
            <label className={`${CHECK_ROW} cursor-pointer`}>
              <input type="checkbox" checked={form.inApp} onChange={(ev) => set("inApp", ev.target.checked)} className={`${CHECKBOX} cursor-pointer`} />
              <span className="flex-1">In-app notification</span>
              <span className="text-[11px] text-muted">Optional</span>
            </label>
            <label className={CHECK_ROW}>
              <input type="checkbox" checked disabled className={CHECKBOX} />
              <span className="flex-1">Email</span>
              <span className="text-[11px] text-muted">Required</span>
            </label>
            <label className={`${CHECK_ROW} cursor-pointer`}>
              <input type="checkbox" checked={form.whatsapp} onChange={(ev) => set("whatsapp", ev.target.checked)} className={`${CHECKBOX} cursor-pointer`} />
              <span className="flex-1">WhatsApp</span>
              <span className="text-[11px] text-muted">Optional</span>
            </label>
            <span className="text-[11px] text-muted">Email is sent for every leave request and can&apos;t be turned off.</span>
          </div>
          <FormError message={error} />
          <Button onClick={submit} loading={apply.pending} disabled={!offered.length} className="w-full">
            Submit leave request
          </Button>
        </section>

        <section aria-labelledby={`${notifyId}-history`} className={`${PANEL} gap-2`}>
          <h2 id={`${notifyId}-history`} className="m-0 text-sm font-medium">
            Leave history
          </h2>
          {history.length ? (
            <ul aria-label="Your leave requests" className="m-0 flex list-none flex-col gap-2 p-0">
              {history.map((r) => {
                const type = types.get(r.typeId);
                const st = LEAVE_STATUS[r.status];
                const n = leaveDays(r.from, r.to, holidays).length;
                const note = isMenstrual(type) ? "Paid leave" : r.reason || "—";
                const decided = r.status === "REJECTED" && r.rejectionReason ? ` · Rejected: ${r.rejectionReason}` : "";
                return (
                  <li key={r.id} className="flex min-h-12 items-center gap-2.5 rounded-[14px] bg-chip-2 px-3 py-1.5">
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-[13px]">
                        {type?.name ?? "Leave"} · {dayWord(n)}
                      </span>
                      <span className="truncate text-[11px] text-muted" title={`${formatRange(r.from, r.to)} · ${note}${decided}`}>
                        {formatRange(r.from, r.to)} · {note}
                        {decided}
                      </span>
                    </div>
                    <StatusPill color={st.color}>{st.label}</StatusPill>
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
