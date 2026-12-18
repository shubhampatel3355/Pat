"use server";

import { refresh } from "./refresh";
import { ok } from "@/lib/action-result";
import { dateToIso, formatDate, isoDateIST, isoToDate } from "@/lib/dates";
import { canCancel, dayWord, type FiledBy, fmtDays, formatRange, isMenstrual, isPaidLeave, LEAVE_PALETTE, LeaveBook, leaveDays, type LeaveTypeRule, MENSTRUAL_CODE, requestProblem, shortfallAdvice } from "@/lib/leave";
import {
  cancelLeaveInputSchema,
  holidayImportSchema,
  holidayInputSchema,
  idInputSchema,
  leaveDecisionInputSchema,
  leaveProfileInputSchema,
  leaveRequestInputSchema,
  leaveTypeActiveInputSchema,
  leaveTypeInputSchema,
  myLeaveRequestInputSchema,
} from "@/lib/schemas/leave";
import { Prisma } from "@/generated/prisma/client";
import { writeAudit } from "../audit";
import { db, type Tx } from "../db";
import { documentEmail } from "../email/templates";
import { env } from "../env";
import { can, type SessionUser } from "../policy";
import type { RequestMeta } from "../request";
import { enqueue, QUEUES } from "../queue";
import { notify } from "../services/notify";
import { ensureLeaveCredits, LEAVE_PEOPLE, leaveApprovers, typeRule } from "../services/leave";
import { defineAction, UserError } from "./define";

const manage = (user: SessionUser) => can(user, "manage", { type: "leave" });
const firstName = (name: string) => name.split(" ")[0] ?? name;
const appUrl = (path: string) => `${env().APP_URL.replace(/\/$/, "")}${path}`;

async function holidaySet(tx: Tx | typeof db): Promise<Set<string>> {
  const rows = await tx.holiday.findMany({ select: { date: true } });
  return new Set(rows.map((h) => dateToIso(h.date)));
}

/**
 * Someone's leave, counted under the rules (balances, overlaps), with their Paid Leave credited up to today. Lock
 * their row first when about to change it.
 */
async function bookFor(tx: Tx, userId: string, today: string) {
  await ensureLeaveCredits(tx, today);
  const [spans, credits] = await Promise.all([
    tx.leaveRequest.findMany({ where: { userId }, select: { id: true, userId: true, typeId: true, fromDate: true, toDate: true, status: true } }),
    tx.leaveCredit.findMany({ where: { userId, month: { startsWith: today.slice(0, 4) } } }),
  ]);
  return new LeaveBook(
    spans.map((s) => ({ id: s.id, userId: s.userId, typeId: s.typeId, from: dateToIso(s.fromDate), to: dateToIso(s.toDate), status: s.status })),
    await holidaySet(tx),
    today,
    credits.map((c) => ({ userId: c.userId, typeId: c.typeId, month: c.month, days: Number(c.days) })),
  );
}

/** The month whose balance a request counts against: its own month for Menstrual Leave; otherwise this year as of now, or all of an earlier year. */
const balanceMonth = (type: LeaveTypeRule, from: string, book: LeaveBook) => (isMenstrual(type) ? from.slice(0, 7) : from.slice(0, 4) === String(book.year) ? book.month : `${from.slice(0, 4)}-12`);

/** "8 of 12 days of Casual Leave left this year"; for Paid Leave, "8 days of Paid Leave available (12 credited so far this year)". */
const balanceLine = (type: LeaveTypeRule, b: { left: number; of: number; unit: string }) =>
  isPaidLeave(type) ? `${dayWord(b.left)} of ${type.name} available (${fmtDays(b.of)} credited so far this year)` : `${fmtDays(b.left)} of ${dayWord(b.of)} of ${type.name} left ${b.unit}`;

interface FileInput {
  userId: string;
  typeId: string;
  from: string;
  to: string;
  reason: string;
}

