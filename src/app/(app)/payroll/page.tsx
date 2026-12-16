import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { PayrollScreen } from "@/components/payroll/payroll-screen";
import { requireUser } from "@/server/auth/session";
import { payrollFromTally } from "@/server/env";
import { can, has } from "@/server/policy";
import { latestRun, nextRunPeriod, payrollEmployees, tallyPanel } from "@/server/services/payroll";

export const metadata: Metadata = { title: "Payroll" };

export default async function PayrollPage() {
  const user = await requireUser();
  if (!can(user, "view", { type: "payroll" })) notFound();
  const manager = has(user, "payroll.view_all");
  // People who only see their own pay use Payslips & Incentive.
  if (!manager && user.role !== "OWNER") redirect("/payslips");
  const fromTally = manager && payrollFromTally();
  const [run, next, employees, tally] = await Promise.all([
    manager ? latestRun() : Promise.resolve(null),
    manager ? nextRunPeriod() : Promise.resolve(null),
    payrollEmployees(user),
    fromTally ? tallyPanel() : Promise.resolve(null),
  ]);
  return <PayrollScreen run={run} next={next} employees={employees} manager={manager} canRun={has(user, "payroll.run")} tally={tally} />;
}
