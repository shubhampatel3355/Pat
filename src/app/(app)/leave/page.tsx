import type { Metadata } from "next";
import { LeaveBlocked, LeaveScreen } from "@/components/leave/leave-screen";
import { requireUser } from "@/server/auth/session";
import { can } from "@/server/policy";
import { leaveData } from "@/server/services/leave";

export const metadata: Metadata = { title: "Leave Management" };

/** Admin side only: approvers decide requests and run holidays and leave types. Everyone else sees why they can't. */
export default async function LeavePage() {
  const user = await requireUser();
  if (!can(user, "view", { type: "leave" })) return <LeaveBlocked />;
  const data = await leaveData();
  return <LeaveScreen data={data} me={user.id} />;
}
