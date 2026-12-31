import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { weekOf } from "./domain/calendar";

const fixtureEmail = "hosted-legacy-decline@example.test";
const fixtureIds = {
  recordId: v.id("records"),
  accountId: v.id("users"),
};

export const seedLegacyDecline = internalMutation({
  args: {},
  returns: v.object(fixtureIds),
  handler: async (ctx) => {
    const accountId = await ctx.db.insert("users", {
      verifiedEmail: fixtureEmail,
    });
    const recordId = await ctx.db.insert("records", {
      accountId,
      state: "active",
      revision: 3,
      contextVersion: 0,
      timeZone: "America/Chicago",
      completedActivityCount: 1,
      weeklyPlanCount: 1,
      plannedActivityCount: 1,
      proposalCount: 1,
    });
    const planned = {
      type: "Walk",
      date: "2026-12-11",
      pillar: "movement" as const,
      goalIds: [],
      times: 1,
      criteria: {
        kind: "minutes" as const,
        minutes: 30,
        intensity: "moderate",
      },
      schedule: "After lunch",
    };
    const week = weekOf(planned.date);
    const planId = await ctx.db.insert("weeklyPlans", { recordId, week });
    const plannedId = await ctx.db.insert("plannedActivities", {
      recordId,
      planId,
      original: planned,
      effective: planned,
      originalWeek: week,
      effectiveWeek: week,
      state: "active",
      version: 1,
    });
    const activityId = await ctx.db.insert("activities", {
      recordId,
      pillar: "movement",
      week: weekOf("2026-12-12"),
      type: "Dance",
      date: "2026-12-12",
      minutes: 25,
      version: 1,
      entryNumber: 2,
    });
    const version = 2;
    await ctx.db.insert("weekVersions", { recordId, week, version });
    const turn = {
      recordId,
      conversationId: "hosted-legacy-decline",
      turnId: "declined-substitution",
    };
    // Preserve the storage shape from before declined substitutions had their own table.
    const proposalId = await ctx.db.insert("proposals", {
      ...turn,
      state: "declined",
      reason: "Dance as a substitute for the planned Walk",
      change: {
        kind: "linkActivity",
        basis: "substitution",
        plannedId,
        activityId,
      },
      versions: [{ week, version }],
    });
    await ctx.db.insert("coachTurns", {
      ...turn,
      current: true,
      contextVersion: 0,
      state: "complete",
      proposalId,
    });
    return { recordId, accountId };
  },
});

export const cleanupLegacyDecline = internalMutation({
  args: fixtureIds,
  returns: v.boolean(),
  handler: async (ctx, { accountId, recordId }) => {
    const [account, record] = await Promise.all([
      ctx.db.get("users", accountId),
      ctx.db.get("records", recordId),
    ]);
    if (!account && !record) return true;
    if (
      account?.verifiedEmail !== fixtureEmail ||
      (record && record.accountId !== accountId)
    ) {
      throw new ConvexError("LEGACY_DECLINE_FIXTURE_MISMATCH");
    }
    if (!record) {
      await ctx.db.delete("users", accountId);
      return true;
    }
    if (record.state === "active") {
      await ctx.db.patch("records", recordId, { state: "deleting" });
      await ctx.scheduler.runAfter(0, internal.records.purge, { recordId });
    }
    return false;
  },
});
