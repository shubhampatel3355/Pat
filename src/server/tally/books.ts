import type { TallyLedgerKind } from "@/generated/prisma/enums";
import { amountPaise, childText, descendants, type PayHead, type XNode } from "./parse";

/**
 * Reading TallyPrime's books for the Finance page (pure: no database, so it can be tested with sample replies).
 *
 * Every ledger is classed by the group it sits under (Sales Accounts → revenue, Indirect Expenses → expense, Sundry
 * Debtors → receivable…), found by walking up its groups to one of Tally's predefined ones. Vouchers come from the Day
 * Book, each with its ledger amounts as Tally writes them: negative for a debit.
 */

const yes = (t: string) => /^yes$/i.test(t.trim());
const flag = (node: XNode, tag: string): boolean | null => {
  const t = childText(node, tag);
  return t ? yes(t) : null;
};
const nameOf = (node: XNode) => node.attrs.NAME || childText(node, "NAME") || descendants(node, (n) => n.tag === "NAME")[0]?.text || "";
/** Tally writes a top-level group's parent as "" or "Primary" (after a control character, which the parser drops). */
const parentOf = (node: XNode) => {
  const p = childText(node, "PARENT");
  return /^primary$/i.test(p) ? "" : p;
};

// ── Groups and ledgers ────────────────────────────────────────────────────────

export interface TallyGroup {
  name: string;
  /** Tally's own name for a predefined group, which stays the same if the group is renamed. */
  reserved: string;
  parent: string;
  /** In the profit and loss account. */
  revenue: boolean | null;
  /** Debit by nature (expenses, assets). */
  debit: boolean | null;
  grossProfit: boolean | null;
}

export function parseGroups(root: XNode): Map<string, TallyGroup> {
  const groups = new Map<string, TallyGroup>();
  for (const g of descendants(root, (n) => n.tag === "GROUP")) {
    const name = nameOf(g);
    if (!name) continue;
    groups.set(name, {
      name,
      reserved: g.attrs.RESERVEDNAME ?? "",
      parent: parentOf(g),
      revenue: flag(g, "ISREVENUE"),
      debit: flag(g, "ISDEEMEDPOSITIVE"),
      grossProfit: flag(g, "AFFECTSGROSSPROFIT"),
    });
  }
  return groups;
}

export interface TallyLedgerRow {
  name: string;
  parent: string;
  /** Paise as Tally has it: negative for a debit balance. */
  balance: number;
}

export function parseLedgers(root: XNode): TallyLedgerRow[] {
  const out: TallyLedgerRow[] = [];
  for (const l of descendants(root, (n) => n.tag === "LEDGER")) {
    const name = nameOf(l);
    if (!name) continue;
    out.push({ name, parent: parentOf(l), balance: amountPaise(childText(l, "CLOSINGBALANCE")) });
  }
  return out;
}

/** Tally's predefined groups (and their names in older releases) → what their ledgers count as. */
const RESERVED: Record<string, TallyLedgerKind> = {
  "sales accounts": "REVENUE",
  "direct incomes": "REVENUE",
  "income (direct)": "REVENUE",
  "indirect incomes": "OTHER_INCOME",
  "income (indirect)": "OTHER_INCOME",
  "direct expenses": "EXPENSE",
  "expenses (direct)": "EXPENSE",
  "indirect expenses": "EXPENSE",
  "expenses (indirect)": "EXPENSE",
  "purchase accounts": "EXPENSE",
  "sundry debtors": "DEBTOR",
  "bank accounts": "CASH",
  "cash-in-hand": "CASH",
  "bank od a/c": "CASH",
  "bank occ a/c": "CASH",
};

/** Salaries, wages and the like: the expense the Payroll card counts. */
const PAY = /salar|wage|payroll|stipend/i;

export interface ClassedLedger extends TallyLedgerRow {
  kind: TallyLedgerKind;
  payroll: boolean;
}

/**
 * What each ledger counts as. A group Tally doesn't predefine is followed up to one it does; a renamed predefined
 * group is still known by its reserved name, and failing all that its profit-and-loss flags decide.
 */
