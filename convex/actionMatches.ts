import { ConvexError } from "convex/values";
import { matchFor } from "./domain/weeklyCounts";
import type { Pillar } from "./domain/actions";
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { ActivityId } from "./activities";
import type { PlannedId } from "./domain/outcomes";
import type { RecordId } from "./records";

export type Link = Doc<"activityLinks">;
export type Match = {
  plannedId: PlannedId;
  version: number;
  decision: Link["decision"];
};

// A reviewed match covers both the agreement and the entries counting toward it.
export function advanceMatchVersion(
  ctx: MutationCtx,
  plannedId: PlannedId,
  version: number,
) {
  return ctx.db.patch("plannedActivities", plannedId, { version: version + 1 });
}

export function forPlan(
  ctx: QueryCtx,
  recordId: RecordId,
  id: PlannedId,
): Promise<Link[]> {
  return ctx.db
    .query("activityLinks")
    .withIndex("by_record_planned", (q) =>
      q.eq("recordId", recordId).eq("plannedId", id),
    )
    .collect();
}

export function forEntry(
  ctx: QueryCtx,
  recordId: RecordId,
  id: ActivityId,
): Promise<Link[]> {
  return ctx.db
    .query("activityLinks")
    .withIndex("by_record_activity", (q) =>
      q.eq("recordId", recordId).eq("activityId", id),
    )
    .collect();
}

export function forPair(
  ctx: QueryCtx,
  recordId: RecordId,
  plannedId: PlannedId,
  activityId: ActivityId,
) {
  return ctx.db
    .query("activityLinks")
    .withIndex("by_record_activity", (q) =>
      q
        .eq("recordId", recordId)
        .eq("activityId", activityId)
        .eq("plannedId", plannedId),
    )
    .unique();
}

export async function checkMatches(
  ctx: QueryCtx,
  recordId: RecordId,
  item: { pillar: Pillar; type: string; week: string; matches: Match[] },
  index: number,
) {
  const seen = new Set<PlannedId>();
  const weeks: string[] = [];
  const links = [];
  for (const { plannedId, version, decision } of item.matches) {
    const row = await ctx.db.get("plannedActivities", plannedId);
    const expected =
      row &&
      matchFor(item, { plannedId, version, planned: row.effective })?.decision;
    if (
      seen.has(plannedId) ||
      row?.recordId !== recordId ||
      row.version !== version ||
      row.state !== "active" ||
      row.effectiveWeek !== item.week ||
      !expected ||
      expected.basis !== decision.basis ||
      (expected.basis === "shared" &&
        (decision.basis !== "shared" ||
          decision.type !== expected.type ||
          decision.week !== expected.week ||
          decision.pillar !== expected.pillar ||
          decision.targetPillar !== expected.targetPillar ||
          decision.targetType !== expected.targetType))
    ) {
      throw new ConvexError({ code: "MATCH_CHANGED", index });
    }
    seen.add(plannedId);
    weeks.push(row.originalWeek);
    links.push({ plannedId, decision: expected });
  }
  return { weeks, links };
}
