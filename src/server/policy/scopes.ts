import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import type { PermissionKey } from "@/lib/permissions";
import { has, isOwner, type SessionUser } from "./index";

/**
 * Prisma `where` filters that mirror `can(user, "view", …)` for lists. Keep these and the
 * single-record rules in ./index.ts in sync (covered by tests/unit/policy.test.ts).
 */

export function wipScope(u: SessionUser): Prisma.LeadWhereInput {
  const base: Prisma.LeadWhereInput = { deletedAt: null };
  if (has(u, "wip.view_all")) return base;
  return { ...base, brokers: { some: { userId: u.id } } };
}

export function bdScope(u: SessionUser): Prisma.BdMeetingWhereInput {
  const base: Prisma.BdMeetingWhereInput = { deletedAt: null };
  if (has(u, "bd.view_all")) return base;
  return { ...base, OR: [{ primaryBrokerId: u.id }, { secondaryBrokerId: u.id }, { createdById: u.id }] };
}

export function taskScope(u: SessionUser): Prisma.TaskWhereInput {
  const base: Prisma.TaskWhereInput = { deletedAt: null };
  if (has(u, "tasks.view_all")) return base;
  return { ...base, OR: [{ assigneeId: u.id }, { createdById: u.id }] };
}

export function followUpScope(u: SessionUser): Prisma.FollowUpWhereInput {
  const base: Prisma.FollowUpWhereInput = { deletedAt: null };
  if (has(u, "tasks.view_all")) return base;
  return { ...base, OR: [{ ownerId: u.id }, { createdById: u.id }] };
}

export function ownInvoiceScope(u: SessionUser): Prisma.InvoiceWhereInput {
  return { OR: [{ createdById: u.id }, { brokers: { some: { userId: u.id } } }] };
}

export function invoiceScope(u: SessionUser): Prisma.InvoiceWhereInput {
  if (has(u, "invoices.view_all")) return {};
  return ownInvoiceScope(u);
}

/** Restricted activity is shown to people who may see that whole module, not just their own records. */
const FEED_MODULES: Record<string, PermissionKey> = { WIP: "wip.view_all", "Business Development": "bd.view_all", Tasks: "tasks.view_all" };

/** Audit rows the user may see in the activity ticker. */
export function feedScope(u: SessionUser): Prisma.AuditLogWhereInput {
  if (isOwner(u)) return { feed: true };
  const modules = Object.keys(FEED_MODULES).filter((m) => has(u, FEED_MODULES[m]!));
  return {
    feed: true,
    OR: [
      { visibility: "PUBLIC" },
      { actorId: u.id },
      { subjectUserIds: { has: u.id } },
      ...(modules.length ? [{ visibility: "RESTRICTED" as const, module: { in: modules } }] : []),
    ],
  };
}
