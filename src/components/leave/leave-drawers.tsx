"use client";

import { useId, useRef, useState } from "react";
import { formatDate } from "@/lib/dates";
import { dayWord, fmtDays, formatRange, GENDER_LABEL, type Gender, isMenstrual, LEAVE_STATUS, leaveDays, MENSTRUAL_RULE, requestProblem } from "@/lib/leave";
import { createLeaveRequestAction, setLeaveProfileAction } from "@/server/actions/leave";
import type { LeaveEmployeeDto, LeaveTypeDto } from "@/server/services/leave";
import { Avatar, StatusPill } from "../ui/bits";
import { Button } from "../ui/button";
import { FIELD, FormError, inputClass, LABEL } from "../ui/field";
import { Drawer } from "../ui/overlay";
import { useAction } from "../ui/toast";
import type { LeaveModel } from "./model";

const SELECT = inputClass("light", "h-11 cursor-pointer px-3");
const typesFor = (types: LeaveTypeDto[], e: LeaveEmployeeDto | undefined) => types.filter((t) => !t.gender || t.gender === e?.gender);

/** What the approvers get on WhatsApp (*…* is bold there). */
function whatsappText(e: LeaveEmployeeDto, t: LeaveTypeDto, from: string, to: string, days: number, reason: string) {
  return [`*Leave request · ${e.name}*`, `Type: ${t.name}`, `Dates: ${formatRange(from, to)} (${dayWord(days)})`, ...(isMenstrual(t) || !reason.trim() ? [] : [`Reason: ${reason.trim()}`]), "Please approve or reject it in Pat Michaels OS → Leave Management."].join("\n");
}

interface RequestForm {
  emp: string;
  type: string;
  from: string;
  to: string;
  reason: string;
  inApp: boolean;
  whatsapp: boolean;
}

