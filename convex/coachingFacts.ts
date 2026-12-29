import { recomputeDue } from "./reminderSchedule";
import { ConvexError, v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { running } from "./coachTurns";
import { validateLocalDate, weekBounds } from "./domain/calendar";
import type { RecordId } from "./records";
import { answers, turnFields } from "./schema";
import { readWeek } from "./weekly";

export const profileTopics = [
  "motivation", "background", "goal", "current_activity", "past_experiences", "limitations", "health",
  "constraints", "barriers", "equipment", "surroundings", "available_time", "confidence", "preferences",
] as const;
export const reviewTopics = ["helped", "barriers", "changes", "next_week"] as const;

function validate(input: Record<string, string | null>, topics: readonly string[]) {
  for (const [topic, text] of Object.entries(input)) {
    if (!topics.includes(topic) || (text !== null && !text.trim())) throw new ConvexError("INVALID_ANSWER");
  }
}

async function changed(ctx: MutationCtx, record: Doc<"records">, added: boolean) {
  await ctx.db.patch("records", record._id, {
    revision: record.revision + 1,
    coachingFactCount: (record.coachingFactCount ?? 0) + Number(added),
  });
}

function profile(ctx: QueryCtx, recordId: RecordId) {
  return ctx.db.query("profiles").withIndex("by_record", (q) => q.eq("recordId", recordId)).unique();
}

function review(ctx: QueryCtx, recordId: RecordId, week: string) {
  weekBounds(week);
  return ctx.db.query("reviews").withIndex("by_record_week", (q) =>
    q.eq("recordId", recordId).eq("week", week)).unique();
}

export const readAnswers = internalQuery({
  args: { ...turnFields, topics: v.array(v.string()) },
  returns: answers,
  handler: async (ctx, { topics, ...turn }) => {
    await running(ctx, turn);
    const saved = await profile(ctx, turn.recordId);
    return Object.fromEntries(Object.entries(saved?.answers ?? {}).filter(([key]) => topics.includes(key)));
  },
});

export const saveAnswers = internalMutation({
  args: { ...turnFields, answers },
  returns: v.literal("saved"),
  handler: async (ctx, { answers, ...turn }) => {
    const { record } = await running(ctx, turn);
    validate(answers, profileTopics);
    if (!Object.keys(answers).length) throw new ConvexError("EMPTY_ANSWERS");
    const saved = await profile(ctx, record._id);
    if (saved) await ctx.db.patch("profiles", saved._id, { answers: { ...saved.answers, ...answers } });
    else await ctx.db.insert("profiles", { recordId: record._id, answers });
    await changed(ctx, record, !saved);
    return "saved" as const;
  },
});

export const readReview = internalQuery({
  args: { ...turnFields, week: v.string(), asOf: v.string() },
  returns: v.object({
    started: v.boolean(), answers, complete: v.boolean(),
    summary: v.object({
      week: v.string(), start: v.string(), end: v.string(), open: v.boolean(),
      totalActivities: v.number(), activeDays: v.number(), knownMinutes: v.number(), missingDurations: v.number(),
      counts: v.object({ fulfilled: v.number(), partial: v.number(), skipped: v.number(), unknown: v.number() }),
      planned: v.array(v.object({
        type: v.string(), date: v.nullable(v.string()), schedule: v.string(), localTime: v.optional(v.string()),
        originalTiming: v.optional(v.object({ schedule: v.string(), localTime: v.optional(v.string()) })),
        outcome: v.object({
          status: v.union(v.literal("fulfilled"), v.literal("partial"), v.literal("skipped"), v.literal("unknown")),
          reason: v.optional(v.union(v.literal("no_link"), v.literal("untimed_attempt"), v.literal("incompatible_link"))),
        }),
      })),
    }),
  }),
  handler: async (ctx, { week, asOf, ...turn }) => {
    await running(ctx, turn);
    const [saved, summary] = await Promise.all([
      review(ctx, turn.recordId, week),
      readWeek(ctx, turn.recordId, week, asOf),
    ]);
    const { start, end, open, totalActivities, activeDays, knownMinutes, missingDurations, counts, planned } = summary;
    const plan = await Promise.all(planned.map(async ({ id, date, type, schedule, localTime, outcome: { status, reason } }) => {
      const item = await ctx.db.get("plannedActivities", id);
      const original = item?.original;
      const originalTiming = original && (original.schedule !== schedule || original.localTime !== localTime)
        ? { schedule: original.schedule, localTime: original.localTime }
        : undefined;
      return { date, type, schedule, localTime, originalTiming, outcome: { status, reason } };
    }));
    return {
      started: saved !== null, answers: saved?.answers ?? {}, complete: saved?.complete ?? false,
      summary: {
        week, start, end, open, totalActivities, activeDays, knownMinutes, missingDurations, counts,
        planned: plan,
      },
    };
  },
});

export const saveReview = internalMutation({
  args: { ...turnFields, week: v.string(), answers, complete: v.boolean() },
  returns: v.literal("saved"),
  handler: async (ctx, { answers, week, complete, ...turn }) => {
    const { record } = await running(ctx, turn);
    validate(answers, reviewTopics);
    const saved = await review(ctx, record._id, week);
    if (saved) await ctx.db.patch("reviews", saved._id, { complete, answers: { ...saved.answers, ...answers } });
    else await ctx.db.insert("reviews", { recordId: record._id, week, answers, complete });
    await recomputeDue(ctx, record._id, Date.now());
    await changed(ctx, record, !saved);
    return "saved" as const;
  },
});

export const saveReflection = internalMutation({
  args: { ...turnFields, date: v.string(), text: v.string(), activityId: v.optional(v.id("activities")) },
  returns: v.literal("saved"),
  handler: async (ctx, { date, text, activityId, ...turn }) => {
    const { record } = await running(ctx, turn);
    validateLocalDate(date);
    if (!text.trim()) throw new ConvexError("EMPTY_REFLECTION");
    if (activityId && (await ctx.db.get("activities", activityId))?.recordId !== record._id) {
      throw new ConvexError("INVALID_ACTIVITY");
    }
    await ctx.db.insert("reflections", { recordId: record._id, text, date, activityId });
    await changed(ctx, record, true);
    return "saved" as const;
  },
});

export const readReflections = internalQuery({
  args: { ...turnFields, week: v.string() },
  returns: v.array(v.object({ date: v.string(), text: v.string(), activityId: v.optional(v.id("activities")) })),
  handler: async (ctx, { week, ...turn }) => {
    await running(ctx, turn);
    const { start, end } = weekBounds(week);
    const rows = await ctx.db.query("reflections").withIndex("by_record_date", (q) =>
      q.eq("recordId", turn.recordId).gte("date", start).lte("date", end)).order("desc").take(20);
    return rows.map(({ date, text, activityId }) => ({ date, text, activityId }));
  },
});