/**
 * Files a request: an approver for someone ("approver"), or an employee for themselves ("self"). An employee's own
 * Menstrual Leave is approved at once (one paid day a month, nothing to decide); everything else waits for an approver.
 * Every approver is emailed with the details (and told in the app), except the person it's for and whoever filed it.
 */
async function fileLeave(user: SessionUser, input: FileInput, by: FiledBy, meta: RequestMeta) {
  const today = isoDateIST();
  return db.$transaction(async (tx) => {
    // One request at a time per person, so two can't both take the last day of a balance or the same dates.
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${input.userId}::uuid FOR UPDATE`;
    const employee = await tx.user.findFirst({ where: { id: input.userId, ...LEAVE_PEOPLE }, select: { id: true, name: true, gender: true } });
    if (!employee) throw new UserError(by === "self" ? "Your leave isn't managed here" : "Pick someone whose leave is managed here");
    const typeRow = await tx.leaveType.findUnique({ where: { id: input.typeId } });
    if (!typeRow) throw new UserError("That leave type no longer exists. Refresh and try again.");
    const type = typeRule(typeRow);
    const book = await bookFor(tx, employee.id, today);
    // Menstrual Leave isn't counted toward the 5-days-a-month limit.
    const uncapped = new Set((await tx.leaveType.findMany({ where: { code: MENSTRUAL_CODE }, select: { id: true } })).map((t) => t.id));
    const problem = requestProblem({ employee, type, from: input.from, to: input.to, reason: input.reason }, book, by, uncapped);
    if (problem) throw new UserError(problem);

    const days = leaveDays(input.from, input.to, book.holidays).length;
    const menstrual = isMenstrual(type);
    const approvedNow = menstrual && by === "self";
    const balance = book.balance(type, employee.id, balanceMonth(type, input.from, book));
    const created = await tx.leaveRequest.create({
      data: {
        userId: employee.id,
        typeId: type.id,
        fromDate: isoToDate(input.from),
        toDate: isoToDate(input.to),
        // Menstrual Leave needs no reason, and none is kept.
        reason: menstrual ? null : input.reason || null,
        createdById: user.id,
        ...(approvedNow ? { status: "APPROVED" as const, decidedAt: new Date() } : {}),
      },
    });
    const range = formatRange(input.from, input.to);
    const self = user.id === employee.id;
    await writeAudit(tx, {
      actor: user,
      module: "Leave",
      action: "create",
      text: self ? `${user.name} ${approvedNow ? "took" : "applied for"} ${type.name} · ${range}, ${dayWord(days)}` : `${user.name} added ${type.name} for ${employee.name} · ${range}, ${dayWord(days)}`,
      entityType: "LeaveRequest",
      entityId: created.id,
      after: { type: type.name, from: input.from, to: input.to, days, ...(approvedNow ? { status: "APPROVED" } : {}) },
      meta,
      visibility: "PRIVATE",
      subjectUserIds: [employee.id],
    });

    const approvers = (await leaveApprovers(tx)).filter((a) => a.id !== employee.id && a.id !== user.id);
    const note = approvedNow ? `${employee.name} took ${type.name} · ${range}` : `New leave request: ${employee.name}, ${type.name}, ${dayWord(days)}`;
    await notify(tx, approvers.map((a) => a.id), { kind: "leave", text: note, href: "/leave" }, user.id);
    const lines = approvedNow
      ? [`${employee.name} has taken ${type.name} on ${range}. It's approved automatically: 1 paid day a month, nothing to decide.`]
      : [
          `${employee.name} has applied for ${type.name}.`,
          `Dates: ${range} · ${dayWord(days)} (Sundays and holidays excluded)`,
          ...(menstrual ? [] : [`Reason: ${input.reason || "none given"}`, `Balance: ${balanceLine(type, balance)}, before this request`]),
          `Applied on ${formatDate(today)}${self ? "" : ` by ${user.name}, on ${firstName(employee.name)}'s behalf`}`,
          "Open Leave Management to approve or reject it. Any one approver's decision is final.",
        ];
    for (const a of approvers) {
      const mail = documentEmail({
        greetingName: firstName(a.name),
        heading: approvedNow ? `${employee.name} took ${type.name}` : `Leave request from ${employee.name}`,
        lines,
        cta: { label: "Open Leave Management", url: appUrl("/leave") },
      });
      await enqueue(
        QUEUES.email,
        {
          to: a.email,
          subject: `${approvedNow ? "Leave taken" : "Leave request"}: ${employee.name} · ${type.name}`,
          html: mail.html,
          text: mail.text,
          audit: { module: "Leave", entityType: "LeaveRequest", entityId: created.id },
          failNotice: {
            userId: user.id,
            text: `We couldn't email ${a.name} about ${self ? "your" : `${employee.name}'s`} ${type.name} (${range}). The request is in Leave Management all the same: let them know another way.`,
            href: self ? "/leaves" : "/leave",
          },
        },
        { tx },
      );
    }
    return { id: created.id, emailed: approvers.length, approvedNow, typeName: type.name, range };
  });
}

