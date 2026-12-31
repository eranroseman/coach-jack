import { ConvexError, v, type Infer } from "convex/values";
import type { Id, Doc } from "./_generated/dataModel";
import {
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { recordChanged, requireActiveRecord } from "./records";
import { goalFields } from "./schema";
import { Temporal } from "@js-temporal/polyfill";
import { localDateAt, weekOf } from "./domain/calendar";
import { describeCriteria, pillarLabels } from "./domain/actions";
import { needsFollowUp, type PlannedDraft } from "./domain/outcomes";
import { pauseAction } from "./planChanges";
import { instant, recomputeDue, schedule } from "./reminderSchedule";
import { pauseRoutine } from "./routines";
import { bumpWeeks, plannedOutcome } from "./weekly";

export type GoalId = Id<"goals">;
const goal = v.object({ id: v.id("goals"), ...goalFields });
export type Goal = Infer<typeof goal>;

export async function recordGoals(ctx: QueryCtx, record: Doc<"records">) {
  return record.goalCount
    ? ctx.db
        .query("goals")
        .withIndex("by_record", (q) => q.eq("recordId", record._id))
        .take(record.goalCount)
    : [];
}

export function insertGoal(
  ctx: MutationCtx,
  recordId: Id<"records">,
  { words, pillar }: Pick<Goal, "words" | "pillar">,
) {
  if (!words.trim()) throw new ConvexError("GOAL_WORDS_REQUIRED");
  return ctx.db.insert("goals", {
    recordId,
    words,
    pillar,
    status: "active",
    version: 1,
  });
}

export const list = query({
  args: { recordId: v.id("records") },
  returns: v.object({
    goals: v.array(goal),
    focusId: v.nullable(v.id("goals")),
    revision: v.number(),
  }),
  handler: async (ctx, { recordId }) => {
    const record = await requireActiveRecord(ctx, recordId);
    const goals = await recordGoals(ctx, record);
    return {
      goals: goals.map(({ _id, words, pillar, status, version }) => ({
        id: _id,
        words,
        pillar,
        status,
        version,
      })),
      focusId: record.focusId ?? null,
      revision: record.revision,
    };
  },
});

const revisionArgs = { recordId: v.id("records"), revision: v.number() };

export const create = mutation({
  args: { ...revisionArgs, words: goalFields.words, pillar: goalFields.pillar },
  returns: v.id("goals"),
  handler: async (ctx, { recordId, words, pillar, revision }) => {
    const record = await requireActiveRecord(ctx, recordId);
    if (revision !== record.revision) throw new ConvexError("STALE_GOALS");
    const id = await insertGoal(ctx, recordId, { words, pillar });
    await recordChanged(ctx, record, { kind: "goalCreated" });
    return id;
  },
});

export const focus = mutation({
  args: { ...revisionArgs, id: v.nullable(v.id("goals")) },
  returns: v.null(),
  handler: async (ctx, { recordId, id, revision }) => {
    const record = await requireActiveRecord(ctx, recordId);
    if (revision !== record.revision) throw new ConvexError("STALE_GOALS");
    if (id !== null) {
      const selected = await ctx.db.get("goals", id);
      if (selected?.recordId !== recordId || selected.status !== "active")
        throw new ConvexError("GOAL_UNAVAILABLE");
    }
    if (id !== (record.focusId ?? null))
      await recordChanged(ctx, record, { kind: "focusChanged", focusId: id });
    return null;
  },
});

const pause = v.object({
  revision: v.number(),
  actions: v.array(v.id("plannedActivities")),
  routines: v.array(v.id("routines")),
  reminders: v.array(v.string()),
});
export type Pause = Infer<typeof pause>;
const preview = v.object({
  ...pause.fields,
  labels: v.record(v.string(), v.string()),
});
export type PausePreview = Infer<typeof preview>;
const target = { recordId: v.id("records"), id: v.id("goals") };

const weekday = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  timeZone: "UTC",
});

