"use server";

import { refresh } from "./refresh";
import { ok } from "@/lib/action-result";
import { dateToIso, isoDateIST, isoToDate } from "@/lib/dates";
import { dayWord, type FiledBy, formatRange, isMenstrual, LEAVE_PALETTE, LeaveBook, leaveDays, requestProblem } from "@/lib/leave";
import { holidayImportSchema, holidayInputSchema, idInputSchema, leaveDecisionInputSchema, leaveProfileInputSchema, leaveRequestInputSchema, leaveTypeInputSchema, myLeaveRequestInputSchema } from "@/lib/schemas/leave";
import { Prisma } from "@/generated/prisma/client";
import { writeAudit } from "../audit";
import { db, type Tx } from "../db";
import { documentEmail } from "../email/templates";
import { env } from "../env";
import { can, type SessionUser } from "../policy";
import type { RequestMeta } from "../request";
import { enqueue, QUEUES } from "../queue";
import { notify } from "../services/notify";
import { LEAVE_PEOPLE, leaveApprovers, typeRule } from "../services/leave";
import { defineAction, UserError } from "./define";

const manage = (user: SessionUser) => can(user, "manage", { type: "leave" });
const firstName = (name: string) => name.split(" ")[0] ?? name;
const leaveUrl = () => `${env().APP_URL.replace(/\/$/, "")}/leave`;

async function holidaySet(tx: Tx | typeof db): Promise<Set<string>> {
  const rows = await tx.holiday.findMany({ select: { date: true } });
  return new Set(rows.map((h) => dateToIso(h.date)));
}

interface FileInput {
  userId: string;
  typeId: string;
  from: string;
  to: string;
  reason: string;
  notifyInApp: boolean;
  notifyWhatsapp: boolean;
}

/**
 * Files a request: an approver for someone ("approver"), or an employee for themselves ("self"). An employee's own
 * Menstrual Leave is approved at once (one paid day a month, nothing to decide); everything else waits for an approver.
 * Every approver is emailed, except the person it's for and whoever filed it.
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
    const spans = await tx.leaveRequest.findMany({ where: { userId: employee.id }, select: { userId: true, typeId: true, fromDate: true, toDate: true, status: true } });
    const book = new LeaveBook(
      spans.map((s) => ({ userId: s.userId, typeId: s.typeId, from: dateToIso(s.fromDate), to: dateToIso(s.toDate), status: s.status })),
      await holidaySet(tx),
      today,
    );
    const problem = requestProblem({ employee, type, from: input.from, to: input.to, reason: input.reason }, book, by);
    if (problem) throw new UserError(problem);

    const days = leaveDays(input.from, input.to, book.holidays).length;
    const menstrual = isMenstrual(type);
    const approvedNow = menstrual && by === "self";
    const created = await tx.leaveRequest.create({
      data: {
        userId: employee.id,
        typeId: type.id,
        fromDate: isoToDate(input.from),
        toDate: isoToDate(input.to),
        // Menstrual Leave needs no reason, and none is kept.
        reason: menstrual ? null : input.reason || null,
        notifyInApp: input.notifyInApp,
        notifyWhatsapp: input.notifyWhatsapp,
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
    if (input.notifyInApp) await notify(tx, approvers.map((a) => a.id), { kind: "leave", text: note, href: "/leave" }, user.id);
    for (const a of approvers) {
      const mail = documentEmail({
        greetingName: firstName(a.name),
        heading: approvedNow ? `${employee.name} took ${type.name}` : `Leave request from ${employee.name}`,
        lines: approvedNow
          ? [`${employee.name} has taken ${type.name} on ${range}. It's approved automatically: 1 paid day a month, nothing to decide.`]
          : [
              `${employee.name} has asked for ${type.name}: ${range} (${dayWord(days)}, Sundays and holidays excluded).`,
              ...(menstrual || !input.reason ? [] : [`Reason: ${input.reason}`]),
              self ? "" : `Added by ${user.name}.`,
              "Open Leave Management to approve or reject it. Any one approver's decision is final.",
            ].filter(Boolean),
        cta: { label: "Open Leave Management", url: leaveUrl() },
      });
      await enqueue(
        QUEUES.email,
        {
          to: a.email,
          subject: `${approvedNow ? "Leave taken" : "Leave request"}: ${employee.name} · ${type.name}`,
          html: mail.html,
          text: mail.text,
          audit: { module: "Leave", entityType: "LeaveRequest", entityId: created.id },
        },
        { tx },
      );
    }
    return { id: created.id, emailed: approvers.length, approvedNow, typeName: type.name, range };
  });
}

const channelsOf = (emailed: number, inApp: boolean) =>
  `${emailed ? `${emailed} approver${emailed === 1 ? "" : "s"} emailed` : "no other approver to email"}${inApp && emailed ? " + in-app" : ""}`;

/** An approver adds a request for someone. The same rules apply as when an employee applies. */
export const createLeaveRequestAction = defineAction({
  schema: leaveRequestInputSchema,
  authorize: manage,
  handler: async ({ user, input, meta }) => {
    const done = await fileLeave(user, input, "approver", meta);
    refresh();
    return ok(`Request sent · ${channelsOf(done.emailed, input.notifyInApp)}`, { id: done.id });
  },
});

