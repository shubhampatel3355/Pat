"use client";

import { formatDateTimeShort } from "@/lib/dates";
import { shortMonthLabel } from "@/lib/payroll";
import { requestTallySyncAction, retryTallyReportsAction } from "@/server/actions/tally";
import type { Freshness, TallyStatusDto } from "@/server/services/tally-status";
import { StatusPill } from "../ui/bits";
import { Button } from "../ui/button";
import { cn } from "../ui/cn";
import { useAction } from "../ui/toast";

const when = (at: string | null) => (at ? formatDateTimeShort(new Date(at)) : "Never");

const CONNECTION: Record<TallyStatusDto["connection"]["state"], { label: string; color: string }> = {
  connected: { label: "Connected", color: "#3E9B52" },
  "tally-offline": { label: "TallyPrime not answering", color: "#E5484D" },
  silent: { label: "No contact", color: "#F5B73B" },
  waiting: { label: "Waiting for the Tally PC", color: "#8A8A8E" },
};

const FRESHNESS: Record<Freshness, { label: string; color: string }> = {
  fresh: { label: "Up to date", color: "#3E9B52" },
  due: { label: "Due for refresh", color: "#F5B73B" },
  stale: { label: "Out of date", color: "#E5484D" },
  never: { label: "Not synced yet", color: "#A8A8AD" },
};

/**
 * How the TallyPrime sync is doing (Settings → Integrations): the Tally PC's last contact, how fresh each kind of
 * report is, how far the history has been copied, and what failed. Sync now and Retry make reports due at the PC's
 * next run, as the app can't reach the PC itself.
 */
