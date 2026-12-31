import { ConvexError, v, type Infer } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { mutation, query } from "./_generated/server";
import { recordChanged, requireActiveRecord } from "./records";
import { goalFields } from "./schema";

export type GoalId = Id<"goals">;
const goal = v.object({ id: v.id("goals"), ...goalFields });
export type Goal = Infer<typeof goal>;

export const list = query({
  args: { recordId: v.id("records") },
  returns: v.object({
    goals: v.array(goal),
    focusId: v.nullable(v.id("goals")),
    revision: v.number(),
  }),
  handler: async (ctx, { recordId }) => {
    const record = await requireActiveRecord(ctx, recordId);
    const goals = record.goalCount
      ? await ctx.db
          .query("goals")
          .withIndex("by_record", (q) => q.eq("recordId", recordId))
          .take(record.goalCount)
      : [];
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
    if (!words.trim()) throw new ConvexError("GOAL_WORDS_REQUIRED");
    const id = await ctx.db.insert("goals", {
      recordId,
      words,
      pillar,
      status: "active",
      version: 1,
    });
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
