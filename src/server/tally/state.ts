import "server-only";
import { db, type Tx } from "../db";
import type { PayHead, PayHeadKind } from "./parse";
import { retryDelay, type ReportState } from "./schedule";

/**
 * Where the TallyPrime sync stands, kept in the database: each report's last attempt and success (tally_sync_reports),
 * the sync program's last contact, and Tally's pay head list. Nothing here holds amounts.
 */

export interface StoredReport extends ReportState {
  hash: string | null;
  records: number | null;
  warnings: string[];
}

export async function reportStates(client: Tx | typeof db = db): Promise<Map<string, StoredReport>> {
  const rows = await client.tallySyncReport.findMany();
  return new Map(rows.map((r) => [r.key, r]));
}

export type Outcome = { ok: true; records?: number; hash?: string; warnings?: string[] } | { ok: false; error: string };

/** Records how reading a report went. A failure backs the report off (15 min, 30, 1 h… up to 6 h). */
export async function recordOutcome(key: string, outcome: Outcome, client: Tx | typeof db = db): Promise<void> {
  const now = new Date();
  if (outcome.ok) {
    const data = {
      lastAttemptAt: now,
      lastSuccessAt: now,
      lastError: null,
      failures: 0,
      retryAt: null,
      ...(outcome.records !== undefined ? { records: outcome.records } : {}),
      ...(outcome.hash !== undefined ? { hash: outcome.hash } : {}),
      ...(outcome.warnings !== undefined ? { warnings: outcome.warnings } : {}),
    };
    await client.tallySyncReport.upsert({ where: { key }, create: { key, ...data }, update: data });
    return;
  }
  const failures = ((await client.tallySyncReport.findUnique({ where: { key }, select: { failures: true } }))?.failures ?? 0) + 1;
  const data = { lastAttemptAt: now, lastError: outcome.error.slice(0, 1000), failures, retryAt: new Date(now.getTime() + retryDelay(failures)) };
  await client.tallySyncReport.upsert({ where: { key }, create: { key, ...data }, update: data });
}

/** Makes reports due at the sync program's next run (Sync now; Retry also drops the pause after failures). */
export async function requestReports(keys: string[], opts: { retry?: boolean } = {}, client: Tx | typeof db = db): Promise<void> {
  const now = new Date();
  for (const key of keys) {
    const data = { requestedAt: now, ...(opts.retry ? { retryAt: null } : {}) };
    await client.tallySyncReport.upsert({ where: { key }, create: { key, ...data }, update: data });
  }
}

// ── The sync program ──────────────────────────────────────────────────────────

export const TALLY_AGENT_SETTING = "tally.agent";

export interface TallyAgentState {
  /** The latest time the program on the Tally PC got in touch. */
  lastSeenAt: string | null;
  version: string | null;
  host: string | null;
  /** The latest time TallyPrime answered the program, and the latest time it didn't. */
  tallyAnsweredAt: string | null;
  tallyOfflineAt: string | null;
  /** The latest run's plan: when it was asked for, and how many reports were due. */
  planAt: string | null;
  planned: number | null;
}

export async function agentState(): Promise<TallyAgentState> {
  const v = ((await db.setting.findUnique({ where: { key: TALLY_AGENT_SETTING } }))?.value ?? {}) as Partial<TallyAgentState>;
  return {
    lastSeenAt: v.lastSeenAt ?? null,
    version: v.version ?? null,
    host: v.host ?? null,
    tallyAnsweredAt: v.tallyAnsweredAt ?? null,
    tallyOfflineAt: v.tallyOfflineAt ?? null,
    planAt: v.planAt ?? null,
    planned: v.planned ?? null,
  };
}

/** Merges into the program's state in one statement, so a plan and an upload arriving together lose nothing. */
export async function noteAgent(patch: Partial<TallyAgentState>): Promise<void> {
  const value = JSON.stringify(Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)));
  await db.$executeRaw`
    INSERT INTO settings (key, value, updated_at) VALUES (${TALLY_AGENT_SETTING}, ${value}::jsonb, now())
    ON CONFLICT (key) DO UPDATE SET value = settings.value || EXCLUDED.value, updated_at = now()`;
}

// ── Tally's pay heads ─────────────────────────────────────────────────────────

/** Tally's pay head list as last read with the payroll: classing ledgers (which are salaries) uses it too. */
export const TALLY_PAYHEADS_SETTING = "tally.payheads";

export async function savePayHeads(heads: Map<string, PayHead>): Promise<void> {
  const value = { at: new Date().toISOString(), heads: [...heads.values()].map((h) => [h.name, h.kind, h.label]) };
  await db.setting.upsert({ where: { key: TALLY_PAYHEADS_SETTING }, create: { key: TALLY_PAYHEADS_SETTING, value }, update: { value } });
}

export async function storedPayHeads(): Promise<Map<string, PayHead> | null> {
  const v = (await db.setting.findUnique({ where: { key: TALLY_PAYHEADS_SETTING } }))?.value as { heads?: [string, PayHeadKind | null, string][] } | undefined;
  if (!v?.heads?.length) return null;
  return new Map(v.heads.map(([name, kind, label]) => [name, { name, kind, label }]));
}
