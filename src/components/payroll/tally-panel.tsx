"use client";

import { useState } from "react";
import { formatDateTimeShort } from "@/lib/dates";
import { longMonthLabel, shortMonthLabel } from "@/lib/payroll";
import { linkTallyEmployeeAction } from "@/server/actions/payroll";
import type { TallyPanelDto } from "@/server/services/payroll";
import { StatusPill } from "../ui/bits";
import { Button } from "../ui/button";
import { useAction } from "../ui/toast";

const SELECT = "hit-44 h-[34px] min-w-0 max-w-[220px] cursor-pointer rounded-pill border-0 bg-chip-2 px-2.5 text-xs outline-none focus:shadow-focus disabled:cursor-default disabled:opacity-60";

const months = (periods: string[]) => (periods.length ? periods.map(shortMonthLabel).join(", ") : "no payroll in the synced months");

/** Where payroll stands with TallyPrime: the last sync, and who Tally's employees are in the app. */
export function TallyPanel({ tally, canRun }: { tally: TallyPanelDto; canRun: boolean }) {
  const unlinked = tally.employees.filter((e) => !e.user);
  const linked = tally.employees.filter((e) => e.user);
  const attempt = tally.attempt;
  return (
    <section aria-label="TallyPrime payroll" className="flex flex-col gap-3 rounded-[20px] bg-card p-4 shadow-raised">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">TallyPrime payroll</span>
        {!attempt ? (
          <StatusPill color="#8A8A8E">Waiting for the first sync</StatusPill>
        ) : attempt.ok ? (
          <StatusPill color="#3E9B52">Synced {formatDateTimeShort(new Date(attempt.at))}</StatusPill>
        ) : (
          <StatusPill color="#E5484D">Last sync failed {formatDateTimeShort(new Date(attempt.at))}</StatusPill>
        )}
      </div>
      <p className="m-0 text-xs text-muted">
        {!attempt
          ? "Payslips are copied from TallyPrime once the sync program on the Tally PC has run (see docs/DEPLOY.md)."
          : attempt.message}
        {attempt && !attempt.ok && tally.success ? ` · Payroll last read ${formatDateTimeShort(new Date(tally.success.at))}.` : ""}
        {tally.waitingFor ? ` · The ${longMonthLabel(tally.waitingFor)} run opens once its payroll is in TallyPrime.` : ""}
      </p>
      {!!tally.success?.warnings.length && (
        <ul className="m-0 flex list-disc flex-col gap-0.5 pl-5 text-xs text-muted">
          {tally.success.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}

      {unlinked.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium">
            {unlinked.length === 1 ? "1 employee in TallyPrime isn't" : `${unlinked.length} employees in TallyPrime aren't`} linked to anyone here yet, so
            {unlinked.length === 1 ? " their payslip isn't" : " their payslips aren't"} made:
          </span>
          {unlinked.map((e) => (
            <LinkRow key={e.id} employee={e} people={tally.unlinkedPeople} canRun={canRun} />
          ))}
        </div>
      )}

      {linked.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted">
            {linked.length} linked employee{linked.length === 1 ? "" : "s"}
          </summary>
          <div className="mt-1.5 flex flex-col gap-1">
            {linked.map((e) => (
              <LinkRow key={e.id} employee={e} people={tally.unlinkedPeople} canRun={canRun} />
            ))}
          </div>
        </details>
      )}
    </section>
  );
}

function LinkRow({ employee, people, canRun }: { employee: TallyPanelDto["employees"][number]; people: TallyPanelDto["unlinkedPeople"]; canRun: boolean }) {
  const [choice, setChoice] = useState(employee.user?.id ?? "");
  const link = useAction(linkTallyEmployeeAction);
  const options = employee.user ? [employee.user, ...people] : people;
  const changed = choice !== (employee.user?.id ?? "");
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-row bg-surface px-3 py-2">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[13px]">{employee.name}</span>
        <span className="text-[11px] text-muted">{months(employee.periods)}</span>
      </span>
      <select aria-label={`Who “${employee.name}” is in the app`} value={choice} disabled={!canRun} onChange={(e) => setChoice(e.target.value)} className={SELECT}>
        <option value="">Not linked</option>
        {options.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      {canRun && (
        <Button size="sm" variant={changed ? "primary" : "secondary"} disabled={!changed} loading={link.pending} onClick={() => void link.run({ id: employee.id, userId: choice || null })}>
          {choice ? "Link" : "Unlink"}
        </Button>
      )}
    </div>
  );
}