/** An approver adds a request for someone, under the same rules as when an employee applies. */
export function NewRequestDrawer({ open, m, onClose, onCreated }: { open: boolean; m: LeaveModel; onClose: () => void; onCreated: (id: string) => void }) {
  const { employees, types } = m.data;
  const blank = (): RequestForm => {
    const e = employees[0];
    return { emp: e?.id ?? "", type: typesFor(types, e)[0]?.id ?? "", from: m.today, to: m.today, reason: "", inApp: true, whatsapp: false };
  };
  const [form, setForm] = useState<RequestForm>(blank);
  const [error, setError] = useState<string | null>(null);
  const chat = useRef<Window | null>(null);
  const notifyId = useId();

  const e = m.emp.get(form.emp);
  const offered = typesFor(types, e);
  const t = offered.find((x) => x.id === form.type) ?? null;
  const days = leaveDays(form.from, form.to, m.holidays).length;
  const menstrual = isMenstrual(t);
  const avail = t && e ? m.book.available(t, e.id, menstrual ? form.from.slice(0, 7) : m.book.month) : null;
  const restricted = e && !e.gender ? types.filter((x) => x.gender) : [];

  const create = useAction(createLeaveRequestAction, {
    onSuccess: (r) => {
      const tab = chat.current;
      chat.current = null;
      if (tab && e && t) tab.location.href = `https://wa.me/?text=${encodeURIComponent(whatsappText(e, t, form.from, form.to, days, form.reason))}`;
      setForm(blank());
      if (r.data?.id) onCreated(r.data.id);
    },
    onError: (r) => {
      chat.current?.close();
      chat.current = null;
      setError(r.error);
    },
  });

  const set = <K extends keyof RequestForm>(k: K, v: RequestForm[K]) => {
    setError(null);
    setForm((f) => ({ ...f, [k]: v }));
  };
  const pickEmployee = (id: string) => {
    const next = m.emp.get(id);
    const allowed = typesFor(types, next);
    setError(null);
    setForm((f) => ({ ...f, emp: id, type: allowed.some((x) => x.id === f.type) ? f.type : (allowed[0]?.id ?? "") }));
  };

  const submit = () => {
    if (!e) return setError("Pick an employee");
    const problem = requestProblem({ employee: e, type: t, from: form.from, to: form.to, reason: form.reason }, m.book);
    if (problem) return setError(problem);
    if (form.whatsapp) {
      // Opened now, while this still counts as the click (browsers block tabs opened after waiting for the server).
      const tab = window.open("about:blank", "_blank");
      if (tab) tab.opener = null;
      chat.current = tab;
    }
    void create.run({ userId: e.id, typeId: t!.id, from: form.from, to: form.to, reason: menstrual ? "" : form.reason, notifyInApp: form.inApp, notifyWhatsapp: form.whatsapp });
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="New leave request"
      subtitle="The same rules apply as when an employee applies"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={create.pending} disabled={!employees.length}>
            Submit request
          </Button>
        </>
      }
    >
      <label className="flex flex-col gap-1.5">
        <span className={LABEL}>Employee</span>
        <select value={form.emp} onChange={(ev) => pickEmployee(ev.target.value)} className={SELECT}>
          {employees.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
              {x.department ? ` · ${x.department}` : ""}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1.5">
        <span className={LABEL}>Leave type</span>
        <select
          value={t?.id ?? ""}
          onChange={(ev) => {
            const next = offered.find((x) => x.id === ev.target.value);
            setError(null);
            // Menstrual Leave is one day at a time.
            setForm((f) => ({ ...f, type: ev.target.value, to: isMenstrual(next) ? f.from : f.to }));
          }}
          className={SELECT}
        >
          {offered.length === 0 && <option value="">No leave types yet</option>}
          {offered.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
        {restricted.length > 0 && e && (
          <span className="text-xs text-muted">
            {restricted.map((x) => x.name).join(", ")} {restricted.length === 1 ? "is" : "are"} offered once {e.name}&apos;s gender is set (in Teams, or in their leave history).
          </span>
        )}
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-1.5">
          <span className={LABEL}>From</span>
          <input
            type="date"
            value={form.from}
            onChange={(ev) => {
              const from = ev.target.value;
              setError(null);
              setForm((f) => ({ ...f, from, to: f.to < from || menstrual ? from : f.to }));
            }}
            className={FIELD}
          />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className={LABEL}>To</span>
          <input type="date" value={form.to} min={form.from} disabled={menstrual} onChange={(ev) => set("to", ev.target.value)} className={`${FIELD} disabled:opacity-60`} />
        </label>
      </div>
      <div className="flex flex-col gap-0.5 rounded-[14px] bg-primary-tint px-3 py-2.5 text-[13px]">
        <span className="font-medium">{days ? `${dayWord(days)} (Sundays and holidays excluded)` : "No working days selected"}</span>
        {t && avail && (
          <span className="text-muted">
            {t.name}: {fmtDays(avail.left)} of {fmtDays(avail.of)} available {avail.unit}
            {avail.held ? ` (${fmtDays(avail.held)} already pending)` : ""}
          </span>
        )}
      </div>
      {menstrual ? (
        <span className="text-xs leading-[17px] text-muted">{MENSTRUAL_RULE}</span>
      ) : (
        <label className="flex flex-col gap-1.5">
          <span className={LABEL}>Reason</span>
          <textarea value={form.reason} maxLength={500} onChange={(ev) => set("reason", ev.target.value)} rows={3} placeholder="Short reason for the approvers" className={inputClass("light", "resize-none px-3.5 py-2.5")} />
        </label>
      )}
      <div role="group" aria-labelledby={notifyId} className="flex flex-col gap-2 rounded-row bg-surface p-3">
        <span id={notifyId} className="px-1 text-xs font-medium text-muted">
          Notify approvers by
        </span>
        <label className="flex items-center gap-2.5 text-[13px]">
          <input type="checkbox" checked disabled className="h-[18px] w-[18px] accent-primary" />
          Email <span className="text-[11px] text-muted">Always on, required</span>
        </label>
        <label className="flex cursor-pointer items-center gap-2.5 text-[13px]">
          <input type="checkbox" checked={form.inApp} onChange={(ev) => set("inApp", ev.target.checked)} className="h-[18px] w-[18px] accent-primary" />
          In-app
        </label>
        <label className="flex cursor-pointer items-center gap-2.5 text-[13px]">
          <input type="checkbox" checked={form.whatsapp} onChange={(ev) => set("whatsapp", ev.target.checked)} className="h-[18px] w-[18px] accent-primary" />
          WhatsApp <span className="text-[11px] text-muted">Opens WhatsApp with the request typed in, to send to the approvers</span>
        </label>
      </div>
      <FormError message={error} />
    </Drawer>
  );
}

/** Someone's balances, their gender and department, and every request they've had. */
export function HistoryDrawer({ m, userId, onClose }: { m: LeaveModel; userId: string | null; onClose: () => void }) {
  const e = userId ? m.emp.get(userId) : undefined;
  const year = m.today.slice(0, 4);
  const rows = e ? m.data.requests.filter((r) => r.userId === e.id).sort((a, b) => b.from.localeCompare(a.from)) : [];
  const meta = e ? [e.title, e.department, e.gender ? GENDER_LABEL[e.gender] : null].filter(Boolean).join(" · ") : "";

  return (
    <Drawer open={!!e} onClose={onClose} title={e?.name ?? ""} subtitle={meta}>
      {e && (
        <>
          <div className="flex items-center gap-3">
            <Avatar initials={e.initials} size={48} />
            <span className="min-w-0 truncate text-xs text-muted">{e.email}</span>
          </div>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-1.5">
            {typesFor(m.data.types, e).map((t) => {
              const b = m.book.balance(t, e.id);
              return (
                <div key={t.id} className="flex flex-col gap-0.5 rounded-row bg-surface px-3 py-2.5">
                  <span className="flex items-center gap-1.5 text-xs font-medium">
                    <span className="h-2 w-2 rounded-[3px]" style={{ background: t.color }} />
                    {t.name}
                  </span>
                  <span className="text-xs text-muted">
                    {fmtDays(m.book.taken(e.id, t.id, year))} taken in {year}
                  </span>
                  <span className="text-[13px]">
                    {fmtDays(b.left)} of {fmtDays(b.of)} left {b.unit}
                  </span>
                </div>
              );
            })}
          </div>
          <ProfileForm key={e.id} e={e} departments={[...new Set(m.data.employees.map((x) => x.department).filter((d): d is string => !!d))].sort()} />
          <h3 className="m-0 text-sm font-medium">Leave history</h3>
          <div className="flex flex-col gap-1.5">
            {rows.map((r) => {
              const t = m.type.get(r.typeId)!;
              const st = LEAVE_STATUS[r.status];
              return (
                <div key={r.id} className="flex flex-col gap-1.5 rounded-row bg-surface p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-2 text-[13px] font-medium">
                      <span className="h-2 w-2 rounded-[3px]" style={{ background: t.color }} />
                      {t.name}
                    </span>
                    <StatusPill color={st.color}>{st.label}</StatusPill>
                  </div>
                  <span className="text-[13px]">
                    {formatRange(r.from, r.to)} · {dayWord(m.book.daysOf(m.span.get(r.id)!).length)}
                  </span>
                  {!isMenstrual(t) && r.reason && <span className="text-xs text-muted">{r.reason}</span>}
                  <span className="text-xs text-muted">
                    {r.status === "PENDING"
                      ? `Applied ${formatDate(r.appliedOn)} · awaiting a decision`
                      : `${r.status === "APPROVED" && !r.decidedBy ? "Approved automatically" : `${st.label} by ${r.decidedBy ?? "—"}`}${r.decidedAt ? ` · ${r.decidedAt}` : ""}${r.status === "REJECTED" && r.rejectionReason ? ` · ${r.rejectionReason}` : ""}`}
                  </span>
                </div>
              );
            })}
            {rows.length === 0 && <div className="rounded-row bg-surface p-6 text-center text-[13px] text-muted">No leave requests yet.</div>}
          </div>
        </>
      )}
    </Drawer>
  );
}

/** Gender decides which leave types someone can take; department groups the report. */
function ProfileForm({ e, departments }: { e: LeaveEmployeeDto; departments: string[] }) {
  const [gender, setGender] = useState<Gender | "">(e.gender ?? "");
  const [department, setDepartment] = useState(e.department ?? "");
  const list = useId();
  const save = useAction(setLeaveProfileAction);
  const changed = gender !== (e.gender ?? "") || department.trim() !== (e.department ?? "");
  return (
    <section aria-label="Leave details" className="flex flex-col gap-2">
      <h3 className="m-0 text-sm font-medium">Leave details</h3>
      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-1.5">
          <span className={LABEL}>Gender</span>
          <select required value={gender} onChange={(ev) => setGender(ev.target.value as Gender | "")} className={inputClass("light", "h-11 cursor-pointer px-3")}>
            <option value="" disabled>
              Choose
            </option>
            <option value="MALE">Male</option>
            <option value="FEMALE">Female</option>
          </select>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className={LABEL}>Department</span>
          <input value={department} maxLength={60} list={list} onChange={(ev) => setDepartment(ev.target.value)} placeholder="e.g. Sales" className={FIELD} />
          <datalist id={list}>
            {departments.map((d) => (
              <option key={d} value={d} />
            ))}
          </datalist>
        </label>
      </div>
      {changed &&
        (gender ? (
          <Button size="sm" className="self-end" loading={save.pending} onClick={() => void save.run({ userId: e.id, gender, department: department.trim() })}>
            Save details
          </Button>
        ) : (
          <span className="self-end text-xs text-muted">Choose Male or Female to save</span>
        ))}
    </section>
  );
}
