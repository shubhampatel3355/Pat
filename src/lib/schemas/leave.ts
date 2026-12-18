import { z } from "../zod";
import { gender, isoDate, requiredText, text } from "./common";

export const leaveRequestInputSchema = z.object({
  userId: z.uuid(),
  typeId: z.uuid(),
  from: isoDate,
  to: isoDate,
  reason: text(500),
});

/** An employee applying for their own leave: the same, without choosing who it's for. */
export const myLeaveRequestInputSchema = leaveRequestInputSchema.omit({ userId: true });

/** Approve or reject, with optional remarks for the employee (in the email and their history). */
export const leaveDecisionInputSchema = z.object({
  id: z.uuid(),
  decision: z.enum(["APPROVED", "REJECTED"]),
  remarks: text(300),
});

/** An employee cancels their own request (pending, or approved leave that hasn't begun). */
export const cancelLeaveInputSchema = z.object({ id: z.uuid() });

/** Turn a leave type off (no new requests) or on again. */
export const leaveTypeActiveInputSchema = z.object({ id: z.uuid(), active: z.boolean() });

export const holidayInputSchema = z.object({
  id: z.uuid().nullable(),
  date: isoDate,
  name: requiredText(80, "Enter the holiday name"),
});

export const holidayImportSchema = z.object({
  days: z.array(z.object({ date: isoDate, name: requiredText(80, "Every holiday needs a name") })).min(1, "No all-day events found in that calendar file").max(500, "That file has too many events (500 at most)"),
});

/** Days in steps of half a day. */
const halfDays = (label: string) =>
  z
    .number({ error: `Enter the ${label}` })
    .refine((n) => Number.isFinite(n) && Math.round(n * 2) === n * 2, `The ${label} must be in half days`);

export const leaveTypeInputSchema = z
  .object({
    id: z.uuid().nullable(),
    name: requiredText(60, "Enter a leave type name"),
    quota: halfDays("annual quota").pipe(z.number().min(0.5, "Annual quota must be between 1 and 366 days").max(366, "Annual quota must be between 1 and 366 days")),
    credit: halfDays("monthly credit").pipe(z.number().min(0.5, "Monthly credit must be above 0 and not more than the annual quota")),
    carry: z.boolean(),
    paid: z.boolean(),
    gender: gender.nullable(),
  })
  .refine((t) => t.credit <= t.quota, { message: "Monthly credit must be above 0 and not more than the annual quota", path: ["credit"] });

export const leaveProfileInputSchema = z.object({
  userId: z.uuid(),
  gender,
  department: text(60),
});

export const idInputSchema = z.object({ id: z.uuid() });