function actionLabel(plan: PlannedDraft, week?: string, fulfilledCount = 0) {
  const {
    type,
    date,
    localTime,
    schedule,
    repeat,
    criteria,
    times,
    hopedFor,
    pillar,
    fallback,
  } = plan;
  const day = date ? weekday.format(new Date(date)) : "Flexible";
  return [
    type,
    pillarLabels[pillar],
    day,
    week && (date ?? week),
    localTime,
    schedule,
    repeat?.kind === "routine" && repeat.cue,
    describeCriteria(criteria),
    times > 1 &&
      (week
        ? `${times - fulfilledCount} remaining of ${times}`
        : `${times} times per week`),
    hopedFor,
    fallback &&
      `If ${fallback.condition}, ${fallback.type} · ${describeCriteria(fallback.criteria)}`,
    repeat?.kind === "experiment" && `through ${repeat.through}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

async function choices(
  ctx: QueryCtx,
  record: Doc<"records">,
  id: GoalId,
  now: number,
) {
  const { _id: recordId, timeZone, revision } = record;
  const today = localDateAt(now, timeZone);
  const labels: Record<string, string> = {};
  const actions = new Map<Id<"plannedActivities">, Doc<"plannedActivities">>();
  const routines = new Map<Id<"routines">, Doc<"routines">>();
  const pauseWeeks = new Set<string>();
  const active = new Set<GoalId>();
  for await (const item of ctx.db
    .query("goals")
    .withIndex("by_record", (q) => q.eq("recordId", recordId))) {
    if (item.status === "active") active.add(item._id);
  }
  const exclusive = (ids: GoalId[]) =>
    ids.includes(id) &&
    ids.every((other) => other === id || !active.has(other));
  for await (const row of ctx.db
    .query("plannedActivities")
    .withIndex("by_record_effective_week", (q) =>
      q.eq("recordId", recordId).gte("effectiveWeek", weekOf(today)),
    )) {
    const { date, localTime, goalIds, repeat } = row.effective;
    if (row.state !== "active" || !exclusive(goalIds)) continue;
    pauseWeeks.add(row.effectiveWeek);
    if (
      (date && date < today) ||
      (date &&
        localTime &&
        instant(Temporal.PlainDate.from(date), localTime, timeZone) <= now) ||
      (repeat?.kind === "experiment" && repeat.through < today)
    )
      continue;
    const { outcome, fulfilledCount } = await plannedOutcome(ctx, row);
    // A single attempt settles its occasion. Flexible counts may still have
    // occasions left even though earlier matches already show progress.
    if (
      row.effective.times === 1
        ? !needsFollowUp(outcome)
        : fulfilledCount >= row.effective.times
    )
      continue;
    actions.set(row._id, row);
    labels[row._id] = actionLabel(
      row.effective,
      row.effectiveWeek,
      fulfilledCount,
    );
  }
  for await (const row of ctx.db
    .query("routines")
    .withIndex("by_record_due", (q) =>
      q.eq("recordId", recordId).gt("nextDue", undefined),
    )) {
    if (
      row.paused ||
      row.nextDue === undefined ||
      row.nextDue <= now ||
      !exclusive(row.plan.goalIds)
    )
      continue;
    routines.set(row._id, row);
    labels[row._id] = `${actionLabel(row.plan)} · from ${row.nextWeek}`;
  }
  const { slots } = await schedule(ctx, record, now, { pauseWeeks });
  const reminders: string[] = [];
  for (const slot of slots) {
    if (!slot.plannedId || slot.saved?.deliveryId || slot.due <= now) continue;
    const row =
      actions.get(slot.plannedId) ??
      (await ctx.db.get("plannedActivities", slot.plannedId));
    if (row?.recordId !== recordId || !exclusive(row.effective.goalIds))
      continue;
    reminders.push(slot.occurrenceId);
    const due = Temporal.Instant.fromEpochMilliseconds(slot.due)
      .toZonedDateTimeISO(timeZone)
      .toPlainDateTime()
      .toString({ smallestUnit: "minute" })
      .replace("T", " ");
    labels[slot.occurrenceId] =
      `${actionLabel(row.effective, row.effectiveWeek)} · Reminder ${due} ${timeZone}`;
  }
  return {
    actions,
    routines,
    slots,
    preview: {
      revision,
      actions: [...actions.keys()],
      routines: [...routines.keys()],
      reminders,
      labels,
    },
  };
}

export const previewPause = query({
  args: target,
  returns: preview,
  handler: async (ctx, { recordId, id }) => {
    const record = await requireActiveRecord(ctx, recordId);
    const row = await ctx.db.get("goals", id);
    if (row?.recordId !== recordId || row.status !== "active")
      throw new ConvexError("GOAL_UNAVAILABLE");
    return (await choices(ctx, record, id, Date.now())).preview;
  },
});

function subset(ids: string[], available: string[]) {
  const allowed = new Set(available);
  return ids.every((id) => allowed.delete(id));
}
export const change = mutation({
  args: {
    ...target,
    revision: v.number(),
    status: goalFields.status,
    selected: v.optional(pause),
  },
  returns: v.null(),
  handler: async (ctx, { recordId, id, status, revision, selected }) => {
    const record = await requireActiveRecord(ctx, recordId);
    const row = await ctx.db.get("goals", id);
    if (row?.recordId !== recordId) throw new ConvexError("GOAL_UNAVAILABLE");
    if (record.revision !== revision) throw new ConvexError("STALE_PREVIEW");
    if (selected) {
      if (
        status !== "paused" ||
        row.status !== "active" ||
        selected.revision !== revision
      )
        throw new ConvexError("STALE_PREVIEW");
      const now = Date.now();
      const { actions, routines, slots, preview } = await choices(
        ctx,
        record,
        id,
        now,
      );
      if (
        !subset(selected.actions, preview.actions) ||
        !subset(selected.routines, preview.routines) ||
        !subset(selected.reminders, preview.reminders)
      )
        throw new ConvexError("STALE_PREVIEW");
      const weeks = new Set<string>();
      for (const action of selected.actions) {
        const item = actions.get(action)!;
        await pauseAction(ctx, item);
        weeks.add(item.originalWeek).add(item.effectiveWeek);
      }
      await bumpWeeks(ctx, recordId, weeks);
      for (const routine of selected.routines)
        await pauseRoutine(ctx, routines.get(routine)!);
      for (const { plannedId, occurrenceId, date, saved } of slots) {
        if (
          !plannedId ||
          saved?.deliveryId ||
          (!selected.reminders.includes(occurrenceId) &&
            !selected.actions.includes(plannedId))
        )
          continue;
        if (saved)
          await ctx.db.patch("reminderSlots", saved._id, {
            paused: true,
            postponedEnd: undefined,
          });
        else if (!selected.actions.includes(plannedId))
          await ctx.db.insert("reminderSlots", {
            recordId,
            plannedId,
            occurrenceId,
            date,
            paused: true,
          });
      }
      await recomputeDue(ctx, recordId, now);
    }
    if (status === row.status) return null;
    await ctx.db.patch("goals", id, { status, version: row.version + 1 });
    await recordChanged(ctx, record, {
      kind: "goalChanged",
      focusId:
        record.focusId === id && status !== "active"
          ? null
          : (record.focusId ?? null),
    });
    return null;
  },
});
