import { Temporal } from "@js-temporal/polyfill";
import { ConvexError, convexToJson, type Infer, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalMutation,
  mutation,
  query,
  type MutationCtx,
} from "./_generated/server";
import {
  localDateAt,
  weekBounds,
  weekOf,
  validateLocalDate,
  type IsoWeek,
} from "./domain/calendar";
import {
  plannedDraftValidator,
  validatePlannedDraft,
  type PlannedDraft,
  type PlannedId,
} from "./domain/outcomes";
import { insertOccurrence, validateGoals } from "./planChanges";
import { requireActiveRecord, recordChanged, type RecordId } from "./records";
import { instant, recomputeDue } from "./reminderSchedule";
import type { repeat } from "./schema";
import { bumpWeeks } from "./weekly";

export type RoutineId = Id<"routines">;
export type Repeat = Infer<typeof repeat>;

export function validateRepeat(plan: PlannedDraft, week: IsoWeek) {
  const { repeat } = plan;
  if (repeat?.kind === "routine" && !repeat.cue?.trim() && !plan.localTime)
    throw new ConvexError("ROUTINE_CUE_OR_TIME_REQUIRED");
  if (
    repeat?.kind === "experiment" &&
    (!repeat.notice.trim() ||
      validateLocalDate(repeat.through) < (plan.date ?? weekBounds(week).start))
  )
    throw new ConvexError("INVALID_EXPERIMENT");
}

function monday(week: IsoWeek) {
  return Temporal.PlainDate.from(weekBounds(week).start);
}
function onWeek(plan: PlannedDraft, week: IsoWeek) {
  const date =
    plan.date === null
      ? null
      : monday(week)
          .add({ days: Temporal.PlainDate.from(plan.date).dayOfWeek - 1 })
          .toString();
  return { ...plan, date };
}
function due(plan: PlannedDraft, week: IsoWeek, timeZone: string) {
  const { repeat } = plan;
  if (
    !repeat ||
    (repeat.kind === "routine"
      ? !repeat.ongoing
      : repeat.through < (onWeek(plan, week).date ?? weekBounds(week).start))
  )
    return undefined;
  return instant(monday(week), "00:00", timeZone);
}
function following(week: IsoWeek) {
  return weekOf(monday(week).add({ weeks: 1 }).toString());
}

export async function startRoutine(
  ctx: MutationCtx,
  recordId: RecordId,
  plan: PlannedDraft,
  week: IsoWeek,
) {
  if (!plan.repeat) return;
  const record = await ctx.db.get("records", recordId);
  if (record?.state !== "active")
    throw new ConvexError("ACTIVE_RECORD_REQUIRED");
  const nextWeek = following(week);
  const nextDue = due(plan, nextWeek, record.timeZone);
  if (nextDue === undefined) return;
  return ctx.db.insert("routines", {
    recordId,
    plan,
    nextWeek,
    nextDue,
    paused: false,
    revision: 1,
  });
}

export async function rezone(
  ctx: MutationCtx,
  recordId: RecordId,
  timeZone: string,
) {
  for await (const row of ctx.db
    .query("routines")
    .withIndex("by_record_due", (q) =>
      q.eq("recordId", recordId).gt("nextDue", undefined),
    )) {
    await ctx.db.patch("routines", row._id, {
      nextDue: due(row.plan, row.nextWeek, timeZone),
    });
  }
}

async function advance(ctx: MutationCtx, row: Doc<"routines">, now: number) {
  const { recordId, _id: routineId, nextWeek: week, plan } = row;
  if (row.nextDue === undefined || row.nextDue > now) return null;
  const record = await ctx.db.get("records", recordId);
  if (record?.state !== "active") {
    await ctx.db.patch("routines", routineId, { nextDue: undefined });
    return null;
  }
  const nextWeek = following(week);
  await ctx.db.patch("routines", routineId, {
    nextWeek,
    revision: row.revision + 1,
    nextDue: due(plan, nextWeek, record.timeZone),
  });
  // Moving or removing an occurrence never releases its original week.
  const existing = await ctx.db
    .query("plannedActivities")
    .withIndex("by_occurrence", (q) =>
      q
        .eq("recordId", recordId)
        .eq("routineId", routineId)
        .eq("originalWeek", week),
    )
    .unique();
  if (existing) return null;
  const weekly = await ctx.db
    .query("weeklyPlans")
    .withIndex("by_record_week", (q) =>
      q.eq("recordId", recordId).eq("week", week),
    )
    .unique();
  const planId =
    weekly?._id ?? (await ctx.db.insert("weeklyPlans", { recordId, week }));
  const id = await insertOccurrence(
    ctx,
    recordId,
    planId,
    week,
    onWeek(plan, week),
    routineId,
  );
  await bumpWeeks(ctx, recordId, new Set([week]));
  await recordChanged(ctx, record, {
    kind: "planChanged",
    weeklyPlans: weekly ? 0 : 1,
    plannedActivities: 1,
  });
  return id;
}

export async function materialize(
  ctx: MutationCtx,
  id: RoutineId,
  now: number,
): Promise<PlannedId | null> {
  const row = await ctx.db.get("routines", id);
  if (!row) return null;
  const created = await advance(ctx, row, now);
  if (created) await recomputeDue(ctx, row.recordId, now);
  return created;
}

