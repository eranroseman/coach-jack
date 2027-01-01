import { ConvexError, v, type Infer } from "convex/values";
import { mutation, type QueryCtx } from "./_generated/server";
import { forPlan } from "./actionMatches";
import {
  digest,
  findReceipt,
  normalizeActivity,
  receiptValidator,
  saveBatch,
} from "./activities";
import { sameActivityType } from "./domain/outcomes";
import { requireActiveRecord, type RecordId } from "./records";
import { activityInputFields, plannedFields } from "./schema";

/** The plan details the person saw when they logged, possibly days ago and offline. */
const agreement = v.object({
  plannedId: v.id("plannedActivities"),
  type: plannedFields.type,
  pillar: plannedFields.pillar,
  week: v.string(),
  criteria: plannedFields.criteria,
});
type Agreement = Infer<typeof agreement>;

function criteriaKey(criteria: Agreement["criteria"]) {
  return JSON.stringify(Object.entries(criteria).sort());
}

/**
 * Compare the agreement, not its version. Every saved log raises the version,
 * so the second of two offline logs would otherwise lose its match.
 */
async function agreedPlan(
  ctx: QueryCtx,
  recordId: RecordId,
  plan: Agreement,
  activity: ReturnType<typeof normalizeActivity>,
) {
  const row = await ctx.db.get("plannedActivities", plan.plannedId);
  return row?.recordId === recordId &&
    row.state === "active" &&
    row.effectiveWeek === plan.week &&
    row.effectiveWeek === activity.week &&
    row.effective.pillar === plan.pillar &&
    row.effective.pillar === activity.pillar &&
    sameActivityType(row.effective.type, plan.type) &&
    sameActivityType(row.effective.type, activity.type) &&
    criteriaKey(row.effective.criteria) === criteriaKey(plan.criteria)
    ? row
    : null;
}

/** Save a log the phone queued. A changed plan drops the match, never the log. */
export const log = mutation({
  args: {
    recordId: v.id("records"),
    submissionId: v.string(),
    activity: v.object(activityInputFields),
    plan: v.optional(agreement),
    // Done on a follow-up adds nothing if the person already logged the action.
    onlyIfUnlogged: v.optional(v.boolean()),
  },
  returns: v.object({ ...receiptValidator.fields, matched: v.boolean() }),
  handler: async (
    ctx,
    { recordId, submissionId, activity, plan, onlyIfUnlogged },
  ) => {
    await requireActiveRecord(ctx, recordId, "STALE_RECORD");
    if (!submissionId.trim()) throw new ConvexError("INVALID_SUBMISSION_ID");
    const key = `phone:${submissionId}`;
    const normalized = normalizeActivity(activity);
    // Hash what the phone sent, so a retry matches even after the plan changes.
    const sent = await digest([
      normalized,
      plan && { ...plan, criteria: criteriaKey(plan.criteria) },
    ]);
    const receipt = await findReceipt(ctx, recordId, `${key}:0`);
    if (receipt) {
      // A removed entry no longer has a digest.
      if (receipt.status !== "removed" && receipt.digest !== sent)
        throw new ConvexError("SUBMISSION_MISMATCH");
      const { activityId, status, matched = false } = receipt;
      return { activityId, status, matched };
    }

    const row = plan && (await agreedPlan(ctx, recordId, plan, normalized));
    if (plan && onlyIfUnlogged) {
      // Check even if the plan has changed since, or Done would save a duplicate.
      const [link] = await forPlan(ctx, recordId, plan.plannedId);
      if (link)
        return {
          activityId: link.activityId,
          status: "saved" as const,
          matched: true,
        };
    }
    const [saved] = await saveBatch(ctx, recordId, key, [
      {
        ...activity,
        matches: row
          ? [
              {
                plannedId: row._id,
                version: row.version,
                decision: { basis: "attempt" },
              },
            ]
          : [],
      },
    ]);
    const matched = !!row;
    const created = await findReceipt(ctx, recordId, `${key}:0`);
    if (!created) throw new ConvexError("MISSING_RECEIPT");
    await ctx.db.patch("activityReceipts", created._id, {
      digest: sent,
      matched,
    });
    return { ...saved, matched };
  },
});
