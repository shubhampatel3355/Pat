import { describe, expect, it } from "vitest";
import { PERMISSION_DEFS, type PermissionKey, type PermissionRole } from "@/lib/permissions";
import { can, type SessionUser } from "@/server/policy";
import { feedScope, invoiceScope } from "@/server/policy/scopes";

function user(role: SessionUser["role"], id = `${role.toLowerCase()}-1`): SessionUser {
  const perms = new Set<PermissionKey>(
    role === "OWNER"
      ? PERMISSION_DEFS.map((p) => p.key)
      : PERMISSION_DEFS.filter((p) => p.defaults[role as PermissionRole]).map((p) => p.key),
  );
  return { id, email: `${id}@x.in`, name: id, firstName: id, initials: "XX", role, title: null, partnerId: null, mustChangePassword: false, perms };
}

const owner = user("OWNER");
const admin = user("ADMIN");
const employee = user("EMPLOYEE", "emp-1");

describe("owners", () => {
  it("can do everything", () => {
    expect(can(owner, "delete", { type: "wip", brokerUserIds: [] })).toBe(true);
    expect(can(owner, "update", { type: "team", targetRole: "OWNER" })).toBe(true);
    expect(can(owner, "manage", { type: "roles" })).toBe(true);
  });
});

describe("admins", () => {
  it("cannot change owners or role definitions", () => {
    expect(can(admin, "update", { type: "team", targetRole: "OWNER" })).toBe(false);
    expect(can(admin, "manage", { type: "roles" })).toBe(false);
    expect(can(admin, "update", { type: "team", targetRole: "EMPLOYEE" })).toBe(true);
  });
  it("see client contact info and finance", () => {
    expect(can(admin, "view_contacts", { type: "bd" })).toBe(true);
    expect(can(admin, "view", { type: "finance" })).toBe(true);
  });
});

describe("employees", () => {
  it("see only WIP rows where they are a broker", () => {
    expect(can(employee, "view", { type: "wip", brokerUserIds: ["emp-1", "x"] })).toBe(true);
    expect(can(employee, "view", { type: "wip", brokerUserIds: ["someone-else"] })).toBe(false);
    expect(can(employee, "update", { type: "wip", brokerUserIds: ["someone-else"] })).toBe(false);
    expect(can(employee, "delete", { type: "wip", brokerUserIds: ["emp-1"] })).toBe(false);
  });
  it("export and import WIP (the export holds only the rows they can see; the import only rows they're a broker on)", () => {
    expect(can(employee, "export", { type: "wip" })).toBe(true);
    expect(can(employee, "create", { type: "wip" })).toBe(true);
  });
  it("never see client contact info", () => expect(can(employee, "view_contacts", { type: "bd", primaryBrokerId: "emp-1" })).toBe(false));
  it("have full Vehicle Management except confirming others' bookings", () => {
    expect(can(employee, "create", { type: "cab" })).toBe(true);
    expect(can(employee, "view", { type: "cab" })).toBe(true);
    expect(can(employee, "delete", { type: "cab", bookedForId: "emp-1" })).toBe(true);
    expect(can(employee, "delete", { type: "cab", bookedForId: "other" })).toBe(false);
    expect(can(employee, "update", { type: "cab" })).toBe(false);
  });
  it("see only their own payroll", () => {
    expect(can(employee, "view", { type: "payroll", userId: "emp-1" })).toBe(true);
    expect(can(employee, "view", { type: "payroll", userId: "other" })).toBe(false);
    expect(can(employee, "manage", { type: "payroll" })).toBe(false);
  });
  it("only reach their own Employee Documents", () => {
    expect(can(employee, "view", { type: "vault", folder: "EMPLOYEE_DOCUMENTS", ownerUserId: "emp-1" })).toBe(true);
    expect(can(employee, "view", { type: "vault", folder: "EMPLOYEE_DOCUMENTS", ownerUserId: "other" })).toBe(false);
    expect(can(employee, "view", { type: "vault", folder: "PM_DOCUMENTS" })).toBe(false);
    expect(can(employee, "view", { type: "vault", folder: "CLIENT_DOCUMENTS" })).toBe(false);
  });
  it("have no finance, teams or settings", () => {
    expect(can(employee, "view", { type: "finance" })).toBe(false);
    expect(can(employee, "view", { type: "team" })).toBe(false);
    expect(can(employee, "view", { type: "settings" })).toBe(false);
    expect(can(employee, "view", { type: "audit" })).toBe(false);
  });
  it("can view and raise only their own invoices by default", () => {
    expect(can(employee, "view", { type: "invoice" })).toBe(true);
    expect(can(employee, "create", { type: "invoice" })).toBe(true);
    expect(can(employee, "view", { type: "invoice", createdById: "emp-1", brokerUserIds: [] })).toBe(true);
    expect(can(employee, "view", { type: "invoice", createdById: "other", brokerUserIds: ["emp-1"] })).toBe(true);
    expect(can(employee, "view", { type: "invoice", createdById: "other", brokerUserIds: ["someone-else"] })).toBe(false);
    expect(can(employee, "create", { type: "invoice", createdById: "emp-1", brokerUserIds: [] })).toBe(true);
    expect(can(employee, "create", { type: "invoice", createdById: "other", brokerUserIds: ["someone-else"] })).toBe(false);
    expect(can(employee, "record", { type: "invoice" })).toBe(false);
    expect(can(employee, "credit_note", { type: "invoice" })).toBe(false);
    expect(invoiceScope(employee)).toEqual({ OR: [{ createdById: "emp-1" }, { brokers: { some: { userId: "emp-1" } } }] });

    const allViewer = { ...employee, perms: new Set<PermissionKey>(["invoices.view", "invoices.view_all"]) };
    expect(can(allViewer, "view", { type: "invoice", createdById: "other", brokerUserIds: ["someone-else"] })).toBe(true);
    expect(can(allViewer, "create", { type: "invoice", createdById: "other", brokerUserIds: ["someone-else"] })).toBe(false);
    expect(invoiceScope(allViewer)).toEqual({});
  });
  it("gain abilities when a permission is toggled on", () => {
    const promoted = { ...employee, perms: new Set<PermissionKey>(["finance.view", "bd.view_contacts"]) };
    expect(can(promoted, "view", { type: "finance" })).toBe(true);
    expect(can(promoted, "view_contacts", { type: "bd" })).toBe(true);
  });
});