/** An employee applies for their own leave (Leaves). */
export const applyForLeaveAction = defineAction({
  schema: myLeaveRequestInputSchema,
  authorize: (user) => can(user, "create", { type: "leave", userId: user.id }),
  handler: async ({ user, input, meta }) => {
    const done = await fileLeave(user, { ...input, userId: user.id }, "self", meta);
    refresh();
    const channels = channelsOf(done.emailed, input.notifyInApp);
    return ok(done.approvedNow ? `${done.typeName} applied · ${done.range} · Paid · ${channels}` : `${done.typeName} requested · ${channels}`, { id: done.id });
  },
});

/** Approve or reject. Any one approver's decision is final, and nobody decides their own request. */
export const decideLeaveAction = defineAction({
  schema: leaveDecisionInputSchema,
  authorize: manage,
  handler: async ({ user, input, meta }) => {
    const request = await db.leaveRequest.findUnique({ where: { id: input.id }, include: { user: { select: { id: true, name: true, email: true } }, type: { select: { name: true } } } });
    if (!request) throw new UserError("That request no longer exists");
    if (request.status !== "PENDING") throw new UserError("Already decided. This request is closed.");
    if (request.userId === user.id) throw new UserError("You cannot decide your own request");

    const approved = input.decision === "APPROVED";
    const word = approved ? "approved" : "rejected";
    const reason = approved ? null : input.reason || null;
    const from = dateToIso(request.fromDate);
    const to = dateToIso(request.toDate);
    const range = formatRange(from, to);
    const days = leaveDays(from, to, await holidaySet(db)).length;
    await db.$transaction(async (tx) => {
      const changed = await tx.leaveRequest.updateMany({
        where: { id: request.id, status: "PENDING" },
        data: { status: input.decision, decidedById: user.id, decidedAt: new Date(), rejectionReason: reason },
      });
      if (!changed.count) throw new UserError("Already decided. This request is closed.");
      await writeAudit(tx, {
        actor: user,
        module: "Leave",
        action: approved ? "approve" : "update",
        text: `${user.name} ${word} ${request.user.name}'s ${request.type.name} · ${range}`,
        entityType: "LeaveRequest",
        entityId: request.id,
        before: { status: "PENDING" },
        after: { status: input.decision, ...(reason ? { reason } : {}) },
        meta,
        visibility: "PRIVATE",
        subjectUserIds: [request.userId],
      });
      // Leaves is the employee's own page; it sends approvers on to Leave Management.
      await notify(tx, [request.userId], { kind: "leave", text: `Your ${request.type.name} for ${range} was ${word}${reason ? `: ${reason}` : ""}`, href: "/leaves" }, user.id);
      const mail = documentEmail({
        greetingName: firstName(request.user.name),
        heading: `Your leave was ${word}`,
        lines: [
          `Your ${request.type.name} for ${range} (${dayWord(days)}) was ${word} by ${user.name}.`,
          ...(approved ? [] : [reason ? `Reason: ${reason}` : "No reason was given."]),
        ],
      });
      await enqueue(
        QUEUES.email,
        { to: request.user.email, subject: `Leave ${word}: ${request.type.name} · ${range}`, html: mail.html, text: mail.text, audit: { module: "Leave", entityType: "LeaveRequest", entityId: request.id } },
        { tx },
      );
    });
    refresh();
    return ok(`Leave ${word} · ${request.user.name} emailed and notified in-app`);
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
    if (type._count.requests) throw new UserError(`${type.name} already has requests, so it can't be deleted`);
    try {
      await db.$transaction(async (tx) => {
        await tx.leaveType.delete({ where: { id: type.id } });
        await writeAudit(tx, { actor: user, module: "Leave", action: "delete", text: `${user.name} removed the leave type ${type.name}`, entityType: "LeaveType", entityId: type.id, meta });
      });
    } catch (e) {
      // A request for it arrived in the meantime.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2003") throw new UserError(`${type.name} already has requests, so it can't be deleted`);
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
