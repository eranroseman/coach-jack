import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalMutation,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import type { ActivityId } from "./activities";
import { weekOf } from "./domain/calendar";
import type { PlannedId } from "./domain/outcomes";
import { recordChanged, type RecordId } from "./records";
import { turnFields } from "./schema";
import { running } from "./turnAccess";
import { bumpWeeks, plannedLink } from "./weekly";

export type SubstitutionPair = { plannedId: PlannedId; activityId: ActivityId };

export function declinesForPlan(
  ctx: QueryCtx,
  recordId: RecordId,
  plannedId: PlannedId,
) {
  return ctx.db
    .query("declinedSubstitutions")
    .withIndex("by_record_planned_activity", (q) =>
      q.eq("recordId", recordId).eq("plannedId", plannedId),
    );
}

export function declinesForActivity(
  ctx: QueryCtx,
  recordId: RecordId,
  activityId: ActivityId,
) {
  return ctx.db
    .query("declinedSubstitutions")
    .withIndex("by_record_activity", (q) =>
      q.eq("recordId", recordId).eq("activityId", activityId),
    );
}

export function currentDecline(
  ctx: QueryCtx,
  recordId: RecordId,
  { plannedId, activityId }: SubstitutionPair,
): Promise<Doc<"declinedSubstitutions"> | null> {
  return ctx.db
    .query("declinedSubstitutions")
    .withIndex("by_record_planned_activity", (q) =>
      q
        .eq("recordId", recordId)
        .eq("plannedId", plannedId)
        .eq("activityId", activityId),
    )
    .unique();
}

export async function rememberDecline(
  ctx: MutationCtx,
  recordId: RecordId,
  pair: SubstitutionPair,
  sourceTurnId: Id<"coachTurns">,
): Promise<"declined" | "unchanged" | "alreadyLinked"> {
  const { plannedId, activityId } = pair;
  const [planned, activity, linked] = await Promise.all([
    ctx.db.get("plannedActivities", plannedId),
    ctx.db.get("activities", activityId),
    plannedLink(ctx, recordId, plannedId),
  ]);
  if (planned?.recordId !== recordId || planned.state === "removed")
    throw new ConvexError("INVALID_PLANNED_ACTIVITY");
  if (activity?.recordId !== recordId)
    throw new ConvexError("INVALID_ACTIVITY");
  if (linked?.activityId === activityId) return "alreadyLinked";

  const previous = await currentDecline(ctx, recordId, pair);
  if (previous?.sourceTurnId === sourceTurnId) return "unchanged";
  if (previous) {
    const [source, priorSource] = await Promise.all([
      ctx.db.get("coachTurns", sourceTurnId),
      ctx.db.get("coachTurns", previous.sourceTurnId),
    ]);
    // Another tab may have refreshed the pair while an older tool is still running.
    if (
      source &&
      priorSource &&
      source._creationTime < priorSource._creationTime
    )
      return "unchanged";
    await ctx.db.patch("declinedSubstitutions", previous._id, { sourceTurnId });
  } else {
    await ctx.db.insert("declinedSubstitutions", {
      recordId,
      plannedId,
      activityId,
      sourceTurnId,
    });
  }
  await bumpWeeks(ctx, recordId, [
    planned.originalWeek,
    planned.effectiveWeek,
    weekOf(activity.date),
  ]);
  return "declined";
}

export const decline = internalMutation({
  args: {
    ...turnFields,
    plannedId: v.id("plannedActivities"),
    activityId: v.id("activities"),
  },
  returns: v.union(
    v.literal("declined"),
    v.literal("unchanged"),
    v.literal("alreadyLinked"),
  ),
  handler: async (ctx, { plannedId, activityId, ...turn }) => {
    const { record, current } = await running(ctx, turn);
    const result = await rememberDecline(
      ctx,
      record._id,
      { plannedId, activityId },
      current._id,
    );
    if (result === "declined")
      await recordChanged(ctx, record, { kind: "substitutionDecision" });
    return result;
  },
});
