import { getPilotForUser } from "./pilot";
import { recordGoals } from "./goals";
import { readCoachWeek } from "./weekly";

import { v } from "convex/values";
import { internal } from "./_generated/api";
import {
  internalMutation,
  internalQuery,
  type QueryCtx,
  type MutationCtx,
} from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { turnFields } from "./schema";
import {
  findTurn,
  requireContinuation,
  requireLatestTurn,
  type Turn,
} from "./turnAccess";
import { projectedStep } from "./acceptanceProjection";

const accountId = v.id("users");
const registered = (ctx: QueryCtx, id: Id<"users">) =>
  ctx.db
    .query("acceptanceFixtures")
    .withIndex("by_account", (q) => q.eq("accountId", id))
    .unique();
export const register = internalMutation({
  args: { accountId },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await ctx.db.get("users", args.accountId);
    if (
      !user?.verifiedEmail?.endsWith("@example.test") ||
      (await registered(ctx, args.accountId))
    )
      throw new Error("Invalid fixture");
    await ctx.db.insert("acceptanceFixtures", args);
    return null;
  },
});

// Called in the reservation transaction, before any model call. Survives pilot record deletion.
export async function expectTurn(
  ctx: MutationCtx,
  id: Id<"users">,
  turn: Turn,
  revisionId?: Id<"coachPromptRevisions">,
) {
  if (await registered(ctx, id))
    await ctx.db.insert("acceptanceTurns", {
      ...turn,
      accountId: id,
      revisionId: revisionId ?? null,
      steps: [],
    });
}

export const capture = internalMutation({
  args: { ...turnFields, step: projectedStep },
  returns: v.null(),
  handler: async (ctx, { step, ...turn }) => {
    const { record, current } = await (step.phase === "continuation"
      ? requireContinuation
      : requireLatestTurn)(ctx, turn);
    if (!(await registered(ctx, record.accountId))) return null;
    const row = await ctx.db
      .query("acceptanceTurns")
      .withIndex("by_turn", (q) =>
        q
          .eq("accountId", record.accountId)
          .eq("recordId", turn.recordId)
          .eq("conversationId", turn.conversationId)
          .eq("turnId", turn.turnId),
      )
      .unique();
    if (!row || current.promptRevisionId !== row.revisionId)
      throw new Error("Missing fixture turn");
    await ctx.db.patch("acceptanceTurns", row._id, {
      steps: [...row.steps, step],
    });
    return null;
  },
});

export const read = internalQuery({
  args: { accountId },
  handler: async (ctx, { accountId }) => {
    const rows = await ctx.db
      .query("acceptanceTurns")
      .withIndex("by_turn", (q) => q.eq("accountId", accountId))
      .take(101);
    if (rows.length > 100) throw new Error("Fixture turn limit exceeded");
    return rows.map(({ _id, _creationTime, ...row }) => row);
  },
});

export const purge = internalMutation({
  args: {},
  returns: v.boolean(),
  handler: async (ctx) => {
    for (const table of ["acceptanceFixtures", "acceptanceTurns"] as const) {
      const rows = await ctx.db.query(table).take(100);
      for (const row of rows) await ctx.db.delete(table, row._id);
      if (rows.length === 100) return false;
    }
    return true;
  },
});

// Private, on-demand record facts. Do not copy answers or reflections to the step table.
export const snapshot = internalQuery({
  args: { accountId, week: v.string(), asOf: v.string() },
  handler: async (ctx, { accountId, week, asOf }) => {
    if (!(await registered(ctx, accountId))) throw new Error("Unknown fixture");
    const record = await ctx.db
      .query("records")
      .withIndex("by_account_state", (q) => q.eq("accountId", accountId))
      .unique();
    if (record?.state !== "active") return null;
    const { _id: recordId, revision } = record;
    const [summary, profile, review, reflections] = await Promise.all([
      readCoachWeek(ctx, recordId, week, asOf),
      ctx.db
        .query("profiles")
        .withIndex("by_record", (q) => q.eq("recordId", recordId))
        .unique(),
      ctx.db
        .query("reviews")
        .withIndex("by_record_week", (q) =>
          q.eq("recordId", recordId).eq("week", week),
        )
        .unique(),
      ctx.db
        .query("reflections")
        .withIndex("by_record_date", (q) => q.eq("recordId", recordId))
        .take(101),
    ]);
    if (reflections.length > 100)
      throw new Error("Fixture reflection limit exceeded");
    return {
      recordId,
      revision,
      summary,
      weeklyReminder: record.reminders?.weekly.enabled ?? false,
      starts: await Promise.all(
        summary.activities.map(
          async ({ id }) => (await ctx.db.get("activities", id))?.start ?? null,
        ),
      ),
      goals: (await recordGoals(ctx, record)).map(
        ({ words, pillar, status }) => ({ words, pillar, status }),
      ),
      profileVersion: record.profileVersion ?? 0,
      answers: profile?.answers ?? {},
      review: review && { answers: review.answers, complete: review.complete },
      reflections: reflections.map(({ _id: id, date, text, activityId }) => ({
        id,
        date,
        text,
        activityId,
      })),
    };
  },
});

