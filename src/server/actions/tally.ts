"use server";

import { z } from "zod";
import { ok } from "@/lib/action-result";
import { isoDateIST } from "@/lib/dates";
import { writeAudit } from "../audit";
import { db } from "../db";
import { env } from "../env";
import { has } from "../policy";
import { bookRange, dayBookKey, MASTERS_KEY } from "../tally/schedule";
import { requestReports } from "../tally/state";
import { defineAction, UserError } from "./define";
import { refresh } from "./refresh";

/**
 * The integration panel's controls. The app can't reach the Tally PC (nothing on it listens), so these mark reports
 * as due: the sync program, which runs every 30 minutes, reads them at its next run whatever their schedule.
 */

function assertOn() {
  if (!env().TALLY_SYNC_TOKEN) throw new UserError("TallyPrime sync isn't turned on (TALLY_SYNC_TOKEN)");
}

/** Sync now: the ledgers, this month and last month. */
export const requestTallySyncAction = defineAction({
  schema: z.object({}),
  authorize: (user) => has(user, "settings.manage"),
  handler: async ({ user, meta }) => {
    assertOn();
    const recent = bookRange(isoDateIST()).slice(-2).map(dayBookKey);
    await requestReports([MASTERS_KEY, ...recent]);
    await writeAudit(db, { actor: user, module: "Settings", action: "update", text: `${user.name} asked the Tally PC to sync now`, entityType: "TallySync", meta, visibility: "PRIVATE" });
    refresh();
    return ok("The Tally PC will sync at its next run (every 30 minutes)");
  },
});

/** Retry: every report whose last attempt failed, without waiting out its pause. */
export const retryTallyReportsAction = defineAction({
  schema: z.object({}),
  authorize: (user) => has(user, "settings.manage"),
  handler: async ({ user, meta }) => {
    assertOn();
    // The reports the panel lists (a payroll report left from before isn't read any more).
    const keys = [MASTERS_KEY, ...bookRange(isoDateIST()).map(dayBookKey)];
    const failed = await db.tallySyncReport.findMany({ where: { key: { in: keys }, lastError: { not: null } }, select: { key: true } });
    if (!failed.length) throw new UserError("No report has failed");
    await requestReports(
      failed.map((f) => f.key),
      { retry: true },
    );
    const n = failed.length;
    await writeAudit(db, { actor: user, module: "Settings", action: "update", text: `${user.name} asked the Tally PC to retry ${n} failed TallyPrime report${n === 1 ? "" : "s"}`, entityType: "TallySync", meta, visibility: "PRIVATE" });
    refresh();
    return ok(`${n} report${n === 1 ? "" : "s"} will be retried at the Tally PC's next run`);
  },
});