export function classifyLedgers(ledgers: TallyLedgerRow[], groups: Map<string, TallyGroup>, payHeads: Map<string, PayHead> | null): ClassedLedger[] {
  return ledgers.map((l) => {
    let kind: TallyLedgerKind | null = null;
    let pay = PAY.test(l.name);
    let top: TallyGroup | undefined;
    const seen = new Set<string>();
    let name = l.parent;
    while (name && !seen.has(name) && seen.size < 30) {
      seen.add(name);
      const group = groups.get(name);
      if (PAY.test(name)) pay = true;
      const key = (group?.reserved || name).toLowerCase();
      if (RESERVED[key]) {
        kind = RESERVED[key];
        break;
      }
      if (!group) break;
      top = group;
      name = group.parent;
    }
    if (!kind && top?.revenue) kind = top.debit ? "EXPENSE" : top.grossProfit ? "REVENUE" : "OTHER_INCOME";
    kind ??= "OTHER";
    const head = payHeads?.get(l.name);
    if (head?.kind === "earning" || head?.kind === "employer") pay = true;
    return { ...l, kind, payroll: kind === "EXPENSE" && pay };
  });
}

// ── Day Book ──────────────────────────────────────────────────────────────────

export interface BookLine {
  ledger: string;
  /** Paise as Tally has it: negative for a debit. */
  amount: number;
}

export interface BookVoucher {
  date: string;
  type: string;
  number: string | null;
  party: string | null;
  narration: string | null;
  lines: BookLine[];
}

const ENTRY_LISTS = ["ALLLEDGERENTRIES.LIST", "LEDGERENTRIES.LIST"];
const INVENTORY_LISTS = ["ALLINVENTORYENTRIES.LIST", "INVENTORYENTRIES.LIST"];

/** The voucher's own lists of one kind: the "ALL…" form when Tally sends it, otherwise the plain one (never both). */
function ownLists(v: XNode, tags: string[]): XNode[] {
  for (const tag of tags) {
    const lists = v.children.filter((c) => c.tag === tag);
    if (lists.length) return lists;
  }
  return [];
}

function lineOf(node: XNode): BookLine | null {
  const ledger = childText(node, "LEDGERNAME");
  const amount = childText(node, "AMOUNT");
  if (!ledger || !amount) return null;
  return { ledger, amount: amountPaise(amount) };
}

/**
 * Live vouchers in a Day Book reply (cancelled, optional and deleted ones are left out), with their ledger amounts:
 * the ledger entries, plus the sales or purchase ledgers of item invoices, which sit under their stock items.
 */
export function parseDayBook(root: XNode): { vouchers: BookVoucher[]; skipped: number; unbalanced: number } {
  const vouchers: BookVoucher[] = [];
  let skipped = 0;
  let unbalanced = 0;
  for (const v of descendants(root, (n) => n.tag === "VOUCHER")) {
    if (yes(childText(v, "ISCANCELLED")) || yes(childText(v, "ISOPTIONAL")) || yes(childText(v, "ISDELETED"))) {
      skipped++;
      continue;
    }
    const d = /^(\d{4})(\d{2})(\d{2})$/.exec(childText(v, "DATE"));
    if (!d) {
      skipped++;
      continue;
    }
    const lines: BookLine[] = [];
    for (const list of ownLists(v, ENTRY_LISTS)) {
      const line = lineOf(list);
      if (line) lines.push(line);
    }
    for (const item of ownLists(v, INVENTORY_LISTS)) {
      for (const alloc of item.children.filter((c) => c.tag === "ACCOUNTINGALLOCATIONS.LIST")) {
        const line = lineOf(alloc);
        if (line) lines.push(line);
      }
    }
    if (lines.length && lines.reduce((a, l) => a + l.amount, 0) !== 0) unbalanced++;
    const narration = childText(v, "NARRATION").replace(/\s+/g, " ").trim();
    vouchers.push({
      date: `${d[1]}-${d[2]}-${d[3]}`,
      type: childText(v, "VOUCHERTYPENAME") || v.attrs.VCHTYPE || "Voucher",
      number: childText(v, "VOUCHERNUMBER") || null,
      party: childText(v, "PARTYLEDGERNAME") || null,
      narration: narration ? narration.slice(0, 500) : null,
      lines,
    });
  }
  return { vouchers, skipped, unbalanced };
}

