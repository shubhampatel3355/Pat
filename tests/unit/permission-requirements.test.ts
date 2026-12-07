import { describe, expect, it } from "vitest";
import { dependentsOf, PERMISSION_DEFS, PERMISSION_KEYS, requirementsOf, withRequirements } from "@/lib/permissions";

describe("permission requirements", () => {
  it("only name permissions that exist, and never loop", () => {
    for (const def of PERMISSION_DEFS) {
      for (const r of requirementsOf(def.key)) expect(PERMISSION_KEYS).toContain(r);
      expect(requirementsOf(def.key)).not.toContain(def.key);
    }
  });
  it("Run payroll does nothing without View all payroll", () => {
    expect([...withRequirements(new Set(["payroll.run"]))]).toEqual([]);
    expect([...withRequirements(new Set(["payroll.run", "payroll.view_all"]))].sort()).toEqual(["payroll.run", "payroll.view_all"]);
  });
  it("edit-everything switches need their view-everything switch", () => {
    expect(requirementsOf("bd.edit_all")).toEqual(["bd.view_all"]);
    expect(requirementsOf("tasks.edit_all")).toEqual(["tasks.view_all"]);
    expect(dependentsOf("wip.view_all").sort()).toEqual(["wip.delete", "wip.edit_all"]);
    expect(dependentsOf("invoices.view").sort()).toEqual(["invoices.create", "invoices.credit_note", "invoices.view_all"]);
  });
  it("leaves independent permissions alone", () => {
    expect([...withRequirements(new Set(["finance.view", "vault.client"]))].sort()).toEqual(["finance.view", "vault.client"]);
    expect(dependentsOf("finance.view")).toEqual([]);
  });
});
