import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { MyLeavesScreen } from "@/components/leave/my-leaves";
import { requireUser } from "@/server/auth/session";
import { has } from "@/server/policy";
import { myLeaveData } from "@/server/services/leave";

export const metadata: Metadata = { title: "Leaves" };

/** Employee View: your own balances, applying for leave and its history. Approvers run leave from Leave Management. */
export default async function LeavesPage() {
  const user = await requireUser();
  if (has(user, "leave.manage")) redirect("/leave");
  const data = await myLeaveData(user.id);
  if (!data) notFound();
  return <MyLeavesScreen data={data} />;
}