const emailedTo = (n: number) => (n ? `emailed to ${n} approver${n === 1 ? "" : "s"}` : "no other approver to email");

/** An approver adds a request for someone. The same rules apply as when an employee applies. */
export const createLeaveRequestAction = defineAction({
  schema: leaveRequestInputSchema,
  authorize: manage,
  handler: async ({ user, input, meta }) => {
    const done = await fileLeave(user, input, "approver", meta);
    refresh();
    return ok(`Request added · ${emailedTo(done.emailed)}`, { id: done.id });
  },
});

/** An employee applies for their own leave (Leaves). Approvers hear by email; there's nothing to choose. */
export const applyForLeaveAction = defineAction({
  schema: myLeaveRequestInputSchema,
  authorize: (user) => can(user, "create", { type: "leave", userId: user.id }),
  handler: async ({ user, input, meta }) => {
    const done = await fileLeave(user, { ...input, userId: user.id }, "self", meta);
    refresh();
    return ok(done.approvedNow ? `${done.typeName} applied · ${done.range} · Paid · ${emailedTo(done.emailed)}` : `${done.typeName} requested · ${emailedTo(done.emailed)}`, { id: done.id });
  },
});

/**
 * Approve or reject, with optional remarks for the employee. Any one approver's decision is final, nobody decides
 * their own request, and an approval can't take someone's balance below zero. The employee is emailed (and told in
 * the app); their balance only goes down now, on approval.
 */
