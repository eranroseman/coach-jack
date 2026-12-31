import type { Doc } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import type { ActivityId } from "./activities";
import type { PlannedId } from "./domain/outcomes";
import type { RecordId } from "./records";

export type Link = Doc<"activityLinks">;
export type Match = {
  plannedId: PlannedId;
  version: number;
  decision: Link["decision"];
};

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