describe("view and edit are separate switches", () => {
  const viewer = { ...employee, perms: new Set<PermissionKey>(["bd.view_all", "tasks.view_all"]) };
  const editor = { ...employee, perms: new Set<PermissionKey>(["bd.view_all", "bd.edit_all", "tasks.view_all", "tasks.edit_all"]) };
  const othersMeeting = { type: "bd" as const, primaryBrokerId: "other", secondaryBrokerId: null, createdById: "other" };
  const othersTask = { type: "task" as const, assigneeId: "other", createdById: "other" };
  const othersFollowUp = { type: "followup" as const, ownerId: "other", createdById: "other" };

  it("viewing everyone's BD meetings doesn't allow changing or deleting them", () => {
    expect(can(viewer, "view", othersMeeting)).toBe(true);
    expect(can(viewer, "update", othersMeeting)).toBe(false);
    expect(can(viewer, "delete", othersMeeting)).toBe(false);
    expect(can(editor, "update", othersMeeting)).toBe(true);
    expect(can(editor, "delete", othersMeeting)).toBe(true);
  });
  it("viewing everyone's tasks and follow-ups doesn't allow changing or deleting them", () => {
    expect(can(viewer, "view", othersTask)).toBe(true);
    expect(can(viewer, "update", othersTask)).toBe(false);
    expect(can(viewer, "delete", othersTask)).toBe(false);
    expect(can(viewer, "view", othersFollowUp)).toBe(true);
    expect(can(viewer, "update", othersFollowUp)).toBe(false);
    expect(can(viewer, "delete", othersFollowUp)).toBe(false);
    expect(can(editor, "update", othersTask)).toBe(true);
    expect(can(editor, "delete", othersTask)).toBe(true);
    expect(can(editor, "delete", othersFollowUp)).toBe(true);
  });
  it("their own records stay editable either way", () => {
    expect(can(employee, "update", { type: "task", assigneeId: "emp-1", createdById: "other" })).toBe(true);
    expect(can(employee, "update", { type: "bd", primaryBrokerId: "emp-1", secondaryBrokerId: null, createdById: "other" })).toBe(true);
  });
});

