"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { WIP_REMARK } from "@/lib/constants";
import { formatCompactINR, groupIndian } from "@/lib/money";
import { fileExt, formatBytes } from "@/lib/upload-client";
import { MAX_IMPORT_BYTES, MAX_IMPORT_ROWS, WIP_COLUMNS, type WipImportReport } from "@/lib/wip-sheet";
import { Button } from "../ui/button";
import { cn } from "../ui/cn";
import { Icon } from "../ui/icon";
import { Drawer } from "../ui/overlay";
import { useToast } from "../ui/toast";
import { useDownload } from "../ui/use-download";

interface ImportResult {
  imported: number;
  ids: string[];
  report: WipImportReport;
}

type Step =
  | { kind: "idle" }
  | { kind: "checking"; file: File }
  | { kind: "checked"; file: File; report: WipImportReport }
  | { kind: "importing"; file: File; report: WipImportReport }
  | { kind: "failed"; file: File | null; error: string };

/** Long reports show this many rows of each kind (the counts are always complete). */
const SHOW_PROBLEMS = 200;
const SHOW_READY = 100;
const REQUIRED = WIP_COLUMNS.filter((c) => c.required).map((c) => c.header);
const plural = (n: number, one: string, many = `${one}s`) => `${groupIndian(String(n))} ${n === 1 ? one : many}`;

async function send(file: File, mode: "check" | "import"): Promise<{ report?: WipImportReport; result?: ImportResult; error?: string }> {
  const body = new FormData();
  body.set("file", file);
  body.set("mode", mode);
  try {
    const res = await fetch("/api/wip/import", { method: "POST", body, credentials: "same-origin" });
    const json = (await res.json().catch(() => null)) as { report?: WipImportReport; result?: ImportResult; error?: string } | null;
    if (!res.ok || !json) return { error: json?.error ?? (mode === "check" ? "The file could not be checked. Try again shortly." : "The import could not be completed. Nothing was added.") };
    return json;
  } catch {
    return { error: "Network problem — please try again." };
  }
}

/** What the browser can tell before uploading: the file type and size. */
function fileProblem(file: File): string | null {
  const ext = file.name.split(".").pop()?.toLowerCase();
  if (ext === "xls") return "This is an old Excel (.xls) file. In Excel, use File › Save As › Excel Workbook (.xlsx), then import that file.";
  if (ext !== "csv" && ext !== "xlsx" && ext !== "txt") return "Choose a .csv or .xlsx file.";
  if (!file.size) return "This file is empty.";
  if (file.size > MAX_IMPORT_BYTES) return `Import a file of at most ${MAX_IMPORT_BYTES / 1024 / 1024} MB.`;
  return null;
}

/**
 * Import WIP rows from a CSV or Excel file. Choosing a file checks it straight away (nothing is saved); the report
 * lists each row with a problem and what's wrong with it, and "Import" adds the rows that are ready. The server reads
 * and checks the file again when importing, so what it adds is always what it checked.
 */
