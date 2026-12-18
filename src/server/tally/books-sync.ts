import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { isoDateIST, isoToDate } from "@/lib/dates";
import { shortMonthLabel } from "@/lib/payroll";
import { db, type Tx } from "../db";
import { logger } from "../logger";
import { TALLY_BOOKS_SETTING, tallyBooksState, type TallyBooksState } from "../services/finance-tally";
import { classifyLedgers, parseDayBook, parseGroups, parseLedgers, type BookVoucher } from "./books";
import { errorText, outline, parsePayHeads, parseXml, TALLY_OFFLINE, tallyError, type PayHead, type XNode } from "./parse";
import type { TallyResult } from "./requests";
import { bookRange, currentYearMonths, dayBookKey, HOUR, MASTERS_KEY, monthOfKey, monthsStored } from "./schedule";
import { recordOutcome, reportStates, requestReports } from "./state";

/**
 * TallyPrime's books for the Finance page, read report by report as the sync program uploads them: the group, ledger
 * and pay head lists ("masters": what each ledger counts as, and its balance today), and the Day Book a month at a time.
 * Each is stored on its own, so a backfill that stops part-way keeps what it finished. A month's vouchers are
 * replaced as a whole, and only when they've changed: re-reading a month brings across edits, cancellations and
 * deletions in Tally, and reading it twice stores it once. Nothing is kept from a reply that couldn't be read in full.
 */

export interface BooksSummary {
  ok: boolean;
  message: string;
  months?: string[];
  vouchers?: number;
  warnings?: string[];
  /** When a reply had nothing the app could read: its layout (tag names only, no values). */
  layout?: string[];
}

/** How one report in an upload went. */
export interface ReportOutcome {
  key: string;
  ok: boolean;
  message: string;
  /** TallyPrime wasn't answering on the PC: not a fault of the report, which stays due. */
  offline?: boolean;
  layout?: string[];
  /** Day Book months: vouchers read, and whether they differed from what was stored. */
  vouchers?: number;
  changed?: boolean;
  ledgers?: number;
}

const plural = (n: number, word: string) => `${n.toLocaleString("en-IN")} ${word}${n === 1 ? "" : "s"}`;
export const OFFLINE = "TallyPrime wasn't answering on the Tally PC (is it open, with the company loaded and set to act as a server?)";

/** One request's reply as a parsed tree, or why there isn't one. */
function reply(r: TallyResult | undefined, what: string): { root: XNode } | { ok: false; message: string; offline?: boolean } {
  if (!r) return { ok: false, message: `TallyPrime's ${what} wasn't in the sync` };
  if (!r.ok || !r.xml) {
    const reason = r.error ?? "no reply";
    return TALLY_OFFLINE.test(reason) ? { ok: false, message: OFFLINE, offline: true } : { ok: false, message: `TallyPrime didn't send its ${what}: ${reason}` };
  }
  const root = parseXml(r.xml);
  const err = tallyError(root);
  return err ? { ok: false, message: `TallyPrime refused to send its ${what}: ${err}` } : { root };
}