// Only attest absence for a record already bound to this fixture by a turn.
export const removed = internalQuery({
  args: { accountId, recordId: v.id("records") },
  returns: v.boolean(),
  handler: async (ctx, { accountId, recordId }) => {
    if (
      !(await registered(ctx, accountId)) ||
      !(await ctx.db
        .query("acceptanceTurns")
        .withIndex("by_turn", (q) =>
          q.eq("accountId", accountId).eq("recordId", recordId),
        )
        .first())
    )
      throw new Error("Unknown record");
    return (
      !(await ctx.db.get("records", recordId)) &&
      !(await ctx.db
        .query("ratings")
        .withIndex("by_record_review_pillar", (q) => q.eq("recordId", recordId))
        .first()) &&
      !(await ctx.db
        .query("lifestyleReviews")
        .withIndex("by_record_date", (q) => q.eq("recordId", recordId))
        .first()) &&
      !(await ctx.db
        .query("goals")
        .withIndex("by_record", (q) => q.eq("recordId", recordId))
        .first()) &&
      !(await ctx.db
        .query("reminderSlots")
        .withIndex("by_record_slot", (q) => q.eq("recordId", recordId))
        .first()) &&
      !(await ctx.db
        .query("reminderDeliveries")
        .withIndex("by_record", (q) => q.eq("recordId", recordId))
        .first())
    );
  },
});

// A pre-rotation witness. Never return the continuation digest or request.
export const pendingConsentRead = internalQuery({
  args: { accountId, ...turnFields },
  returns: v.boolean(),
  handler: async (ctx, { accountId, ...turn }) => {
    if (!(await registered(ctx, accountId))) throw new Error("Unknown fixture");
    const captured = await ctx.db
      .query("acceptanceTurns")
      .withIndex("by_turn", (q) =>
        q
          .eq("accountId", accountId)
          .eq("recordId", turn.recordId)
          .eq("conversationId", turn.conversationId)
          .eq("turnId", turn.turnId),
      )
      .unique();
    if (!captured) throw new Error("Unknown fixture turn");
    const current = await findTurn(ctx, turn);
    return (
      !!current?.current &&
      current.state === "complete" &&
      !!current.draftOffered &&
      current.continuationDigest !== undefined &&
      !current.activityIds?.length
    );
  },
});

// Keep cleanup usable after browser cancellation. The record purge removes its children first.
export const purgeConsentFixture = internalMutation({
  args: { accountId },
  returns: v.boolean(),
  handler: async (ctx, { accountId }) => {
    const fixture = await registered(ctx, accountId);
    const record = await ctx.db
      .query("records")
      .withIndex("by_account_state", (q) => q.eq("accountId", accountId))
      .unique();
    const rows = await ctx.db
      .query("acceptanceTurns")
      .withIndex("by_turn", (q) => q.eq("accountId", accountId))
      .take(100);
    if (!fixture)
      return (
        !record && !rows.length && !(await getPilotForUser(ctx, accountId))
      );
    if (record) {
      if (record.state === "active") {
        await ctx.db.patch("records", record._id, { state: "deleting" });
        await ctx.scheduler.runAfter(0, internal.records.purge, {
          recordId: record._id,
        });
      }
      return false;
    }
    for (const row of rows) await ctx.db.delete("acceptanceTurns", row._id);
    if (rows.length === 100 || (await getPilotForUser(ctx, accountId)))
      return false;
    await ctx.db.delete("acceptanceFixtures", fixture._id);
    return true;
  },
});
