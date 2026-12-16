import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { financialYear, fyMonths, fyOfIso, isoDateIST, isoToDate } from "@/lib/dates";
import { shortMonthLabel } from "@/lib/payroll";
import { db, type Tx } from "../db";
import { logger } from "../logger";
import { TALLY_BOOKS_SETTING, tallyBooksState, type TallyBooksState } from "../services/finance-tally";
import { classifyLedgers, parseDayBook, parseGroups, parseLedgers, type BookVoucher, type ClassedLedger } from "./books";
import { outline, parseXml, TALLY_OFFLINE, tallyError, type PayHead, type XNode } from "./parse";
import { monthOfDayBook, type TallyResult } from "./requests";

/**
 * TallyPrime's books for the Finance page: its ledgers (what each counts as, and its balance today) and its Day Book,
 * month by month. Every ledger is replaced on each sync; a month's vouchers only when they've changed. Nothing is kept
 * from a sync that couldn't be read in full.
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

const plural = (n: number, word: string) => `${n.toLocaleString("en-IN")} ${word}${n === 1 ? "" : "s"}`;
const OFFLINE = "TallyPrime wasn't answering on the Tally PC (is it open, with the company loaded and set to act as a server?)";

type Read = { ok: false; message: string; layout?: string[] } | { ok: true; ledgers: ClassedLedger[]; months: Map<string, BookVoucher[]>; warnings: string[] };

function reply(r: TallyResult | undefined, what: string): { root: XNode } | { ok: false; message: string } {
  if (!r) return { ok: false, message: `TallyPrime's ${what} wasn't in the sync` };
  if (!r.ok || !r.xml) {
    const reason = r.error ?? "no reply";
    return { ok: false, message: TALLY_OFFLINE.test(reason) ? OFFLINE : `TallyPrime didn't send its ${what}: ${reason}` };
  }
  const root = parseXml(r.xml);
  const err = tallyError(root);
  return err ? { ok: false, message: `TallyPrime refused to send its ${what}: ${err}` } : { root };
}

function read(results: TallyResult[], payHeads: Map<string, PayHead> | null): Read {
  const groupsReply = reply(results.find((r) => r.id === "groups"), "group list");
  if (!("root" in groupsReply)) return groupsReply;
  const groups = parseGroups(groupsReply.root);
  if (!groups.size) return { ok: false, message: "TallyPrime's group list had no groups the app could read. Its layout is in the server log; nothing was changed.", layout: outline(groupsReply.root) };

  const ledgersReply = reply(results.find((r) => r.id === "ledgers"), "ledger list");
  if (!("root" in ledgersReply)) return ledgersReply;
  const rows = parseLedgers(ledgersReply.root);
  if (!rows.length) return { ok: false, message: "TallyPrime's ledger list had no ledgers the app could read. Its layout is in the server log; nothing was changed.", layout: outline(ledgersReply.root) };
  const ledgers = classifyLedgers(rows, groups, payHeads);

  const months = new Map<string, BookVoucher[]>();
  let outside = 0;
  let unbalanced = 0;
  const days = results.filter((r) => monthOfDayBook(r.id)).sort((a, b) => a.id.localeCompare(b.id));
  if (!days.length) return { ok: false, message: "TallyPrime's Day Book wasn't in the sync" };
  for (const r of days) {
    const month = monthOfDayBook(r.id)!;
    const got = reply(r, `Day Book for ${shortMonthLabel(month)}`);
    if (!("root" in got)) return got;
    const parsed = parseDayBook(got.root);
    if (parsed.vouchers.length && !parsed.vouchers.some((v) => v.lines.length)) {
      return { ok: false, message: `TallyPrime sent the ${shortMonthLabel(month)} Day Book, but the app couldn't find the ledger amounts in its vouchers. Their layout is in the server log; nothing was changed.`, layout: outline(got.root) };
    }
    const inMonth = parsed.vouchers.filter((v) => v.date.slice(0, 7) === month);
    outside += parsed.vouchers.length - inMonth.length;
    unbalanced += parsed.unbalanced;
    months.set(month, inMonth);
  }

  const warnings: string[] = [];
  const known = new Set(ledgers.map((l) => l.name));
  const unknown = new Set([...months.values()].flatMap((vs) => vs.flatMap((v) => v.lines.map((l) => l.ledger))).filter((n) => !known.has(n)));
  if (unknown.size) warnings.push(`${plural(unknown.size, "ledger")} in vouchers ${unknown.size === 1 ? "isn't" : "aren't"} in TallyPrime's ledger list, so ${unknown.size === 1 ? "it counts" : "they count"} as nothing: ${[...unknown].slice(0, 5).join(", ")}${unknown.size > 5 ? "…" : ""}`);
  if (outside) warnings.push(`${plural(outside, "voucher")} dated outside the months asked for ${outside === 1 ? "was" : "were"} left out`);
  if (unbalanced) warnings.push(`${plural(unbalanced, "voucher")} didn't add up (debits ≠ credits) in what TallyPrime sent, so the figures may be slightly off`);
  if (!ledgers.some((l) => l.kind === "REVENUE")) warnings.push("No ledger is under Sales Accounts or Direct Incomes, so revenue shows as zero");
  if (!ledgers.some((l) => l.kind === "CASH")) warnings.push("No ledger is under Bank Accounts or Cash-in-Hand, so collections show as zero");
  return { ok: true, ledgers, months, warnings };
}

const fingerprint = (vouchers: BookVoucher[]) => createHash("sha256").update(JSON.stringify(vouchers)).digest("hex");

async function store(tx: Tx, ledgers: ClassedLedger[], changed: [string, BookVoucher[]][]) {
  const now = new Date();
  await tx.tallyLedger.deleteMany({});
  await tx.tallyLedger.createMany({
    data: ledgers.map((l) => ({ name: l.name, parent: l.parent, kind: l.kind, payroll: l.payroll, balancePaise: BigInt(l.balance), syncedAt: now })),
    skipDuplicates: true,
  });
  for (const [month, vouchers] of changed) {
    await tx.tallyVoucher.deleteMany({ where: { month } });
    const rows = vouchers.map((v) => ({ id: randomUUID(), v }));
    await tx.tallyVoucher.createMany({
      data: rows.map(({ id, v }) => ({ id, date: isoToDate(v.date), month, type: v.type, number: v.number, party: v.party, narration: v.narration, syncedAt: now })),
    });
    await tx.tallyVoucherLine.createMany({
      data: rows.flatMap(({ id, v }) => v.lines.map((l) => ({ voucherId: id, date: isoToDate(v.date), ledger: l.ledger, amountPaise: BigInt(l.amount) }))),
    });
  }
}

async function saveState(state: TallyBooksState) {
  const value = state as unknown as Prisma.InputJsonValue;
  await db.setting.upsert({ where: { key: TALLY_BOOKS_SETTING }, create: { key: TALLY_BOOKS_SETTING, value }, update: { value } });
}

/** Reads and keeps TallyPrime's books from a sync's replies (the "groups", "ledgers" and "daybook|…" requests). */
export async function ingestBooks(results: TallyResult[], payHeads: Map<string, PayHead> | null, today = isoDateIST()): Promise<BooksSummary> {
  const state = await tallyBooksState();
  const at = new Date().toISOString();
  let got: Read;
  try {
    got = read(results, payHeads);
  } catch (err) {
    got = { ok: false, message: `The app couldn't read TallyPrime's books: ${(err as Error).message}` };
  }
  if (!got.ok) {
    await saveState({ ...state, attempt: { at, ok: false, message: got.message } });
    logger.warn({ message: got.message, layout: got.layout }, "tally books sync failed");
    return { ok: false, message: got.message, ...(got.layout ? { layout: got.layout } : {}) };
  }

  const hashes = Object.fromEntries([...got.months].map(([m, vs]) => [m, fingerprint(vs)]));
  const changed = [...got.months].filter(([m]) => state.hashes[m] !== hashes[m]);
  await db.$transaction((tx) => store(tx, got.ledgers, changed), { timeout: 120_000, maxWait: 15_000 });

  const months = [...got.months.keys()].sort();
  const vouchers = [...got.months.values()].reduce((a, vs) => a + vs.length, 0);
  const prevFy = financialYear(fyOfIso(today).startYear - 1);
  const message =
    `Books: ${plural(vouchers, "voucher")}, ${shortMonthLabel(months[0]!)}${months.length > 1 ? ` – ${shortMonthLabel(months[months.length - 1]!)}` : ""}` +
    (changed.length ? "" : " (no changes)");
  await saveState({
    attempt: { at, ok: true, message },
    success: { at, months, vouchers, ledgers: got.ledgers.length, warnings: got.warnings },
    previousYear: fyMonths(prevFy).every((m) => got.months.has(m)) ? { fy: prevFy.key, at } : state.previousYear,
    hashes: { ...state.hashes, ...hashes },
  });
  logger.info({ months: months.length, changed: changed.length, vouchers, ledgers: got.ledgers.length }, "tally books sync");
  return { ok: true, message, months, vouchers, warnings: got.warnings };
}