const batchSize = 16;
export async function catchUp(
  ctx: MutationCtx,
  now: number,
  recordId?: RecordId,
) {
  const next = () =>
    recordId
      ? ctx.db
          .query("routines")
          .withIndex("by_record_due", (q) =>
            q
              .eq("recordId", recordId)
              .gt("nextDue", undefined)
              .lte("nextDue", now),
          )
          .first()
      : ctx.db
          .query("routines")
          .withIndex("by_due", (q) =>
            q.gt("nextDue", undefined).lte("nextDue", now),
          )
          .first();
  let created = 0;
  const changed = new Set<RecordId>();
  // Bound by weeks processed, even when one template is years overdue.
  for (let i = 0; i < batchSize; i++) {
    const row = await next();
    if (!row) break;
    if (await advance(ctx, row, now)) {
      created++;
      changed.add(row.recordId);
    }
  }
  for (const id of changed) await recomputeDue(ctx, id, now);
  const more = !!(await next());
  if (more)
    await ctx.scheduler.runAfter(0, internal.routines.rollover, {
      now,
      recordId,
    });
  return { created, more };
}
export const rollover = internalMutation({
  args: { now: v.optional(v.number()), recordId: v.optional(v.id("records")) },
  returns: v.number(),
  handler: async (ctx, { now = Date.now(), recordId }): Promise<number> =>
    (await catchUp(ctx, now, recordId)).created,
});
export const ensureCurrent = mutation({
  args: { recordId: v.id("records") },
  returns: v.null(),
  handler: async (ctx, { recordId }) => {
    await requireActiveRecord(ctx, recordId);
    await catchUp(ctx, Date.now(), recordId);
    return null;
  },
});

function editableWeek(row: Doc<"routines">, currentWeek: IsoWeek) {
  return row.paused && row.nextWeek <= currentWeek
    ? following(currentWeek)
    : row.nextWeek;
}
export const list = query({
  args: { recordId: v.id("records"), currentWeek: v.optional(v.string()) },
  returns: v.array(
    v.object({
      id: v.id("routines"),
      revision: v.number(),
      plan: plannedDraftValidator,
      paused: v.boolean(),
      nextWeek: v.string(),
    }),
  ),
  handler: async (ctx, { recordId, currentWeek }) => {
    const record = await requireActiveRecord(ctx, recordId);
    if (!record.routineCount) return [];
    const templates = await ctx.db
      .query("routines")
      .withIndex("by_record_due", (q) => q.eq("recordId", recordId))
      .take(record.routineCount);
    return templates.flatMap((row) => {
      if (!row.paused && row.nextDue === undefined) return [];
      const nextWeek = currentWeek
        ? editableWeek(row, currentWeek)
        : row.nextWeek;
      const plan = onWeek(row.plan, nextWeek);
      if (
        plan.repeat?.kind === "experiment" &&
        plan.repeat.through < (plan.date ?? weekBounds(nextWeek).start)
      )
        return [];
      return [
        {
          id: row._id,
          revision: row.revision,
          plan,
          paused: row.paused,
          nextWeek,
        },
      ];
    });
  },
});

export async function pauseRoutine(ctx: MutationCtx, row: Doc<"routines">) {
  await ctx.db.patch("routines", row._id, {
    paused: true,
    revision: row.revision + 1,
    nextDue: undefined,
  });
}
export const update = mutation({
  args: {
    recordId: v.id("records"),
    id: v.id("routines"),
    revision: v.number(),
    plan: v.nullable(plannedDraftValidator),
    expectedWeek: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, { recordId, id, revision, plan, expectedWeek }) => {
    const record = await requireActiveRecord(ctx, recordId);
    const row = await ctx.db.get("routines", id);
    if (row?.recordId !== recordId || row.revision !== revision)
      throw new ConvexError("STALE_ROUTINE");
    // A template editor must never revise or drop a week that already started.
    if (!row.paused && (row.nextDue === undefined || row.nextDue <= Date.now()))
      throw new ConvexError("STALE_ROUTINE");
    if (plan === null) {
      if (row.paused) return null;
      await pauseRoutine(ctx, row);
    } else {
      validatePlannedDraft(plan);
      await validateGoals(ctx, recordId, plan, undefined, row.plan.goalIds);
      const current = weekOf(localDateAt(Date.now(), record.timeZone));
      const nextWeek = editableWeek(row, current);
      if (
        (expectedWeek !== undefined && expectedWeek !== nextWeek) ||
        (plan.date !== null && weekOf(plan.date) !== nextWeek) ||
        (row.paused && plan.date === null && !expectedWeek) ||
        (row.paused && due(row.plan, nextWeek, record.timeZone) === undefined)
      )
        throw new ConvexError("STALE_ROUTINE");
      validateRepeat(plan, nextWeek);
      const nextDue = due(plan, nextWeek, record.timeZone);
      if (nextDue === undefined) throw new ConvexError("INVALID_ROUTINE");
      if (
        !row.paused &&
        JSON.stringify(convexToJson(plan)) ===
          JSON.stringify(convexToJson(onWeek(row.plan, nextWeek)))
      )
        return null;
      await ctx.db.patch("routines", id, {
        plan,
        revision: revision + 1,
        paused: false,
        nextWeek,
        nextDue,
      });
    }
    await recordChanged(ctx, record, { kind: "planChanged" });
    return null;
  },
});