describe("managing the team", () => {
  const manager = { ...employee, perms: new Set<PermissionKey>(["teams.view", "teams.manage"]) };
  it("covers employees only: owners and admins are for partners", () => {
    for (const u of [admin, manager]) {
      expect(can(u, "create", { type: "team", targetRole: "EMPLOYEE" })).toBe(true);
      expect(can(u, "update", { type: "team", targetRole: "EMPLOYEE", targetId: "someone" })).toBe(true);
      expect(can(u, "create", { type: "team", targetRole: "ADMIN" })).toBe(false);
      expect(can(u, "update", { type: "team", targetRole: "ADMIN", targetId: "another-admin" })).toBe(false);
      expect(can(u, "delete", { type: "team", targetRole: "ADMIN", targetId: "another-admin" })).toBe(false);
      expect(can(u, "create", { type: "team", targetRole: "OWNER" })).toBe(false);
    }
  });
  it("lets an admin edit their own details", () => {
    expect(can(admin, "update", { type: "team", targetRole: "ADMIN", targetId: admin.id })).toBe(true);
  });
});

describe("documents", () => {
  const clientDocs = { ...employee, perms: new Set<PermissionKey>(["vault.client"]) };
  it("a folder switch opens the folder; deleting others' files is its own switch", () => {
    expect(can(clientDocs, "view", { type: "vault", folder: "CLIENT_DOCUMENTS" })).toBe(true);
    expect(can(clientDocs, "create", { type: "vault", folder: "CLIENT_DOCUMENTS" })).toBe(true);
    expect(can(clientDocs, "delete", { type: "vault", folder: "CLIENT_DOCUMENTS", uploadedById: "emp-1" })).toBe(true);
    expect(can(clientDocs, "delete", { type: "vault", folder: "CLIENT_DOCUMENTS", uploadedById: "other" })).toBe(false);
    expect(can(admin, "delete", { type: "vault", folder: "CLIENT_DOCUMENTS", uploadedById: "other" })).toBe(true);
  });
});

describe("the activity feed", () => {
  const restricted = (where: ReturnType<typeof feedScope>) => (where.OR ?? []).find((c) => "module" in c) as { module: { in: string[] } } | undefined;
  it("shows owners everything", () => expect(feedScope(owner)).toEqual({ feed: true }));
  it("shows restricted activity only for modules the user may see in full", () => {
    expect(restricted(feedScope(employee))).toBeUndefined();
    expect(restricted(feedScope(admin))?.module.in.sort()).toEqual(["Business Development", "Tasks", "WIP"]);
    const limitedAdmin = { ...admin, perms: new Set<PermissionKey>(["bd.view_all"]) };
    expect(restricted(feedScope(limitedAdmin))?.module.in).toEqual(["Business Development"]);
  });
});

describe("money actions on an invoice", () => {
  const theirs = { type: "invoice" as const, createdById: "emp-1", brokerUserIds: [] };
  const others = { type: "invoice" as const, createdById: "other", brokerUserIds: ["someone-else"] };
  it("payments and credit notes reach only the invoices the user can see", () => {
    const cashier = { ...employee, perms: new Set<PermissionKey>(["invoices.view", "finance.record", "invoices.credit_note"]) };
    expect(can(cashier, "record", theirs)).toBe(true);
    expect(can(cashier, "credit_note", theirs)).toBe(true);
    expect(can(cashier, "record", others)).toBe(false);
    expect(can(cashier, "credit_note", others)).toBe(false);
    const allCashier = { ...cashier, perms: new Set<PermissionKey>([...cashier.perms, "invoices.view_all"]) };
    expect(can(allCashier, "record", others)).toBe(true);
    expect(can(allCashier, "credit_note", others)).toBe(true);
  });
  it("admins keep every invoice", () => {
    expect(can(admin, "record", others)).toBe(true);
    expect(can(admin, "credit_note", others)).toBe(true);
    expect(can(admin, "view", others)).toBe(true);
  });
});