export const decideLeaveAction = defineAction({
  schema: leaveDecisionInputSchema,
  authorize: manage,
  handler: async ({ user, input, meta }) => {
    const approved = input.decision === "APPROVED";
    const word = approved ? "approved" : "rejected";
    const remarks = input.remarks.trim() || null;
    const today = isoDateIST();
    const done = await db.$transaction(async (tx) => {
      const found = await tx.leaveRequest.findUnique({ where: { id: input.id }, select: { userId: true } });
      if (!found) throw new UserError("That request no longer exists");
      // The same lock as filing: a decision and a new request for the same person don't overlap.
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${found.userId}::uuid FOR UPDATE`;
      const request = await tx.leaveRequest.findUnique({ where: { id: input.id }, include: { user: { select: { id: true, name: true, email: true } }, type: true } });
      if (!request) throw new UserError("That request no longer exists");
      if (request.status === "CANCELLED") throw new UserError(`${request.user.name} cancelled this request, so there's nothing to decide`);
      if (request.status !== "PENDING") throw new UserError("Already decided. This request is closed.");
      if (request.userId === user.id) throw new UserError("You cannot decide your own request");

      const type = typeRule(request.type);
      const from = dateToIso(request.fromDate);
      const to = dateToIso(request.toDate);
      const range = formatRange(from, to);
      const book = await bookFor(tx, request.userId, today);
      const days = leaveDays(from, to, book.holidays).length;
      const before = book.balance(type, request.userId, balanceMonth(type, from, book));
      if (approved && days > before.left) {
        throw new UserError(`${request.user.name} has only ${dayWord(Math.max(0, before.left))} of ${type.name} left ${before.unit}, so approving ${dayWord(days)} would take it below zero. ${shortfallAdvice(type)}`);
      }
      const after = approved ? { ...before, left: before.left - days } : before;

      const changed = await tx.leaveRequest.updateMany({
        where: { id: request.id, status: "PENDING" },
        data: { status: input.decision, decidedById: user.id, decidedAt: new Date(), remarks },
      });
      if (!changed.count) throw new UserError("Already decided. This request is closed.");
      await writeAudit(tx, {
        actor: user,
        module: "Leave",
        action: approved ? "approve" : "update",
        text: `${user.name} ${word} ${request.user.name}'s ${type.name} · ${range}`,
        entityType: "LeaveRequest",
        entityId: request.id,
        before: { status: "PENDING" },
        after: { status: input.decision, ...(remarks ? { remarks } : {}) },
        meta,
        visibility: "PRIVATE",
        subjectUserIds: [request.userId],
      });
      // Leaves is the employee's own page; it sends approvers on to Leave Management.
      await notify(tx, [request.userId], { kind: "leave", text: `Your ${type.name} for ${range} was ${word}${remarks ? `: ${remarks}` : ""}`, href: "/leaves" }, user.id);
      const mail = documentEmail({
        greetingName: firstName(request.user.name),
        heading: `Your leave was ${word}`,
        lines: [
          `Your ${type.name} for ${range} (${dayWord(days)}) was ${word} by ${user.name}.`,
          remarks ? `Remarks: ${remarks}` : approved ? "" : "No remarks were given.",
          approved && !isMenstrual(type) ? `Balance: ${balanceLine(type, after)}.` : "",
        ].filter(Boolean),
        cta: { label: "Open Leaves", url: appUrl("/leaves") },
      });
      await enqueue(
        QUEUES.email,
        {
          to: request.user.email,
          subject: `Leave ${word}: ${type.name} · ${range}`,
          html: mail.html,
          text: mail.text,
          audit: { module: "Leave", entityType: "LeaveRequest", entityId: request.id },
          failNotice: {
            userId: user.id,
            text: `We couldn't email ${request.user.name} that their ${type.name} (${range}) was ${word}. They can see it in Leaves and in their notifications.`,
            href: "/leave",
          },
        },
        { tx },
      );
      return { name: request.user.name };
    });
    refresh();
    return ok(`Leave ${word} · ${done.name} has been emailed`);
  },
});

/**
 * An employee cancels their own request: while it's pending, or before approved leave begins. Nothing was deducted
 * for a pending request; approved days go back into the balance. The approvers are emailed (and told in the app).
 */
