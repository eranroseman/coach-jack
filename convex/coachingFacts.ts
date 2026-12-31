import { recomputeDue } from "./reminderSchedule";
import { paginationResultValidator } from "convex/server";
import { reflectionsForWeek } from "./reflections";
import { ConvexError, v, type Infer } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  type QueryCtx,
} from "./_generated/server";
import { reading, running } from "./turnAccess";
import { validateLocalDate, weekBounds } from "./domain/calendar";
import { recordChanged, type RecordId } from "./records";
import { recordGoals } from "./goals";
import { goalFields, answers, turnFields } from "./schema";
import { checkInValidator, readCheckIn } from "./weekly";

export const profileTopics = [
  "motivation",
  "background",
  "current_activity",
  "past_experiences",
  "limitations",
  "health",
  "constraints",
  "barriers",
  "equipment",
  "surroundings",
  "available_time",
  "confidence",
  "preferences",
] as const;
export const reviewTopics = [
  "helped",
  "barriers",
  "changes",
  "next_week",
] as const;

function validate(
  input: Record<string, string | null>,
  topics: readonly string[],
) {
  for (const [topic, text] of Object.entries(input)) {
    if (!topics.includes(topic) || (text !== null && !text.trim()))
      throw new ConvexError("INVALID_ANSWER");
  }
}

function answersUnchanged(
  saved: Record<string, string | null>,
  patch: Record<string, string | null>,
) {
  return Object.entries(patch).every(
    ([topic, answer]) => saved[topic] === answer,
  );
}

function profile(ctx: QueryCtx, recordId: RecordId) {
  return ctx.db
    .query("profiles")
    .withIndex("by_record", (q) => q.eq("recordId", recordId))
    .unique();
}

function review(ctx: QueryCtx, recordId: RecordId, week: string) {
  weekBounds(week);
  return ctx.db
    .query("reviews")
    .withIndex("by_record_week", (q) =>
      q.eq("recordId", recordId).eq("week", week),
    )
    .unique();
}

export const readGoals = internalQuery({
  args: turnFields,
  returns: v.object({
    focusId: v.nullable(v.id("goals")),
    goals: v.array(
      v.object({
        id: v.id("goals"),
        words: goalFields.words,
        status: goalFields.status,
        pillar: goalFields.pillar,
      }),
    ),
  }),
  handler: async (ctx, turn) => {
    const { record } = await reading(ctx, turn);
    const goals = await recordGoals(ctx, record);
    return {
      focusId: record.focusId ?? null,
      goals: goals.map(({ _id: id, words, status, pillar }) => ({
        id,
        words,
        status,
        pillar,
      })),
    };
  },
});

export const readAnswers = internalQuery({
  args: { ...turnFields, topics: v.array(v.string()) },
  returns: answers,
  handler: async (ctx, { topics, ...turn }) => {
    await reading(ctx, turn);
    const saved = await profile(ctx, turn.recordId);
    return Object.fromEntries(
      Object.entries(saved?.answers ?? {}).filter(
        ([key]) =>
          topics.includes(key) && profileTopics.some((topic) => topic === key),
      ),
    );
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
    if (saved && answersUnchanged(saved.answers, answers))
      return "saved" as const;
    if (saved)
      await ctx.db.patch("profiles", saved._id, {
        answers: { ...saved.answers, ...answers },
      });
    else await ctx.db.insert("profiles", { recordId: record._id, answers });
    await recordChanged(ctx, record, { kind: "coachingFact", added: !saved });
    return "saved" as const;
  },
});

export const reviewFactsValidator = v.object({
  version: v.number(),
  started: v.boolean(),
  answers,
  complete: v.boolean(),
  summary: checkInValidator,
});
export type ReviewFacts = Infer<typeof reviewFactsValidator>;

function reviewVersion(saved: Doc<"reviews"> | null) {
  return saved ? (saved.version ?? 1) : 0;
}

export async function readReviewFacts(
  ctx: QueryCtx,
  recordId: RecordId,
  week: string,
  asOf: string,
): Promise<ReviewFacts> {
  const [saved, summary] = await Promise.all([
    review(ctx, recordId, week),
    readCheckIn(ctx, recordId, week, asOf),
  ]);
  return {
    version: reviewVersion(saved),
    started: saved !== null,
    answers: saved?.answers ?? {},
    complete: saved?.complete ?? false,
    summary,
  };
}

export const readReview = internalQuery({
  args: { ...turnFields, week: v.string(), asOf: v.string() },
  returns: reviewFactsValidator,
  handler: async (ctx, { week, asOf, ...turn }) => {
    await reading(ctx, turn);
    return readReviewFacts(ctx, turn.recordId, week, asOf);
  },
});

export const saveReview = internalMutation({
  args: {
    ...turnFields,
    week: v.string(),
    answers,
    complete: v.boolean(),
    expectedVersion: v.number(),
  },
  returns: v.number(),
  handler: async (
    ctx,
    { answers, week, complete, expectedVersion, ...turn },
  ) => {
    const { record } = await running(ctx, turn);
    validate(answers, reviewTopics);
    const saved = await review(ctx, record._id, week);
    if (reviewVersion(saved) !== expectedVersion)
      throw new ConvexError("STALE_REVIEW");
    if (
      saved?.complete === complete &&
      answersUnchanged(saved.answers, answers)
    )
      return expectedVersion;
    const version = expectedVersion + 1;
    if (saved)
      await ctx.db.patch("reviews", saved._id, {
        version,
        complete,
        answers: { ...saved.answers, ...answers },
      });
    else
      await ctx.db.insert("reviews", {
        version,
        recordId: record._id,
        week,
        answers,
        complete,
      });
    await recomputeDue(ctx, record._id, Date.now());
    await recordChanged(ctx, record, { kind: "coachingFact", added: !saved });
    return version;
  },
});

export const saveReflection = internalMutation({
  args: {
    ...turnFields,
    date: v.string(),
    text: v.string(),
    activityId: v.optional(v.id("activities")),
  },
  returns: v.literal("saved"),
  handler: async (ctx, { date, text, activityId, ...turn }) => {
    const { record, current } = await running(ctx, turn);
    validateLocalDate(date);
    if (!text.trim()) throw new ConvexError("EMPTY_REFLECTION");
    if (
      activityId &&
      (await ctx.db.get("activities", activityId))?.recordId !== record._id
    ) {
      throw new ConvexError("INVALID_ACTIVITY");
    }
    const previous = await ctx.db
      .query("reflections")
      .withIndex("by_turn", (q) => q.eq("turnId", current._id))
      .collect();
    if (
      previous.some(
        (item) =>
          item.date === date &&
          item.text === text &&
          item.activityId === activityId,
      )
    )
      return "saved" as const;
    await ctx.db.insert("reflections", {
      recordId: record._id,
      text,
      date,
      activityId,
      turnId: current._id,
      version: 1,
    });
    await recordChanged(ctx, record, { kind: "coachingFact", added: true });
    return "saved" as const;
  },
});

export const readReflections = internalQuery({
  args: { ...turnFields, week: v.string(), cursor: v.nullable(v.string()) },
  returns: paginationResultValidator(
    v.object({
      date: v.string(),
      text: v.string(),
      activityId: v.optional(v.id("activities")),
    }),
  ),
  handler: async (ctx, { week, cursor, ...turn }) => {
    await reading(ctx, turn);
    const result = await reflectionsForWeek(ctx, turn.recordId, week).paginate({
      numItems: 20,
      cursor,
    });
    return {
      ...result,
      page: result.page.map(({ date, text, activityId }) => ({
        date,
        text,
        activityId,
      })),
    };
  },
});