/** Books are written one report at a time, whoever sends them, so a report sent twice at once can't be stored twice. */
const lockBooks = (tx: Tx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('pm-tally-books'))`;

// ── Groups and ledgers ────────────────────────────────────────────────────────

/** Tally's pay head list, which tells which expense ledgers are salaries: null when it couldn't be read. */
function payHeadsIn(results: TallyResult[]): { heads: Map<string, PayHead> | null; warning?: string } {
  const r = results.find((x) => x.id === "payheads");
  if (!r) return { heads: null };
  const warning = "TallyPrime's pay head list couldn't be read, so salaries were recognised by their ledger and group names only";
  if (!r.ok || !r.xml) return { heads: null, warning };
  try {
    const root = parseXml(r.xml);
    if (tallyError(root)) return { heads: null, warning };
    const heads = parsePayHeads(root);
    return { heads: heads.size ? heads : null };
  } catch {
    return { heads: null, warning };
  }
}

export async function ingestMasters(results: TallyResult[]): Promise<ReportOutcome> {
  const fail = async (message: string, layout?: string[]): Promise<ReportOutcome> => {
    await recordOutcome(MASTERS_KEY, { ok: false, error: message });
    return { key: MASTERS_KEY, ok: false, message, ...(layout ? { layout } : {}) };
  };
  try {
    const groupsReply = reply(results.find((r) => r.id === "groups"), "group list");
    if (!("root" in groupsReply)) return groupsReply.offline ? { key: MASTERS_KEY, ok: false, message: OFFLINE, offline: true } : fail(groupsReply.message);
    const groups = parseGroups(groupsReply.root);
    if (!groups.size) return fail("TallyPrime's group list had no groups the app could read. Its layout is in the server log; nothing was changed.", outline(groupsReply.root));

    const ledgersReply = reply(results.find((r) => r.id === "ledgers"), "ledger list");
    if (!("root" in ledgersReply)) return ledgersReply.offline ? { key: MASTERS_KEY, ok: false, message: OFFLINE, offline: true } : fail(ledgersReply.message);
    const rows = parseLedgers(ledgersReply.root);
    if (!rows.length) return fail("TallyPrime's ledger list had no ledgers the app could read. Its layout is in the server log; nothing was changed.", outline(ledgersReply.root));
    const headsResult = results.find((r) => r.id === "payheads");
    if (headsResult && !headsResult.ok && TALLY_OFFLINE.test(headsResult.error ?? "")) return { key: MASTERS_KEY, ok: false, message: OFFLINE, offline: true };
    const payHeads = payHeadsIn(results);
    const ledgers = classifyLedgers(rows, groups, payHeads.heads);

    const warnings: string[] = payHeads.warning ? [payHeads.warning] : [];
    if (!ledgers.some((l) => l.kind === "REVENUE")) warnings.push("No ledger is under Sales Accounts or Direct Incomes, so revenue shows as zero");
    if (!ledgers.some((l) => l.kind === "CASH")) warnings.push("No ledger is under Bank Accounts or Cash-in-Hand, so collections show as zero");

    const now = new Date();
    await db.$transaction(
      async (tx) => {
        await lockBooks(tx);
        await tx.tallyLedger.deleteMany({});
        await tx.tallyLedger.createMany({
          data: ledgers.map((l) => ({ name: l.name, parent: l.parent, kind: l.kind, payroll: l.payroll, balancePaise: BigInt(l.balance), syncedAt: now })),
          skipDuplicates: true,
        });
        await recordOutcome(MASTERS_KEY, { ok: true, records: ledgers.length, warnings }, tx);
      },
      { timeout: 60_000, maxWait: 30_000 },
    );
    return { key: MASTERS_KEY, ok: true, message: plural(ledgers.length, "ledger"), ledgers: ledgers.length };
  } catch (err) {
    return fail(`The app couldn't read TallyPrime's group and ledger lists: ${errorText(err)}`);
  }
}

// ── The Day Book, a month at a time ───────────────────────────────────────────

const fingerprint = (vouchers: BookVoucher[]) => createHash("sha256").update(JSON.stringify(vouchers)).digest("hex");

/**
 * Stores one month of the Day Book. `legacyHash` is the fingerprint the app kept before reports were tracked one by
 * one, so a month stored then isn't rewritten for nothing.
 */
export async function ingestMonth(r: TallyResult, legacyHash: string | undefined): Promise<ReportOutcome> {
  const key = r.id;
  const month = monthOfKey(key)!;
  const label = `Day Book for ${shortMonthLabel(month)}`;
  const fail = async (message: string, layout?: string[]): Promise<ReportOutcome> => {
    await recordOutcome(key, { ok: false, error: message });
    return { key, ok: false, message, ...(layout ? { layout } : {}) };
  };
  try {
    const got = reply(r, label);
    if (!("root" in got)) return got.offline ? { key, ok: false, message: OFFLINE, offline: true } : fail(got.message);
    const parsed = parseDayBook(got.root);
    if (parsed.vouchers.length && !parsed.vouchers.some((v) => v.lines.length)) {
      return fail(`TallyPrime sent the ${shortMonthLabel(month)} Day Book, but the app couldn't find the ledger amounts in its vouchers. Their layout is in the server log; nothing was changed.`, outline(got.root));
    }
    const vouchers = parsed.vouchers.filter((v) => v.date.slice(0, 7) === month);
    const outside = parsed.vouchers.length - vouchers.length;
    const warnings: string[] = [];
    if (outside) warnings.push(`${shortMonthLabel(month)}: ${plural(outside, "voucher")} dated outside the month ${outside === 1 ? "was" : "were"} left out`);
    if (parsed.unbalanced) warnings.push(`${shortMonthLabel(month)}: ${plural(parsed.unbalanced, "voucher")} didn't add up (debits ≠ credits) in what TallyPrime sent, so the figures may be slightly off`);
    const hash = fingerprint(vouchers);

    const changed = await db.$transaction(
      async (tx) => {
        await lockBooks(tx);
        const stored = (await tx.tallySyncReport.findUnique({ where: { key }, select: { hash: true } }))?.hash ?? legacyHash;
        const differs = stored !== hash;
        if (differs) {
          const now = new Date();
          await tx.tallyVoucher.deleteMany({ where: { month } });
          const rows = vouchers.map((v) => ({ id: randomUUID(), v }));
          await tx.tallyVoucher.createMany({
            data: rows.map(({ id, v }) => ({ id, date: isoToDate(v.date), month, type: v.type, number: v.number, party: v.party, narration: v.narration, syncedAt: now })),
          });
          await tx.tallyVoucherLine.createMany({
            data: rows.flatMap(({ id, v }) => v.lines.map((l) => ({ voucherId: id, date: isoToDate(v.date), ledger: l.ledger, amountPaise: BigInt(l.amount) }))),
          });
        }
        await recordOutcome(key, { ok: true, records: vouchers.length, hash, warnings }, tx);
        return differs;
      },
      { timeout: 120_000, maxWait: 30_000 },
    );
    if (changed) await askForLedgersIfNew(vouchers);
    return { key, ok: true, message: `${shortMonthLabel(month)}: ${plural(vouchers.length, "voucher")}${changed ? "" : " (no changes)"}`, vouchers: vouchers.length, changed };
  } catch (err) {
    return fail(`The app couldn't read TallyPrime's ${label}: ${errorText(err)}`);
  }
}

