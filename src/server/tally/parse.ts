import { XMLParser } from "fast-xml-parser";

/**
 * Reading TallyPrime's XML replies (pure: no database, so it can be tested with sample replies): the helpers the
 * books for the Finance page are read with (server/tally/books.ts), Tally's own errors, and its pay head list, which
 * tells which expense ledgers are salaries.
 */

export interface XNode {
  tag: string;
  attrs: Record<string, string>;
  text: string;
  children: XNode[];
}

const parser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: "",
  parseTagValue: false,
  parseAttributeValue: false,
  processEntities: false,
  trimValues: false,
});

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k === "amp") return "&";
    if (k === "lt") return "<";
    if (k === "gt") return ">";
    if (k === "quot") return '"';
    if (k === "apos") return "'";
    const code = k.startsWith("#x") ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
    // Tally writes control characters such as &#4; into some fields; they aren't text.
    return code >= 32 || code === 9 || code === 10 || code === 13 ? String.fromCodePoint(code) : "";
  });
}

type Raw = Record<string, unknown>;

function toNodes(items: Raw[]): XNode[] {
  const out: XNode[] = [];
  for (const item of items) {
    for (const key of Object.keys(item)) {
      if (key === ":@" || key === "#text") continue;
      const attrs = Object.fromEntries(Object.entries((item[":@"] as Record<string, string> | undefined) ?? {}).map(([k, v]) => [k.toUpperCase(), decodeEntities(String(v))]));
      const node: XNode = { tag: key.toUpperCase(), attrs, text: "", children: [] };
      for (const kid of (item[key] as Raw[]) ?? []) {
        if ("#text" in kid) node.text += String(kid["#text"]);
        else node.children.push(...toNodes([kid]));
      }
      node.text = decodeEntities(node.text).trim();
      out.push(node);
    }
  }
  return out;
}

/** Parses a reply into a tree under a nameless root. Throws on XML that can't be read at all. */
export function parseXml(xml: string): XNode {
  // Byte-order mark and raw control characters (Tally emits some) aren't allowed in XML.
  const clean = xml.replace(/^﻿/, "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
  return { tag: "", attrs: {}, text: "", children: toNodes(parser.parse(clean) as Raw[]) };
}

export function child(node: XNode, tag: string): XNode | undefined {
  return node.children.find((c) => c.tag === tag);
}

export function childText(node: XNode, tag: string): string {
  return child(node, tag)?.text ?? "";
}

export function descendants(node: XNode, match: (n: XNode) => boolean, out: XNode[] = []): XNode[] {
  for (const c of node.children) {
    if (match(c)) out.push(c);
    descendants(c, match, out);
  }
  return out;
}

/** Tally's own complaint in a reply ("Could not find Voucher Type 'Payroll'", "Unknown Request…"), if any. */
export function tallyError(root: XNode): string | null {
  const line = descendants(root, (n) => n.tag === "LINEERROR")[0];
  if (line?.text) return line.text;
  const response = root.children.find((n) => n.tag === "RESPONSE");
  if (response && !response.children.length && response.text) return response.text;
  return null;
}

/**
 * An unexpected error in words that are safe to store, show and log on the Tally PC. The database's own messages can
 * quote the rows they were given (names, amounts), so of those only the code is kept.
 */
export function errorText(err: unknown): string {
  const e = (err ?? {}) as { name?: string; code?: string; message?: string };
  if (/Prisma|DriverAdapter/.test(e.name ?? "")) return `database error${e.code ? ` ${e.code}` : ""}`;
  return e.message || "unknown error";
}

/**
 * The reply's layout without any of its values (tag paths and how often each occurs), for working out a layout the
 * parser doesn't recognise without anyone having to share the payroll itself.
 */
export function outline(root: XNode, maxLines = 80): string[] {
  const counts = new Map<string, number>();
  const walk = (node: XNode, path: string, depth: number) => {
    for (const c of node.children) {
      const p = path ? `${path}/${c.tag}` : c.tag;
      counts.set(p, (counts.get(p) ?? 0) + 1);
      if (depth < 9) walk(c, p, depth + 1);
    }
  };
  walk(root, "", 0);
  return [...counts].slice(0, maxLines).map(([p, n]) => (n > 1 ? `${p} ×${n}` : p));
}

/** "-15,000.00" → -1500000 paise. Tally sometimes appends a rate ("-100.00 @ ₹ 83.20/$"); only the first number counts. */
export function amountPaise(text: string): number {
  const m = /-?\d[\d,]*(?:\.\d+)?/.exec(text.replace(/\s+/g, ""));
  if (!m) return 0;
  return Math.round(Number(m[0].replace(/,/g, "")) * 100);
}

/** How the sync program reports that TallyPrime wasn't there to ask. */
export const TALLY_OFFLINE = /unable to connect|actively refused|no connection could be made|connection refused|timed out|ECONNREFUSED/i;

// ── Pay heads (which expense ledgers are salaries, for the Finance page) ──────

export type PayHeadKind = "earning" | "deduction" | "employer";

export interface PayHead {
  name: string;
  kind: PayHeadKind | null;
  /** The name Tally prints on payslips, when it differs from the pay head's own name. */
  label: string;
}

/** Tally's pay head types → whose money it is. Employer contributions and gratuity aren't on an employee's payslip. */
export function kindOfPayHeadType(type: string): PayHeadKind | null {
  const t = type.trim().toLowerCase().replace(/’/g, "'");
  if (!t) return null;
  if (t.startsWith("earnings") || t.startsWith("bonus") || t.startsWith("reimbursement")) return "earning";
  if (t.startsWith("deductions") || t.startsWith("employees' statutory") || t.startsWith("employee's statutory") || t.startsWith("loans")) return "deduction";
  if (t.startsWith("employer") || t.startsWith("gratuity")) return "employer";
  return null;
}

/** Pay heads from a ledger collection reply (ledgers that have a pay head type). */
export function parsePayHeads(root: XNode): Map<string, PayHead> {
  const heads = new Map<string, PayHead>();
  for (const ledger of descendants(root, (n) => n.tag === "LEDGER")) {
    const name = ledger.attrs.NAME || childText(ledger, "NAME") || descendants(ledger, (n) => n.tag === "NAME")[0]?.text || "";
    const type = childText(ledger, "PAYHEADTYPE");
    if (!name || !type) continue;
    heads.set(name, { name, kind: kindOfPayHeadType(type), label: childText(ledger, "PAYSLIPNAME") || name });
  }
  return heads;
}