export const cancelLeaveAction = defineAction({
  schema: cancelLeaveInputSchema,
  authorize: (user) => can(user, "create", { type: "leave", userId: user.id }),
  handler: async ({ user, input, meta }) => {
    const today = isoDateIST();
    const done = await db.$transaction(async (tx) => {
      // The same lock as filing and deciding: a cancellation and a decision on it can't cross.
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${user.id}::uuid FOR UPDATE`;
      const request = await tx.leaveRequest.findUnique({ where: { id: input.id }, include: { type: true, decidedBy: { select: { name: true } } } });
      if (!request || request.userId !== user.id) throw new UserError("That request no longer exists");
      const from = dateToIso(request.fromDate);
      const to = dateToIso(request.toDate);
      if (request.status === "CANCELLED") throw new UserError("This request is already cancelled");
      if (!canCancel({ status: request.status, from }, today)) {
        throw new UserError(request.status === "REJECTED" ? "This request was rejected, so there's nothing to cancel" : "This leave has already begun, so it can't be cancelled here. Ask an approver.");
      }
      const wasApproved = request.status === "APPROVED";
      const changed = await tx.leaveRequest.updateMany({
        where: { id: request.id, status: request.status },
        data: { status: "CANCELLED", decidedById: user.id, decidedAt: new Date() },
      });
      if (!changed.count) throw new UserError("This request changed just now. Refresh and try again.");
      const type = typeRule(request.type);
      const range = formatRange(from, to);
      const book = await bookFor(tx, user.id, today);
      const days = leaveDays(from, to, book.holidays).length;
      await writeAudit(tx, {
        actor: user,
        module: "Leave",
        action: "update",
        text: `${user.name} cancelled their ${type.name} · ${range}, ${dayWord(days)}${wasApproved ? " (it was approved)" : ""}`,
        entityType: "LeaveRequest",
        entityId: request.id,
        before: { status: request.status },
        after: { status: "CANCELLED" },
        meta,
        visibility: "PRIVATE",
        subjectUserIds: [user.id],
      });
      const approvers = (await leaveApprovers(tx)).filter((a) => a.id !== user.id);
      await notify(tx, approvers.map((a) => a.id), { kind: "leave", text: `${user.name} cancelled their ${type.name} · ${range}`, href: "/leave" }, user.id);
      const after = book.balance(type, user.id, balanceMonth(type, from, book));
      const lines = [
        `${user.name} has cancelled their ${type.name} for ${range} (${dayWord(days)}).`,
        wasApproved
          ? `It was approved${request.decidedBy ? ` by ${request.decidedBy.name}` : ""}; the ${dayWord(days)} ${days === 1 ? "goes" : "go"} back into their balance.`
          : "It was waiting for approval, so there's nothing to decide now.",
        ...(isMenstrual(type) ? [] : [`Balance: ${balanceLine(type, after)}.`]),
      ];
      for (const a of approvers) {
        const mail = documentEmail({ greetingName: firstName(a.name), heading: `${user.name} cancelled their leave`, lines, cta: { label: "Open Leave Management", url: appUrl("/leave") } });
        await enqueue(
          QUEUES.email,
          {
            to: a.email,
            subject: `Leave cancelled: ${user.name} · ${type.name}`,
            html: mail.html,
            text: mail.text,
            audit: { module: "Leave", entityType: "LeaveRequest", entityId: request.id },
            failNotice: { userId: user.id, text: `We couldn't email ${a.name} that you cancelled your ${type.name} (${range}). Let them know another way.`, href: "/leaves" },
          },
          { tx },
        );
      }
      return { typeName: type.name, range, emailed: approvers.length, wasApproved, days };
    });
    refresh();
    return ok(`${done.typeName} cancelled · ${done.wasApproved ? `${dayWord(done.days)} back in your balance · ` : ""}${emailedTo(done.emailed)}`);
  },
});

/** Turn a leave type off (no new requests; history, balances and pending requests stay) or on again. */
export const setLeaveTypeActiveAction = defineAction({
  schema: leaveTypeActiveInputSchema,
  authorize: manage,
  handler: async ({ user, input, meta }) => {
    const type = await db.leaveType.findUnique({ where: { id: input.id } });
    if (!type) throw new UserError("That leave type no longer exists");
    if (type.active !== input.active) {
      await db.$transaction(async (tx) => {
        await tx.leaveType.update({ where: { id: type.id }, data: { active: input.active } });
        await writeAudit(tx, {
          actor: user,
          module: "Leave",
          action: "update",
          text: `${user.name} turned ${input.active ? "on" : "off"} the leave type ${type.name}`,
          entityType: "LeaveType",
          entityId: type.id,
          before: { active: type.active },
          after: { active: input.active },
          meta,
        });
      });
      refresh();
    }
    return ok(input.active ? `${type.name} is on · employees can request it` : `${type.name} is off · no new requests, and its history stays`);
  },
});