/**
 * A voucher naming a ledger the app hasn't seen (one opened in Tally today) makes the ledger list due at the next run,
 * rather than tomorrow, so it is classed soon. At most every two hours, in case a ledger is never in Tally's list.
 */
async function askForLedgersIfNew(vouchers: BookVoucher[]) {
  const names = [...new Set(vouchers.flatMap((v) => v.lines.map((l) => l.ledger)))];
  if (!names.length) return;
  const known = await db.tallyLedger.count({ where: { name: { in: names } } });
  if (known === names.length) return;
  const masters = await db.tallySyncReport.findUnique({ where: { key: MASTERS_KEY }, select: { lastSuccessAt: true, requestedAt: true } });
  const recent = (at: Date | null | undefined) => at && Date.now() - at.getTime() < 2 * HOUR;
  if (!masters?.lastSuccessAt || recent(masters.lastSuccessAt) || recent(masters.requestedAt)) return;
  await requestReports([MASTERS_KEY]);
}

// ── What the Finance page shows ───────────────────────────────────────────────

/**
 * Brings the Finance page's summary up to date after books were uploaded (`outcomes`). The page switches to Tally's
 * books once the ledgers and every month of this financial year are in; last year's months, for the comparisons,
 * follow (a note says so until they're all in).
 */
