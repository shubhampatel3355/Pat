"use client";

import { useMemo, useRef, useState } from "react";
import { formatDate } from "@/lib/dates";
import { builtInRule, fmtDays, GENDER_LABEL, type Gender, isPaidLeave, isUnpaidLeave, MONTH_NAMES, parseIcsHolidays } from "@/lib/leave";
import { deleteHolidayAction, deleteLeaveTypeAction, importHolidaysAction, saveHolidayAction, saveLeaveTypeAction, setLeaveTypeActiveAction } from "@/server/actions/leave";
import type { HolidayDto, LeaveTypeDto } from "@/server/services/leave";
import { Toggle } from "../ui/bits";
import { Button } from "../ui/button";
import { cn } from "../ui/cn";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { DateField } from "../ui/date-time-field";
import { FIELD, FormError, inputClass, LABEL } from "../ui/field";
import { Drawer } from "../ui/overlay";
import { useAction, useToast } from "../ui/toast";
import { LeavePolicy } from "./leave-policy";
import { SoftButton } from "./leave-requests";
import type { LeaveModel } from "./model";

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const SELECT = inputClass("light", "h-11 cursor-pointer px-3");

// ── Holidays ──────────────────────────────────────────────────────────────────

export function HolidaysTab({ m }: { m: LeaveModel }) {
  const { show } = useToast();
  const thisYear = m.today.slice(0, 4);
  const [year, setYear] = useState(thisYear);
  const [form, setForm] = useState<{ id: string | null; date: string; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<HolidayDto | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const save = useAction(saveHolidayAction, {
    onSuccess: () => {
      if (form) setYear(form.date.slice(0, 4));
      setForm(null);
    },
    onError: (r) => setError(r.error),
  });
  const remove = useAction(deleteHolidayAction, { onSuccess: () => setRemoving(null), onError: () => setRemoving(null) });
  const importIcs = useAction(importHolidaysAction, { onSuccess: (r) => r.data?.year && setYear(r.data.year) });

  const years = useMemo(() => [...new Set([thisYear, ...m.data.holidays.map((h) => h.date.slice(0, 4))])].sort(), [m.data.holidays, thisYear]);
  const rows = m.data.holidays.filter((h) => h.date.startsWith(year));

  const submit = () => {
    if (!form) return;
    const name = form.name.trim();
    if (!form.date) return setError("Choose the date");
    if (name.length < 2) return setError("Enter the holiday name");
    if (m.data.holidays.some((h) => h.id !== form.id && h.date === form.date)) return setError("A holiday is already set on this date");
    void save.run({ id: form.id, date: form.date, name });
  };

  const onFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0];
    e.target.value = "";
    if (!picked) return;
    if (picked.size > 2_000_000) return show("That calendar file is too large (2 MB at most)", "error");
    const reader = new FileReader();
    reader.onload = () => {
      const days = parseIcsHolidays(String(reader.result ?? "")).slice(0, 500);
      if (!days.length) return show("No all-day events found in that calendar file", "error");
      void importIcs.run({ days: days.map(([date, name]) => ({ date, name: name.length >= 2 ? name : "Holiday" })) });
    };
    reader.readAsText(picked);
  };

  return (
    <section aria-label="Holidays" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <label className="flex items-center gap-2">
          <span className={LABEL}>Year</span>
          <select value={year} onChange={(e) => setYear(e.target.value)} className={inputClass("light", "h-10 w-auto cursor-pointer px-3 text-[13px]")}>
            {years.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        </label>
        <div className="flex flex-wrap gap-2">
          <input ref={file} type="file" accept=".ics,text/calendar" className="hidden" onChange={onFile} aria-label="Outlook calendar file" />
          <Button variant="surface" icon="upload" iconSize={14} loading={importIcs.pending} onClick={() => file.current?.click()} title="All-day events in an Outlook calendar (.ics) file become holidays">
            Import from Outlook
          </Button>
          <Button
            icon="plus"
            onClick={() => {
              setError(null);
              setForm({ id: null, date: "", name: "" });
            }}
          >
            Add holiday
          </Button>
        </div>
      </div>
      <div className="flex flex-col gap-2">
        {rows.map((h) => {
          const d = new Date(`${h.date}T00:00:00Z`);
          return (
            <div key={h.id} className={cn("flex items-center gap-3 rounded-[20px] bg-surface px-3.5 py-3 shadow-raised", h.date < m.today && "opacity-60")}>
              <span className="flex h-12 w-12 flex-none flex-col items-center justify-center rounded-[14px] bg-primary leading-[1.1] text-white">
                <span className="text-base font-semibold">{d.getUTCDate()}</span>
                <span className="text-[10px] uppercase tracking-[.04em]">{MONTH_NAMES[d.getUTCMonth()]!.slice(0, 3)}</span>
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium">{h.name}</span>
                  {h.source === "outlook" && <span className="flex h-5 items-center rounded-pill bg-chip px-2 text-[10px] font-medium">Outlook</span>}
                </span>
                <span className="text-xs text-muted">{WEEKDAY_NAMES[d.getUTCDay()]}</span>
              </span>
              <SoftButton
                tone="card"
                onClick={() => {
                  setError(null);
                  setForm({ id: h.id, date: h.date, name: h.name });
                }}
                aria-label={`Edit ${h.name}`}
              >
                Edit
              </SoftButton>
              <SoftButton tone="card" onClick={() => setRemoving(h)} aria-label={`Delete ${h.name}`}>
                Delete
              </SoftButton>
            </div>
          );
        })}
        {rows.length === 0 && <div className="rounded-card bg-surface px-5 py-8 text-center text-sm text-muted">No holidays set for this year. Use “Add holiday” to add one.</div>}
      </div>

      <Drawer
        open={!!form}
        onClose={() => setForm(null)}
        title={form?.id ? "Edit holiday" : "Add holiday"}
        subtitle="Shown on the leave calendar and not counted as leave days"
        footer={
          <>
            <Button variant="secondary" onClick={() => setForm(null)}>
              Cancel
            </Button>
            <Button onClick={submit} loading={save.pending}>
              {form?.id ? "Save changes" : "Add holiday"}
            </Button>
          </>
        }
      >
        {form && (
          <>
            <label className="flex flex-col gap-1.5">
              <span className={LABEL}>Date</span>
              <DateField
                value={form.date}
                onChange={(date) => {
                  setError(null);
                  setForm({ ...form, date });
                }}
                className={FIELD}
              />
            </label>
            <label className="flex flex-col gap-1.5">
              <span className={LABEL}>Holiday name</span>
              <input
                value={form.name}
                maxLength={80}
                onChange={(e) => {
                  setError(null);
                  setForm({ ...form, name: e.target.value });
                }}
                placeholder="e.g. Diwali"
                className={FIELD}
              />
            </label>
            <FormError message={error} />
          </>
        )}
      </Drawer>

      <ConfirmDialog
        open={!!removing}
        title="Delete this holiday?"
        body={removing ? `${removing.name} (${formatDate(removing.date)}) will count as a working day again.` : ""}
        confirmLabel="Delete holiday"
        pending={remove.pending}
        onConfirm={() => removing && void remove.run({ id: removing.id })}
        onClose={() => setRemoving(null)}
      />
    </section>
  );
}