const isUniqueClash = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

export const saveHolidayAction = defineAction({
  schema: holidayInputSchema,
  authorize: manage,
  handler: async ({ user, input, meta }) => {
    const clash = await db.holiday.findFirst({ where: { date: isoToDate(input.date), ...(input.id ? { id: { not: input.id } } : {}) } });
    if (clash) throw new UserError("A holiday is already set on this date", { date: "Already a holiday" });
    try {
      await db.$transaction(async (tx) => {
        const before = input.id ? await tx.holiday.findUnique({ where: { id: input.id } }) : null;
        if (input.id && !before) throw new UserError("That holiday no longer exists");
        // An edited holiday is the company's own from then on (no longer marked as from Outlook).
        const saved = before
          ? await tx.holiday.update({ where: { id: before.id }, data: { date: isoToDate(input.date), name: input.name, source: null } })
          : await tx.holiday.create({ data: { date: isoToDate(input.date), name: input.name } });
        await writeAudit(tx, {
          actor: user,
          module: "Leave",
          action: before ? "update" : "create",
          text: `${user.name} ${before ? "updated" : "added"} the holiday ${input.name} · ${input.date}`,
          entityType: "Holiday",
          entityId: saved.id,
          before: before ? { date: dateToIso(before.date), name: before.name } : undefined,
          after: { date: input.date, name: input.name },
          meta,
        });
      });
    } catch (e) {
      if (isUniqueClash(e)) throw new UserError("A holiday is already set on this date", { date: "Already a holiday" });
      throw e;
    }
    refresh();
    return ok(`${input.name} ${input.id ? "updated" : "added"} · ${formatRange(input.date, input.date)}`);
  },
});

export const deleteHolidayAction = defineAction({
  schema: idInputSchema,
  authorize: manage,
  handler: async ({ user, input, meta }) => {
    const holiday = await db.holiday.findUnique({ where: { id: input.id } });
    if (!holiday) throw new UserError("That holiday was already removed");
    await db.$transaction(async (tx) => {
      await tx.holiday.delete({ where: { id: holiday.id } });
      await writeAudit(tx, { actor: user, module: "Leave", action: "delete", text: `${user.name} removed the holiday ${holiday.name} · ${dateToIso(holiday.date)}`, entityType: "Holiday", entityId: holiday.id, before: { date: dateToIso(holiday.date), name: holiday.name }, meta });
    });
    refresh();
    return ok(`${holiday.name} removed`);
  },
});

/** All-day events from an Outlook calendar file (read in the browser). Dates that already have a holiday are kept. */
export const importHolidaysAction = defineAction({
  schema: holidayImportSchema,
  authorize: manage,
  handler: async ({ user, input, meta }) => {
    const byDate = new Map<string, string>();
    for (const d of input.days) if (!byDate.has(d.date)) byDate.set(d.date, d.name);
    const added = await db.$transaction(async (tx) => {
      const { count } = await tx.holiday.createMany({ data: [...byDate].map(([date, name]) => ({ date: isoToDate(date), name, source: "outlook" })), skipDuplicates: true });
      if (count) await writeAudit(tx, { actor: user, module: "Leave", action: "create", text: `${user.name} imported ${count} holiday${count === 1 ? "" : "s"} from Outlook`, entityType: "Holiday", meta });
      return count;
    });
    refresh();
    const years = [...byDate.keys()].map((d) => d.slice(0, 4)).sort();
    return ok(added ? `${added} holiday${added === 1 ? "" : "s"} imported from Outlook` : "Every date in that file is already set", { added, year: years[0] ?? null });
  },
});