export function WipImport({ open, onClose, onImported, mustIncludeMe }: { open: boolean; onClose: () => void; onImported: (ids: string[]) => void; mustIncludeMe: boolean }) {
  const router = useRouter();
  const { show } = useToast();
  const { download, pending: templatePending } = useDownload();
  const [step, setStep] = useState<Step>({ kind: "idle" });
  const [over, setOver] = useState(false);
  const inputId = useId();
  const attempt = useRef(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const choose = async (file: File | undefined) => {
    if (!file) return;
    const id = ++attempt.current;
    const problem = fileProblem(file);
    if (problem) return setStep({ kind: "failed", file, error: problem });
    setStep({ kind: "checking", file });
    const out = await send(file, "check");
    if (id !== attempt.current) return;
    setStep(out.report ? { kind: "checked", file, report: out.report } : { kind: "failed", file, error: out.error ?? "The file could not be checked." });
  };

  const runImport = async () => {
    if (step.kind !== "checked") return;
    const { file, report } = step;
    const id = ++attempt.current;
    setStep({ kind: "importing", file, report });
    const out = await send(file, "import");
    if (!out.result) {
      if (id === attempt.current) setStep({ kind: "failed", file, error: out.error ?? "The import could not be completed. Nothing was added." });
      else show(out.error ?? "The import could not be completed.", "error");
      return;
    }
    const { imported, ids, report: after } = out.result;
    if (!imported) {
      if (id === attempt.current) setStep({ kind: "checked", file, report: after });
      show("Nothing was imported. The rows have problems now.", "error");
      return;
    }
    const skipped = after.problems.length;
    show(`${plural(imported, "row")} imported${skipped ? ` · ${groupIndian(String(skipped))} skipped` : ""}`);
    router.refresh();
    if (alive.current && id === attempt.current) onImported(ids);
  };

  const file = step.kind === "idle" ? null : step.file;
  const report = step.kind === "checked" || step.kind === "importing" ? step.report : null;
  const readyCount = report && !report.fileProblems.length ? report.ready.length : 0;
  const busy = step.kind === "checking" || step.kind === "importing";

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width={600}
      title="Import WIP"
      subtitle="Add many tenants / leads at once from an Excel or CSV file"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {step.kind === "importing" ? "Close" : "Cancel"}
          </Button>
          <Button icon="upload" disabled={!readyCount || busy} loading={step.kind === "importing"} onClick={() => void runImport()}>
            {step.kind === "importing" ? "Importing…" : readyCount ? `Import ${plural(readyCount, "row")}` : "Import"}
          </Button>
        </>
      }
    >
      <section aria-labelledby={`${inputId}-template`} className="flex flex-col gap-3 rounded-[20px] bg-surface p-4">
        <div className="flex flex-col gap-1">
          <h3 id={`${inputId}-template`} className="m-0 text-sm font-medium">
            1 · Fill in the template
          </h3>
          <p className="m-0 text-xs leading-[18px] text-muted">One row per tenant / lead, under the template&apos;s column headings. Delete the two sample rows before importing.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {(
            [
              ["xlsx", "Excel template"],
              ["csv", "CSV template"],
            ] as const
          ).map(([format, label]) => (
            <Button
              key={format}
              variant="surface"
              size="sm"
              icon="download"
              iconSize={13}
              loading={templatePending === `template-${format}`}
              onClick={() => void download(`/api/wip/template?format=${format}`, `WIP-import-template.${format}`, `template-${format}`)}
            >
              {label}
            </Button>
          ))}
        </div>
        <ul className="m-0 flex list-disc flex-col gap-1 pl-4 text-xs leading-[18px] text-muted">
          <li>Required: {REQUIRED.join(", ")}. Per sq ft rows also need Area (sq ft), and Per seat rows need Seats.</li>
          <li>Brokers: names or work emails of active team members, separated by semicolons. A blank Primary Brokers cell means you; an outside broker can go in Secondary Brokers.</li>
          {mustIncludeMe && <li className="text-ink">You can import only rows you&apos;re a broker on: put yourself in Primary or Secondary Brokers, or leave Primary Brokers blank.</li>}
          <li>A row already in WIP (same tenant, building and location) is skipped, so importing a file twice adds nothing twice.</li>
          <li>
            Up to {groupIndian(String(MAX_IMPORT_ROWS))} rows and {MAX_IMPORT_BYTES / 1024 / 1024} MB per file. Rows with problems are skipped and listed; fix them and import the file again.
          </li>
        </ul>
      </section>

      <section aria-labelledby={`${inputId}-file`} className="flex flex-col gap-3">
        <h3 id={`${inputId}-file`} className="m-0 text-sm font-medium">
          2 · Choose the file
        </h3>
        <label
          htmlFor={inputId}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            if (!busy) void choose(e.dataTransfer.files[0]);
          }}
          className={cn(
            "flex cursor-pointer items-center gap-3 rounded-[20px] border-[1.5px] border-dashed p-4 transition-colors",
            file ? "min-h-[72px]" : "min-h-[120px] flex-col justify-center text-center",
            over ? "border-primary bg-field" : "border-neutral bg-surface hover:border-primary hover:bg-field",
            busy && "pointer-events-none opacity-70",
          )}
        >
          {file ? (
            <>
              <span className="flex h-10 w-10 flex-none items-center justify-center rounded-pill bg-card text-[10px] font-medium text-navy-950">{fileExt(file.name)}</span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[13px] font-medium" title={file.name}>
                  {file.name}
                </span>
                <span className="text-[11px] text-muted">{formatBytes(file.size)}</span>
              </span>
              <span className="flex-none text-xs font-medium text-link">Choose another file</span>
            </>
          ) : (
            <>
              <span className="flex h-10 w-10 items-center justify-center rounded-pill bg-chip-2">
                <Icon name="upload" size={18} strokeWidth={1.6} color="var(--color-link)" />
              </span>
              <span className="text-[13px] font-medium">Choose a .csv or .xlsx file</span>
              <span className="text-[11px] text-muted">or drop it here · it&apos;s checked before anything is added</span>
            </>
          )}
          <input
            id={inputId}
            type="file"
            accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            aria-label="WIP file to import"
            disabled={busy}
            className="sr-only"
            onChange={(e) => {
              void choose(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
        </label>

        <div aria-live="polite" className="flex flex-col gap-3">
          {step.kind === "checking" && (
            <span role="status" className="flex items-center gap-2 text-[13px] text-muted">
              <span className="h-3.5 w-3.5 animate-spin rounded-pill border-2 border-chip border-t-primary" aria-hidden="true" />
              Checking {step.file.name}…
            </span>
          )}
          {step.kind === "failed" && (
            <p role="alert" className="m-0 animate-item-in rounded-row bg-surface px-3.5 py-3 text-[13px] leading-[18px] text-danger">
              {step.error}
            </p>
          )}
          {report && <ImportReport report={report} />}
        </div>
      </section>
    </Drawer>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: "ok" | "bad" }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-row bg-surface px-3 py-2.5">
      <span className="text-[11px] text-muted">{label}</span>
      <span className={cn("text-xl font-light tabular-nums", tone === "ok" && "text-link", tone === "bad" && "text-danger")}>{groupIndian(String(value))}</span>
    </div>
  );
}

