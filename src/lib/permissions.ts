/**
 * Permission registry. Rows in the `permissions` table override the defaults below per role.
 * OWNER always has every permission (not stored, not toggleable). Owner-only capabilities
 * (changing owners, editing role definitions) are hard-coded in the policy and are not listed here.
 */
export type PermissionRole = "ADMIN" | "EMPLOYEE";

export interface PermissionDef {
  key: string;
  label: string;
  description: string;
  group: "Sell" | "Operate" | "Money" | "People" | "Admin";
  defaults: Record<PermissionRole, boolean>;
  /** Only works together with this permission: it's switched on with it, and off when that goes. */
  requires?: string;
}

const admin = { ADMIN: true, EMPLOYEE: false };
const everyone = { ADMIN: true, EMPLOYEE: true };

export const PERMISSION_DEFS = [
  { key: "wip.view_all", label: "View all WIP", description: "Not just rows where they are a broker", group: "Sell", defaults: admin },
  { key: "wip.edit_all", label: "Edit any WIP row", description: "Details and remarks on every row", group: "Sell", defaults: admin, requires: "wip.view_all" },
  { key: "wip.delete", label: "Delete WIP rows", description: "Remove a tenant / lead", group: "Sell", defaults: admin, requires: "wip.view_all" },
  { key: "tasks.view_all", label: "View everyone's tasks", description: "Tasks and follow-ups of the whole team", group: "Sell", defaults: admin },
  { key: "tasks.edit_all", label: "Edit everyone's tasks", description: "Change or delete tasks and follow-ups that aren't theirs", group: "Sell", defaults: admin, requires: "tasks.view_all" },
  { key: "bd.view_all", label: "View all BD meetings", description: "Not just their own meetings", group: "Sell", defaults: admin },
  { key: "bd.edit_all", label: "Edit any BD meeting", description: "Change or delete meetings that aren't theirs", group: "Sell", defaults: admin, requires: "bd.view_all" },
  { key: "bd.view_contacts", label: "See client contact info", description: "Phone and email on BD meetings", group: "Sell", defaults: admin },
  { key: "vehicles.manage", label: "Manage cab bookings", description: "Confirm, complete or cancel any booking", group: "Operate", defaults: admin },
  { key: "finance.view", label: "View finance", description: "Revenue, receivables and expenses", group: "Money", defaults: admin },
  { key: "finance.record", label: "Record payments & expenses", description: "Post receipts and expenses to the ledger", group: "Money", defaults: admin },
  { key: "finance.export", label: "Export finance reports", description: "XLSX and PDF", group: "Money", defaults: admin },
  { key: "invoices.view", label: "View invoices", description: "Own invoices and proformas", group: "Money", defaults: everyone },
  { key: "invoices.view_all", label: "View all invoices", description: "Not just invoices where they are a broker or creator", group: "Money", defaults: admin, requires: "invoices.view" },
  { key: "invoices.create", label: "Raise invoices", description: "Invoices, proformas and conversions", group: "Money", defaults: everyone, requires: "invoices.view" },
  { key: "invoices.credit_note", label: "Issue credit notes", description: "Reverse an issued invoice", group: "Money", defaults: admin, requires: "invoices.view" },
  { key: "payroll.view_all", label: "View all payroll", description: "CTC and payslips of every employee", group: "Money", defaults: admin },
  { key: "payroll.run", label: "Run payroll", description: "Review, approve and disburse", group: "Money", defaults: admin, requires: "payroll.view_all" },
  { key: "teams.view", label: "View team", description: "Member cards and targets", group: "People", defaults: admin },
  { key: "teams.manage", label: "Manage team members", description: "Invite, edit and deactivate employees", group: "People", defaults: admin },
  { key: "targets.manage", label: "Set targets", description: "Company, partner and member targets", group: "People", defaults: admin },
  { key: "leave.manage", label: "Manage leave", description: "Approve or reject leave, add requests, set holidays and leave types", group: "People", defaults: admin },
  { key: "vault.pm", label: "Pat Michaels Documents", description: "Company documents folder", group: "Admin", defaults: admin },
  { key: "vault.client", label: "Client Documents", description: "Fee letters, LOIs and KYC", group: "Admin", defaults: admin },
  { key: "vault.employee_all", label: "All employee documents", description: "Otherwise only their own files", group: "Admin", defaults: admin },
  { key: "vault.delete_any", label: "Delete anyone's documents", description: "Otherwise only files they uploaded", group: "Admin", defaults: admin },
  { key: "settings.manage", label: "Manage settings", description: "General settings and integrations", group: "Admin", defaults: admin },
  { key: "audit.view", label: "View audit log", description: "Every change, export and sign-in", group: "Admin", defaults: admin },
] as const satisfies readonly PermissionDef[];

export type PermissionKey = (typeof PERMISSION_DEFS)[number]["key"];

export const PERMISSION_KEYS = PERMISSION_DEFS.map((p) => p.key) as PermissionKey[];

const DEF_OF = new Map<string, PermissionDef>(PERMISSION_DEFS.map((d) => [d.key, d]));

/** The permission a key needs to work, if any. */
export const requirementOf = (key: string): PermissionKey | null => (DEF_OF.get(key)?.requires as PermissionKey | undefined) ?? null;

/** Keys that need this one, directly or through another. */
export function dependentsOf(key: string): PermissionKey[] {
  const out: PermissionKey[] = [];
  for (const d of PERMISSION_DEFS) {
    if ("requires" in d && d.requires === key) out.push(d.key, ...dependentsOf(d.key));
  }
  return out;
}

/** Keys this one needs, directly or through another (nearest first). */
export function requirementsOf(key: string): PermissionKey[] {
  const out: PermissionKey[] = [];
  for (let r = requirementOf(key); r && !out.includes(r); r = requirementOf(r)) out.push(r);
  return out;
}

/** A set with every key whose requirement is missing taken out. */
export function withRequirements(keys: ReadonlySet<string>): Set<PermissionKey> {
  return new Set(PERMISSION_KEYS.filter((k) => keys.has(k) && requirementsOf(k).every((r) => keys.has(r))));
}

export const labelOf = (key: string) => DEF_OF.get(key)?.label ?? key;

export const ROLE_LABELS = { OWNER: "Owner", ADMIN: "Admin", EMPLOYEE: "Employee" } as const;
