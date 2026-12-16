"use server";

import { z } from "zod";
import { ok } from "@/lib/action-result";
import { signOut } from "../auth/config";
import { db } from "../db";
import { defineAction } from "./define";

export const markNotificationsReadAction = defineAction({
  schema: z.object({ ids: z.array(z.uuid()).max(200).optional() }),
  authorize: () => true, // only ever touches the caller's own notifications
  allowPasswordChange: true,
  handler: async ({ user, input }) => {
    await db.notification.updateMany({
      where: { userId: user.id, readAt: null, ...(input.ids ? { id: { in: input.ids } } : {}) },
      data: { readAt: new Date() },
    });
    return ok();
  },
});

export async function signOutAction() {
  await signOut({ redirectTo: "/login" });
}