export function TallySyncPanel({ status }: { status: TallyStatusDto }) {
  const syncNow = useAction(requestTallySyncAction);
  const retry = useAction(retryTallyReportsAction);
  const c = status.connection;
  const pct = status.backfill.total ? status.backfill.done / status.backfill.total : 0;
  const connection = CONNECTION[c.state];
  const detail =
    c.state === "waiting"
      ? "Nothing yet from the sync program on the Tally PC. Set it up with tally-sync.ps1 -Setup (docs/DEPLOY.md)."
      : c.state === "silent"
        ? `No contact from the Tally PC since ${when(c.lastSeenAt)}. Is it switched on, with its Windows user signed in?`
        : c.state === "tally-offline"
          ? "The Tally PC is in touch, but TallyPrime isn't answering it: open TallyPrime with the company loaded, acting as a server on port 9000."
          : `${c.host ?? "Tally PC"} · sync program ${c.version ?? "1.x"} · last run ${when(c.lastSeenAt)}`;

  return (
    <section aria-label="TallyPrime sync" className="flex flex-col gap-4 rounded-[20px] bg-card p-4 shadow-raised">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="flex h-10 w-10 flex-none items-center justify-center rounded-[14px] bg-surface text-xs font-medium">TA</span>
        <span className="flex min-w-[200px] flex-1 flex-col gap-0.5">
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">TallyPrime sync</span>
            <StatusPill color={connection.color} className="h-[22px] text-[10px]">
              {connection.label}
            </StatusPill>
          </span>
          <span className="text-[11px] leading-4 text-muted">{detail}</span>
        </span>
        <span className="flex flex-wrap gap-2">
          {status.failed.length > 0 && (
            <Button size="sm" variant="secondary" loading={retry.pending} onClick={() => void retry.run({})}>
              Retry failed ({status.failed.length})
            </Button>
          )}
          <Button size="sm" variant="primary" icon="sync" loading={syncNow.pending} onClick={() => void syncNow.run({})}>
            Sync now
          </Button>
        </span>
      </div>

      {status.requestedAt && (
        <p className="m-0 rounded-row bg-surface px-3 py-2 text-xs">
          Sync asked for {when(status.requestedAt)}. The Tally PC picks it up at its next run
          {status.nextRunBy && new Date(status.nextRunBy) > new Date() ? `, by about ${when(status.nextRunBy)}` : ""}.
        </p>
      )}
      {c.outdated && (
        <p className="m-0 rounded-row bg-surface px-3 py-2 text-xs">
          The Tally PC still runs an older sync program{c.version ? ` (${c.version})` : ""}, which uploads only at the end of a run and copies the history slowly.
          Copy the latest scripts/tally-sync.ps1 over it and run it once with -Setup (docs/DEPLOY.md).
        </p>
      )}

      <dl className="m-0 grid grid-cols-[repeat(auto-fit,minmax(min(100%,140px),1fr))] gap-2">
        <Fact label="Payroll last synced" value={when(status.payrollSyncedAt)} />
        <Fact label="Accounts last synced" value={when(status.accountsSyncedAt)} />
        <Fact label="Reports" value={`${status.reports.upToDate} up to date · ${status.reports.due} due · ${status.reports.failed} failed`} className="max-sm:col-span-full" />
      </dl>

      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap justify-between gap-x-3 text-xs">
          <span className="font-medium">History backfill</span>
          <span className="text-muted">
            {status.backfill.done === status.backfill.total ? "Complete" : `${status.backfill.done} of ${status.backfill.total} months`} · {shortMonthLabel(status.backfill.from)} – {shortMonthLabel(status.backfill.to)}
          </span>
        </div>
        <div
          role="progressbar"
          aria-label="History backfill"
          aria-valuemin={0}
          aria-valuemax={status.backfill.total}
          aria-valuenow={status.backfill.done}
          aria-valuetext={`${status.backfill.done} of ${status.backfill.total} months`}
          className="relative h-2 overflow-hidden rounded-pill bg-surface"
        >
          <span className="absolute inset-y-0 left-0 rounded-pill bg-primary transition-[width] duration-600 ease-spring" style={{ width: `${pct * 100}%` }} />
        </div>
      </div>

      <ul aria-label="Data freshness" className="m-0 flex list-none flex-col gap-1 p-0">
        {status.streams.map((s) => {
          const f = s.failing ? { label: "Failing", color: "#E5484D" } : FRESHNESS[s.freshness];
          return (
            <li key={s.stream} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 rounded-row bg-surface px-3 py-2 sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1.1fr)_120px]">
              <span className="min-w-0 text-[13px]">{s.label}</span>
              <span className="text-[11px] text-muted max-sm:order-3">{s.schedule}</span>
              <span className="text-[11px] text-muted max-sm:order-4 max-sm:text-right">{s.partly ? `${s.partly.done} of ${s.partly.total} months in` : s.lastSuccessAt ? `Synced ${when(s.lastSuccessAt)}` : "Not synced yet"}</span>
              <span className="flex justify-end max-sm:order-2">
                <StatusPill color={f.color} className="h-[22px] text-[10px]">
                  {f.label}
                </StatusPill>
              </span>
            </li>
          );
        })}
      </ul>

      {status.failed.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium">Failed reports</span>
          <ul aria-label="Failed reports" className="m-0 flex list-none flex-col gap-1 p-0">
            {status.failed.map((f) => (
              <li key={f.key} className="flex flex-col gap-0.5 rounded-row bg-surface px-3 py-2">
                <span className="flex flex-wrap justify-between gap-x-3 text-[13px]">
                  <span>{f.label}</span>
                  <span className="text-[11px] text-muted">
                    {f.failures} failed attempt{f.failures === 1 ? "" : "s"} · last {when(f.at)}
                    {f.retryAt && new Date(f.retryAt) > new Date() ? ` · next try after ${when(f.retryAt)}` : ""}
                  </span>
                </span>
                <span className="text-[11px] leading-4 text-danger">{f.error}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {status.lastError && (
        <p className="m-0 text-[11px] text-muted">
          Last error {when(status.lastError.at)}: {status.lastError.label}
        </p>
      )}
    </section>
  );
}

function Fact({ label, value, className }: { label: string; value: string; className?: string }) {
  return (
    <div className={cn("flex flex-col gap-0.5 rounded-row bg-surface px-3 py-2", className)}>
      <dt className="text-[11px] text-muted">{label}</dt>
      <dd className="m-0 text-[13px]">{value}</dd>
    </div>
  );
}