export const saveLeaveTypeAction = defineAction({
  schema: leaveTypeInputSchema,
  authorize: manage,
  handler: async ({ user, input, meta }) => {
    const before = input.id ? await db.leaveType.findUnique({ where: { id: input.id } }) : null;
    if (input.id && !before) throw new UserError("That leave type no longer exists");
    if (before?.code) throw new UserError(`${before.name}'s rules are fixed`);
    const clash = await db.leaveType.findFirst({ where: { name: { equals: input.name, mode: "insensitive" }, ...(before ? { id: { not: before.id } } : {}) } });
    if (clash) throw new UserError("A leave type with this name already exists", { name: "Already exists" });

    const data = { name: input.name, annualQuota: input.quota, monthlyCredit: input.credit, carryForward: input.carry, paid: input.paid, gender: input.gender };
    await db.$transaction(async (tx) => {
      let saved;
      if (before) saved = await tx.leaveType.update({ where: { id: before.id }, data });
      else {
        const used = new Set((await tx.leaveType.findMany({ select: { color: true } })).map((t) => t.color));
        const count = await tx.leaveType.count({ where: { code: null } });
        const color = LEAVE_PALETTE.find((c) => !used.has(c)) ?? LEAVE_PALETTE[count % LEAVE_PALETTE.length]!;
        saved = await tx.leaveType.create({ data: { ...data, color } });
      }
      await writeAudit(tx, {
        actor: user,
        module: "Leave",
        action: before ? "update" : "create",
        text: `${user.name} ${before ? "updated" : "added"} the leave type ${input.name}`,
        entityType: "LeaveType",
        entityId: saved.id,
        before: before ? { name: before.name, quota: Number(before.annualQuota), credit: Number(before.monthlyCredit), carry: before.carryForward, paid: before.paid, gender: before.gender } : undefined,
        after: { name: input.name, quota: input.quota, credit: input.credit, carry: input.carry, paid: input.paid, gender: input.gender },
        meta,
      });
    });
    refresh();
    return ok(`${input.name} ${before ? "updated" : "added"}`);
  },
});

export const deleteLeaveTypeAction = defineAction({
  schema: idInputSchema,
  authorize: manage,
  handler: async ({ user, input, meta }) => {
    const type = await db.leaveType.findUnique({ where: { id: input.id }, include: { _count: { select: { requests: true } } } });
    if (!type) throw new UserError("That leave type was already removed");
    if (type.code) throw new UserError(`${type.name} is built in and can't be deleted`);
    if (type._count.requests) throw new UserError(`${type.name} already has requests, so it can't be deleted. Turn it off instead.`);
    try {
      await db.$transaction(async (tx) => {
        await tx.leaveType.delete({ where: { id: type.id } });
        await writeAudit(tx, { actor: user, module: "Leave", action: "delete", text: `${user.name} removed the leave type ${type.name}`, entityType: "LeaveType", entityId: type.id, meta });
      });
    } catch (e) {
      // A request for it arrived in the meantime.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2003") throw new UserError(`${type.name} already has requests, so it can't be deleted. Turn it off instead.`);
      throw e;
    }
    refresh();
    return ok(`${type.name} removed`);
  },
});

/** Gender (some leave types are for one gender only) and department (reports), kept with the leave records. */
export const setLeaveProfileAction = defineAction({
  schema: leaveProfileInputSchema,
  authorize: manage,
  handler: async ({ user, input, meta }) => {
    const person = await db.user.findFirst({ where: { id: input.userId, ...LEAVE_PEOPLE }, select: { id: true, name: true, gender: true, department: true } });
    if (!person) throw new UserError("Pick someone whose leave is managed here");
    const department = input.department || null;
    await db.$transaction(async (tx) => {
      await tx.user.update({ where: { id: person.id }, data: { gender: input.gender, department } });
      await writeAudit(tx, {
        actor: user,
        module: "Leave",
        action: "update",
        text: `${user.name} updated ${person.name}'s leave details`,
        entityType: "User",
        entityId: person.id,
        before: { gender: person.gender, department: person.department },
        after: { gender: input.gender, department },
        meta,
        subjectUserIds: [person.id],
      });
    });
    refresh();
    return ok(`${person.name}'s details saved`);
  },
});