function ImportReport({ report }: { report: WipImportReport }) {
  const { fileProblems, ignoredColumns, total, ready, problems } = report;
  if (fileProblems.length)
    return (
      <div role="alert" className="flex animate-item-in flex-col gap-1.5 rounded-row bg-surface px-3.5 py-3 text-[13px] leading-[18px]">
        <span className="font-medium text-danger">This file can&apos;t be imported</span>
        <ul className="m-0 flex list-disc flex-col gap-1 pl-4">
          {fileProblems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      </div>
    );

  return (
    <div className="flex animate-item-in flex-col gap-3">
      <div role="group" aria-label="Check result" className="grid grid-cols-3 gap-2">
        <Stat label="Rows in file" value={total} />
        <Stat label="Ready to import" value={ready.length} tone="ok" />
        <Stat label="With problems" value={problems.length} tone={problems.length ? "bad" : undefined} />
      </div>
      {ignoredColumns.length > 0 && <p className="m-0 text-xs leading-[18px] text-muted">Not WIP columns, so their cells are skipped: {ignoredColumns.join(", ")}.</p>}

      {problems.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <h4 className="m-0 text-[13px] font-medium">Rows with problems · these are skipped</h4>
          <ul aria-label="Rows with problems" className="m-0 flex list-none flex-col gap-1.5 p-0">
            {problems.slice(0, SHOW_PROBLEMS).map((p) => (
              <li key={p.line} className="flex flex-col gap-1 rounded-row bg-surface px-3 py-2.5 text-[13px] leading-[18px]">
                <span className="min-w-0 break-words font-medium">
                  Row {p.line}
                  {p.tenantName ? ` · ${p.tenantName}` : ""}
                </span>
                <ul className="m-0 flex list-disc flex-col gap-0.5 pl-4 text-danger">
                  {p.messages.map((m) => (
                    <li key={m}>{m}</li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
          {problems.length > SHOW_PROBLEMS && <span className="text-xs text-muted">and {plural(problems.length - SHOW_PROBLEMS, "more row")} with problems</span>}
        </div>
      )}

      {ready.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <h4 className="m-0 text-[13px] font-medium">Ready to import</h4>
          <ul aria-label="Rows ready to import" className="m-0 flex list-none flex-col gap-1.5 p-0">
            {ready.slice(0, SHOW_READY).map((r) => (
              <li key={r.line} className="flex flex-col gap-0.5 rounded-row bg-surface px-3 py-2.5 text-[13px] leading-[18px]">
                <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <span className="min-w-0 break-words font-medium">{r.tenantName}</span>
                  <span className="tabular-nums">{formatCompactINR(r.feesPaise)}</span>
                </span>
                <span className="break-words text-xs text-muted">
                  Row {r.line} · {r.place} · {WIP_REMARK[r.remark].label}
                </span>
                <span className="break-words text-xs text-muted">{r.brokers}</span>
                {r.notes.map((n) => (
                  <span key={n} className="text-xs text-ink">
                    {n}
                  </span>
                ))}
              </li>
            ))}
          </ul>
          {ready.length > SHOW_READY && <span className="text-xs text-muted">and {plural(ready.length - SHOW_READY, "more row")} ready</span>}
        </div>
      )}
    </div>
  );
}