export async function updateBooksSummary(outcomes: ReportOutcome[], today = isoDateIST()): Promise<BooksSummary> {
  const state = await tallyBooksState();
  const rows = await reportStates();
  const at = new Date().toISOString();
  const masters = rows.get(MASTERS_KEY);
  const range = bookRange(today);
  const synced = monthsStored(range, rows, state.hashes);
  const ready = Boolean(masters?.lastSuccessAt) && currentYearMonths(today).every((m) => synced.includes(m));

  const failed = outcomes.filter((o) => !o.ok);
  const months = outcomes.filter((o) => o.ok && o.vouchers !== undefined);
  const parts: string[] = [];
  const ledgers = outcomes.find((o) => o.ok && o.ledgers !== undefined);
  if (ledgers) parts.push(ledgers.message);
  if (months.length) {
    const list = months.map((o) => monthOfKey(o.key)!).sort();
    const span = shortMonthLabel(list[0]!) + (list.length > 1 ? ` – ${shortMonthLabel(list[list.length - 1]!)}` : "");
    parts.push(`${plural(months.reduce((a, o) => a + (o.vouchers ?? 0), 0), "voucher")}, ${span}${months.some((o) => o.changed) ? "" : " (no changes)"}`);
  }
  const message = failed.length ? [...new Set(failed.map((o) => o.message))].join(" · ") : `Books: ${parts.join(" · ")}`;

  let success = state.success;
  if (ready || success) {
    const warnings = [...(masters?.warnings ?? []), ...(await unknownLedgers(range[0]!)), ...range.flatMap((m) => rows.get(dayBookKey(m))?.warnings ?? [])];
    const thisYear = currentYearMonths(today);
    const missingNow = thisYear.filter((m) => !synced.includes(m)).length;
    const missingBefore = range.filter((m) => !thisYear.includes(m) && !synced.includes(m)).length;
    if (missingNow) warnings.push(`${plural(missingNow, "month")} of this year's Day Book ${missingNow === 1 ? "is" : "are"} still being copied from TallyPrime, so this year's figures may be incomplete`);
    if (missingBefore) warnings.push(`${plural(missingBefore, "month")} of last year's Day Book ${missingBefore === 1 ? "is" : "are"} still being copied from TallyPrime, so comparisons with last year may be incomplete`);
    success = {
      at: outcomes.some((o) => o.ok) || !success ? at : success.at,
      months: synced,
      vouchers: await db.tallyVoucher.count({ where: { month: { in: synced } } }),
      ledgers: masters?.records ?? state.success?.ledgers ?? 0,
      warnings: [...new Set(warnings)].slice(0, 12),
    };
  }
  const next: TallyBooksState = { ...state, attempt: { at, ok: !failed.length, message }, success };
  await db.setting.upsert({ where: { key: TALLY_BOOKS_SETTING }, create: { key: TALLY_BOOKS_SETTING, value: next as unknown as Prisma.InputJsonValue }, update: { value: next as unknown as Prisma.InputJsonValue } });
  const layout = outcomes.find((o) => o.layout)?.layout;
  if (failed.length) logger.warn({ message, layout }, "tally books sync failed");
  logger.info({ reports: outcomes.length, failed: failed.length, months: synced.length, of: range.length, ready }, "tally books sync");
  return { ok: !failed.length, message, months: synced, vouchers: success?.vouchers, warnings: success?.warnings, ...(layout ? { layout } : {}) };
}

/** Ledgers that vouchers name but Tally's ledger list doesn't have (they count as nothing until it does). */
async function unknownLedgers(from: string): Promise<string[]> {
  const rows = await db.$queryRaw<{ ledger: string; total: number }[]>`
    SELECT ledger, (COUNT(*) OVER ())::int AS total FROM (
      SELECT DISTINCT v.ledger FROM tally_voucher_lines v LEFT JOIN tally_ledgers l ON l.name = v.ledger
      WHERE l.name IS NULL AND v.date >= ${isoToDate(`${from}-01`)}
    ) u ORDER BY ledger LIMIT 5`;
  const total = rows[0]?.total ?? 0;
  if (!total) return [];
  const one = total === 1;
  return [`${plural(total, "ledger")} in vouchers ${one ? "isn't" : "aren't"} in TallyPrime's ledger list, so ${one ? "it counts" : "they count"} as nothing: ${rows.map((r) => r.ledger).join(", ")}${total > rows.length ? "…" : ""}`];
}
