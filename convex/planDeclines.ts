import { paginationOptsValidator } from "convex/server";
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
import { findTurn, running } from "./turnAccess";
import { bumpWeeks, plannedLink, weekVersion } from "./weekly";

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
    const receipts = current.declineReceipts ?? [];
    if (
      receipts.some(
        (pair) =>
          pair.plannedId === plannedId && pair.activityId === activityId,
      )
    )
      return "unchanged" as const;
    const result = await rememberDecline(
      ctx,
      record._id,
      { plannedId, activityId },
      current._id,
    );
    if (result !== "alreadyLinked")
      await ctx.db.patch("coachTurns", current._id, {
        declineReceipts: [...receipts, { plannedId, activityId }],
      });
    if (result === "declined")
      await recordChanged(ctx, record, { kind: "substitutionDecision" });
    return result;
  },
});

export const backfill = internalMutation({
  args: { paginationOpts: paginationOptsValidator, dryRun: v.boolean() },
  returns: v.object({
    continueCursor: v.string(),
    isDone: v.boolean(),
    eligible: v.number(),
    inserted: v.number(),
  }),
  handler: async (ctx, { paginationOpts: { cursor, numItems }, dryRun }) => {
    const { page, continueCursor, isDone } = await ctx.db
      .query("proposals")
      .order("asc")
      .paginate({ cursor, numItems: Math.min(numItems, 25) });
    const seen = new Set<string>();
    let inserted = 0;

    for (const proposal of page) {
      const { recordId, change, versions } = proposal;
      if (
        proposal.state !== "declined" ||
        change.kind !== "linkActivity" ||
        change.basis !== "substitution"
      )
        continue;

      const { plannedId, activityId } = change;
      const key = `${plannedId}:${activityId}`;
      if (seen.has(key)) continue;

      const [record, planned, activity, linked, previous] = await Promise.all([
        ctx.db.get("records", recordId),
        ctx.db.get("plannedActivities", plannedId),
        ctx.db.get("activities", activityId),
        plannedLink(ctx, recordId, plannedId),
        currentDecline(ctx, recordId, change),
      ]);
      if (
        record?.state !== "active" ||
        planned?.recordId !== recordId ||
        planned.state === "removed" ||
        activity?.recordId !== recordId ||
        linked?.activityId === activityId ||
        previous
      )
        continue;

      const savedWeeks = new Set(versions.map(({ week }) => week));
      if (
        ![
          planned.originalWeek,
          planned.effectiveWeek,
          weekOf(activity.date),
        ].every((week) => savedWeeks.has(week))
      )
        continue;
      const fresh = await Promise.all(
        versions.map(
          async ({ week, version }) =>
            ((await weekVersion(ctx, recordId, week))?.version ?? 0) ===
            version,
        ),
      );
      if (!fresh.every(Boolean)) continue;
      const turn = await findTurn(ctx, proposal);
      if (!turn) continue;

      seen.add(key);
      if (dryRun) continue;
      // Preserve the review versions for other intact historical decisions.
      await ctx.db.insert("declinedSubstitutions", {
        recordId,
        plannedId,
        activityId,
        sourceTurnId: turn._id,
      });
      await recordChanged(ctx, record, { kind: "substitutionDecision" });
      inserted++;
    }

    return { continueCursor, isDone, eligible: seen.size, inserted };
  },
});