// ── Leave types ───────────────────────────────────────────────────────────────

interface TypeForm {
  id: string | null;
  name: string;
  quota: string;
  credit: string;
  carry: "Yes" | "No";
  paid: "Paid" | "Unpaid";
  only: "All" | Gender;
}

export function LeaveTypesTab({ m }: { m: LeaveModel }) {
  const { show } = useToast();
  const [form, setForm] = useState<TypeForm | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<LeaveTypeDto | null>(null);
  const save = useAction(saveLeaveTypeAction, { onSuccess: () => setForm(null), onError: (r) => setError(r.error) });
  const remove = useAction(deleteLeaveTypeAction, { onSuccess: () => setRemoving(null), onError: () => setRemoving(null) });
  const onOff = useAction(setLeaveTypeActiveAction);
  const [switching, setSwitching] = useState<string | null>(null);

  const open = (t: LeaveTypeDto | null) => {
    setError(null);
    setForm(
      t
        ? { id: t.id, name: t.name, quota: String(t.quota), credit: String(t.credit), carry: t.carry ? "Yes" : "No", paid: t.paid ? "Paid" : "Unpaid", only: t.gender ?? "All" }
        : { id: null, name: "", quota: "12", credit: "1", carry: "No", paid: "Paid", only: "All" },
    );
  };
  const set = <K extends keyof TypeForm>(k: K, v: TypeForm[K]) => {
    setError(null);
    setForm((f) => (f ? { ...f, [k]: v } : f));
  };

  const submit = () => {
    if (!form) return;
    const name = form.name.trim();
    const quota = Number(form.quota);
    const credit = Number(form.credit);
    if (name.length < 2) return setError("Enter a leave type name");
    if (m.data.types.some((t) => t.id !== form.id && t.name.toLowerCase() === name.toLowerCase())) return setError("A leave type with this name already exists");
    if (!(quota > 0) || quota > 366) return setError("Annual quota must be between 1 and 366 days");
    if (!(credit > 0) || credit > quota) return setError("Monthly credit must be above 0 and not more than the annual quota");
    if (quota * 2 !== Math.round(quota * 2) || credit * 2 !== Math.round(credit * 2)) return setError("Use whole or half days");
    void save.run({ id: form.id, name, quota, credit, carry: form.carry === "Yes", paid: form.paid === "Paid", gender: form.only === "All" ? null : form.only });
  };

  return (
    <section aria-label="Leave types" className="flex flex-col gap-3">
      <LeavePolicy />
      <div className="flex justify-end">
        <Button icon="plus" onClick={() => open(null)}>
          Add leave type
        </Button>
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))] gap-2">
        {m.data.types.map((t) => (
          <div key={t.id} className={cn("flex flex-col gap-2.5 rounded-[20px] p-4 shadow-raised transition-colors duration-200", t.active ? "bg-card" : "bg-surface")}>
            <div className="flex items-center gap-1.5">
              <h2 className="m-0 flex min-w-0 flex-1 items-center gap-2 text-[15px] font-medium">
                <span className="h-2.5 w-2.5 flex-none rounded" style={{ background: t.color }} />
                <span className="truncate">{t.name}</span>
              </h2>
              {t.code ? (
                <span
                  title={builtInRule(t)}
                  className="flex h-6 items-center rounded-pill bg-chip px-2.5 text-[11px] font-medium"
                >
                  Rules locked
                </span>
              ) : (
                <>
                  <SoftButton tone="surface" onClick={() => open(t)} aria-label={`Edit ${t.name}`}>
                    Edit
                  </SoftButton>
                  <SoftButton
                    tone="surface"
                    onClick={() => (t.used ? show(`${t.name} already has requests, so it can't be deleted. Turn it off instead.`, "error") : setRemoving(t))}
                    aria-label={`Delete ${t.name}`}
                  >
                    Delete
                  </SoftButton>
                </>
              )}
            </div>
            <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3.5 gap-y-1.5 text-[13px]">
              <dt className="text-muted">Annual quota</dt>
              <dd className="m-0 text-right">{fmtDays(t.quota)} days</dd>
              <dt className="text-muted">Monthly credit</dt>
              <dd className="m-0 text-right">{isUnpaidLeave(t) ? "All from 1 Jan" : `${fmtDays(t.credit)} / month`}</dd>
              <dt className="text-muted">Carry-forward</dt>
              <dd className="m-0 text-right">{isPaidLeave(t) ? "Month to month; lapses 31 Dec" : isUnpaidLeave(t) ? "No; lapses 31 Dec" : t.carry ? "Yes" : "No"}</dd>
              <dt className="text-muted">Paid</dt>
              <dd className="m-0 text-right">{t.paid ? "Paid" : "Unpaid"}</dd>
              <dt className="text-muted">Available to</dt>
              <dd className="m-0 text-right">{t.gender ? `${GENDER_LABEL[t.gender]} only` : "All employees"}</dd>
            </dl>
            {/* Off: no new requests. History, balances and pending requests stay, so a used type can be retired. */}
            <div className="mt-auto flex items-center gap-3 border-t border-chip/60 pt-2.5">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-[13px] font-medium">{t.active ? "On" : "Off"}</span>
                <span className="text-[11px] text-muted">{t.active ? "Employees can request it" : "No new requests; its history stays"}</span>
              </span>
              <Toggle
                label={`Offer ${t.name} to employees`}
                checked={t.active}
                disabled={onOff.pending && switching === t.id}
                onChange={(active) => {
                  setSwitching(t.id);
                  void onOff.run({ id: t.id, active });
                }}
              />
            </div>
          </div>
        ))}
      </div>
      {m.data.types.length === 0 && <div className="rounded-card bg-surface px-5 py-8 text-center text-sm text-muted">No leave types yet. Use “Add leave type” to create the first one.</div>}

      <Drawer
        open={!!form}
        onClose={() => setForm(null)}
        title={form?.id ? "Edit leave type" : "Add leave type"}
        subtitle="Applies to balances, requests and reports"
        footer={
          <>
            <Button variant="secondary" onClick={() => setForm(null)}>
              Cancel
            </Button>
            <Button onClick={submit} loading={save.pending}>
              {form?.id ? "Save changes" : "Add leave type"}
            </Button>
          </>
        }
      >
        {form && (
          <>
            <label className="flex flex-col gap-1.5">
              <span className={LABEL}>Leave type name</span>
              <input value={form.name} maxLength={60} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Maternity Leave" className={FIELD} />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1.5">
                <span className={LABEL}>Annual quota (days)</span>
                <input type="number" min={0.5} max={366} step={0.5} value={form.quota} onChange={(e) => set("quota", e.target.value)} className={FIELD} />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className={LABEL}>Monthly credit (days)</span>
                <input type="number" min={0.5} max={366} step={0.5} value={form.credit} onChange={(e) => set("credit", e.target.value)} className={FIELD} />
              </label>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1.5">
                <span className={LABEL}>Carry-forward</span>
                <select value={form.carry} onChange={(e) => set("carry", e.target.value as TypeForm["carry"])} className={SELECT}>
                  <option value="No">No</option>
                  <option value="Yes">Yes</option>
                </select>
              </label>
              <label className="flex flex-col gap-1.5">
                <span className={LABEL}>Paid</span>
                <select value={form.paid} onChange={(e) => set("paid", e.target.value as TypeForm["paid"])} className={SELECT}>
                  <option value="Paid">Paid</option>
                  <option value="Unpaid">Unpaid</option>
                </select>
              </label>
            </div>
            <label className="flex flex-col gap-1.5">
              <span className={LABEL}>Available to</span>
              <select value={form.only} onChange={(e) => set("only", e.target.value as TypeForm["only"])} className={SELECT}>
                <option value="All">All employees</option>
                <option value="FEMALE">Female employees only</option>
                <option value="MALE">Male employees only</option>
              </select>
            </label>
            <FormError message={error} />
          </>
        )}
      </Drawer>

      <ConfirmDialog
        open={!!removing}
        title="Delete this leave type?"
        body={removing ? `${removing.name} will no longer be offered for new requests.` : ""}
        confirmLabel="Delete leave type"
        pending={remove.pending}
        onConfirm={() => removing && void remove.run({ id: removing.id })}
        onClose={() => setRemoving(null)}
      />
    </section>
  );
}
