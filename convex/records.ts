import { Temporal } from "@js-temporal/polyfill";
import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  env,
  internalMutation,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { requirePilot } from "./pilot";
import { modelSelection } from "./schema";

export type ChatPermission = "off" | "on" | "review-required";
export type RecordId = Id<"records">;
export type ModelSelection = Infer<typeof modelSelection>;

export function requestedModel(): ModelSelection {
  return {
    model: env.COACH_MODEL?.trim() || "openai/gpt-6-luna",
    providers: ["amazon-bedrock", "azure", "google-vertex"],
  };
}

export function sameSelection(a: ModelSelection, b: ModelSelection) {
  const left = new Set(a.providers);
  const right = new Set(b.providers);
  return (
    a.model === b.model &&
    left.size === right.size &&
    [...left].every((p) => right.has(p))
  );
}

function confirmSelection(shown: ModelSelection) {
  const current = requestedModel();
  if (!sameSelection(shown, current)) throw new ConvexError("CONSENT_REQUIRED");
  return current;
}

export function acceptedVersion(
  record: Doc<"records"> | null,
  selection = requestedModel(),
) {
  const agreed = record?.consent;
  return agreed && sameSelection(agreed.selection, selection)
    ? agreed.version
    : null;
}

export function requireConsent(
  record: Doc<"records">,
  version: number | undefined,
): ModelSelection {
  const selection = requestedModel();
  if (acceptedVersion(record, selection) !== version)
    throw new ConvexError("CONSENT_REQUIRED");
  return selection;
}

type RecordChange =
  | { kind: "lifestyleReview"; ratings: number }
  | { kind: "ratingChanged"; ratings: 0 | -1 }
  | { kind: "goalCreated" }
  | { kind: "focusChanged" | "goalChanged"; focusId: Id<"goals"> | null }
  | { kind: "activityLogged" | "activityCorrected" | "activityRemoved" }
  | { kind: "profile"; delta: number; correction: boolean }
  | { kind: "coachingFact"; added: boolean }
  | { kind: "reflectionRemoved" }
  | { kind: "proposalOffered" | "substitutionDecision" }
  | {
      kind: "proposalClosed" | "planChanged";
      goals?: number;
      routines?: number;
      weeklyPlans?: number;
      plannedActivities?: number;
    }
  | { kind: "preferences" | "postponement" | "consent" };

// The writer has already compared the saved facts. Keep counters and the
// revision in its transaction, including one entry number per new activity.
export async function recordChanged(
  ctx: MutationCtx,
  record: Doc<"records">,
  change: RecordChange,
) {
  const revision = record.revision + 1;
  const patch: Partial<Doc<"records">> = { revision };
  switch (change.kind) {
    case "lifestyleReview":
      patch.lifestyleReviewCount = (record.lifestyleReviewCount ?? 0) + 1;
      patch.ratingCount = (record.ratingCount ?? 0) + change.ratings;
      break;
    case "ratingChanged":
      patch.contextVersion = record.contextVersion + 1;
      patch.ratingCount = (record.ratingCount ?? 0) + change.ratings;
      break;
    case "goalCreated":
      patch.goalCount = (record.goalCount ?? 0) + 1;
      break;
    case "goalChanged":
    case "focusChanged":
      patch.focusId = change.focusId;
      break;
    case "activityLogged":
    case "activityRemoved":
      patch.completedActivityCount = Math.max(
        0,
        (record.completedActivityCount ?? 0) +
          (change.kind === "activityLogged" ? 1 : -1),
      );
      break;
    case "profile":
      patch.profileVersion = (record.profileVersion ?? 0) + 1;
      patch.coachingFactCount = (record.coachingFactCount ?? 0) + change.delta;
      if (change.correction) patch.contextVersion = record.contextVersion + 1;
      break;
    case "coachingFact":
      if (change.added)
        patch.coachingFactCount = (record.coachingFactCount ?? 0) + 1;
      break;
    case "reflectionRemoved":
      patch.coachingFactCount = Math.max(
        0,
        (record.coachingFactCount ?? 0) - 1,
      );
      break;
    case "proposalOffered":
      patch.proposalCount = (record.proposalCount ?? 0) + 1;
      break;
    case "planChanged":
    case "proposalClosed":
      if (change.goals)
        patch.goalCount = (record.goalCount ?? 0) + change.goals;
      if (change.routines)
        patch.routineCount = (record.routineCount ?? 0) + change.routines;
      if (change.weeklyPlans)
        patch.weeklyPlanCount =
          (record.weeklyPlanCount ?? 0) + change.weeklyPlans;
      if (change.plannedActivities) {
        patch.plannedActivityCount = Math.max(
          0,
          (record.plannedActivityCount ?? 0) + change.plannedActivities,
        );
      }
      break;
  }
  await ctx.db.patch("records", record._id, patch);
  return revision;
}

function recordsByState(
  ctx: QueryCtx | MutationCtx,
  accountId: Id<"users">,
  state: Doc<"records">["state"],
) {
  return ctx.db
    .query("records")
    .withIndex("by_account_state", (q) =>
      q.eq("accountId", accountId).eq("state", state),
    );
}

export async function requireActiveRecord(
  ctx: QueryCtx | MutationCtx,
  expectedRecordId?: RecordId,
  mismatchError:
    | "ACTIVE_RECORD_REQUIRED"
    | "STALE_RECORD" = "ACTIVE_RECORD_REQUIRED",
) {
  const { accountId } = await requirePilot(ctx);
  const record = await recordsByState(ctx, accountId, "active").unique();
  if (
    !record ||
    (expectedRecordId !== undefined && record._id !== expectedRecordId)
  ) {
    throw new ConvexError(mismatchError);
  }
  return record;
}

export const current = query({
  args: {},
  returns: v.object({
    record: v.nullable(
      v.object({
        recordId: v.id("records"),
        timeZone: v.string(),
        contextVersion: v.number(),
      }),
    ),
    selection: modelSelection,
    chatPermission: v.union(
      v.literal("off"),
      v.literal("on"),
      v.literal("review-required"),
    ),
    consentVersion: v.nullable(v.number()),
  }),
  handler: async (ctx) => {
    const { accountId } = await requirePilot(ctx);
    const record = await recordsByState(ctx, accountId, "active").unique();
    const selection = requestedModel();
    const consentVersion = acceptedVersion(record, selection);
    const chatPermission: ChatPermission = !record?.consent
      ? "off"
      : consentVersion === null
        ? "review-required"
        : "on";
    return {
      record: record
        ? {
            recordId: record._id,
            timeZone: record.timeZone,
            contextVersion: record.contextVersion,
          }
        : null,
      selection,
      chatPermission,
      consentVersion,
    };
  },
});

export const renewConsent = mutation({
  args: { recordId: v.id("records"), selection: modelSelection },
  returns: v.null(),
  handler: async (ctx, { recordId, selection }) => {
    const record = await requireActiveRecord(ctx, recordId);
    const current = confirmSelection(selection);
    if (acceptedVersion(record, current) !== null) return;
    await ctx.db.patch("records", recordId, {
      consent: {
        selection: current,
        version: (record.consent?.version ?? 0) + 1,
      },
    });
    await recordChanged(ctx, record, { kind: "consent" });
  },
});

export function validateTimeZone(timeZone: string) {
  let confirmedTimeZone: string;
  try {
    confirmedTimeZone = Temporal.Instant.fromEpochMilliseconds(
      0,
    ).toZonedDateTimeISO(timeZone.trim()).timeZoneId;
  } catch {
    throw new ConvexError("INVALID_TIME_ZONE");
  }
  if (confirmedTimeZone.startsWith("+") || confirmedTimeZone.startsWith("-")) {
    throw new ConvexError("INVALID_TIME_ZONE");
  }
  return confirmedTimeZone;
}

export const start = mutation({
  // Older clients include the selection. Only renewConsent can grant chat access.
  args: { timeZone: v.string(), selection: v.optional(modelSelection) },
  returns: v.id("records"),
  handler: async (ctx, { timeZone }): Promise<RecordId> => {
    const { accountId } = await requirePilot(ctx);
    const existing = await recordsByState(ctx, accountId, "active").unique();
    if (existing) return existing._id;

    return await ctx.db.insert("records", {
      accountId,
      state: "active",
      revision: 0,
      contextVersion: 0,
      timeZone: validateTimeZone(timeZone),
      focusId: null,
    });
  },
});

function recordChildren(ctx: MutationCtx, recordId: RecordId) {
  return [
    ctx.db
      .query("ratings")
      .withIndex("by_record_review_pillar", (q) => q.eq("recordId", recordId)),
    ctx.db
      .query("lifestyleReviews")
      .withIndex("by_record_date", (q) => q.eq("recordId", recordId)),
    ctx.db
      .query("goals")
      .withIndex("by_record", (q) => q.eq("recordId", recordId)),
    ctx.db
      .query("activities")
      .withIndex("by_record_week_date", (q) => q.eq("recordId", recordId)),
    ctx.db
      .query("activityReceipts")
      .withIndex("by_record_submission", (q) => q.eq("recordId", recordId)),
    ctx.db
      .query("reminderSlots")
      .withIndex("by_record_slot", (q) => q.eq("recordId", recordId)),
    ctx.db
      .query("reminderDeliveries")
      .withIndex("by_record", (q) => q.eq("recordId", recordId)),
    ctx.db
      .query("profiles")
      .withIndex("by_record", (q) => q.eq("recordId", recordId)),
    ctx.db
      .query("reviews")
      .withIndex("by_record_week", (q) => q.eq("recordId", recordId)),
    ctx.db
      .query("reflections")
      .withIndex("by_record_date", (q) => q.eq("recordId", recordId)),
    ctx.db
      .query("coachTurns")
      .withIndex("by_turn", (q) => q.eq("recordId", recordId)),
    ctx.db
      .query("proposals")
      .withIndex("by_record", (q) => q.eq("recordId", recordId)),
    ctx.db
      .query("routines")
      .withIndex("by_record_due", (q) => q.eq("recordId", recordId)),
    ctx.db
      .query("weeklyPlans")
      .withIndex("by_record_week", (q) => q.eq("recordId", recordId)),
    ctx.db
      .query("plannedActivities")
      .withIndex("by_record_original_week", (q) => q.eq("recordId", recordId)),
    ctx.db
      .query("planRevisions")
      .withIndex("by_record_planned_version", (q) =>
        q.eq("recordId", recordId),
      ),
    ctx.db
      .query("activityLinks")
      .withIndex("by_record_planned", (q) => q.eq("recordId", recordId)),
    ctx.db
      .query("declinedSubstitutions")
      .withIndex("by_record_planned_activity", (q) =>
        q.eq("recordId", recordId),
      ),
    ctx.db
      .query("weekVersions")
      .withIndex("by_record_week", (q) => q.eq("recordId", recordId)),
  ];
}

export const previewDeletion = query({
  args: { recordId: v.id("records") },
  returns: v.object({
    recordId: v.id("records"),
    revision: v.number(),
    counts: v.record(v.string(), v.number()),
  }),
  handler: async (ctx, { recordId }) => {
    const record = await requireActiveRecord(ctx, recordId);
    return {
      recordId,
      revision: record.revision,
      counts: {
        records: 1,
        ...(record.lifestyleReviewCount
          ? { lifestyleReviews: record.lifestyleReviewCount }
          : {}),
        ...(record.ratingCount ? { ratings: record.ratingCount } : {}),
        activities: record.completedActivityCount ?? 0,
        ...(record.goalCount ? { goals: record.goalCount } : {}),
        ...(record.coachingFactCount
          ? { coachingFacts: record.coachingFactCount }
          : {}),
        ...(record.proposalCount ? { proposals: record.proposalCount } : {}),
        ...(record.routineCount ? { routines: record.routineCount } : {}),
        ...(record.weeklyPlanCount
          ? { weeklyPlans: record.weeklyPlanCount }
          : {}),
        ...(record.plannedActivityCount
          ? { plannedActivities: record.plannedActivityCount }
          : {}),
      },
    };
  },
});

export const confirmDeletion = mutation({
  args: { recordId: v.id("records"), revision: v.number() },
  returns: v.union(v.literal("deleting"), v.literal("stale")),
  handler: async (
    ctx,
    { recordId, revision },
  ): Promise<"deleting" | "stale"> => {
    const record = await requireActiveRecord(ctx, recordId);
    if (record.revision !== revision) return "stale";

    await ctx.db.patch("records", recordId, { state: "deleting" });
    await ctx.scheduler.runAfter(0, internal.records.purge, { recordId });
    return "deleting";
  },
});

export const deletionStatus = query({
  args: {},
  returns: v.union(v.null(), v.literal("deleting")),
  handler: async (ctx) => {
    const { accountId } = await requirePilot(ctx);
    const pending = await recordsByState(ctx, accountId, "deleting").first();
    return pending ? ("deleting" as const) : null;
  },
});

export const purge = internalMutation({
  args: { recordId: v.id("records") },
  returns: v.null(),
  handler: async (ctx, { recordId }) => {
    const record = await ctx.db.get("records", recordId);
    if (record?.state !== "deleting") return;

    // Drain one child table per transaction. Four documents of up to 1 MiB
    // leave room for the reads and deletes within Convex's 16 MiB limits.
    for (const children of recordChildren(ctx, recordId)) {
      const batch = await children.take(4);
      if (batch.length === 0) continue;
      for (const child of batch) await ctx.db.delete(child._id);
      await ctx.scheduler.runAfter(0, internal.records.purge, { recordId });
      return;
    }
    await ctx.db.delete("records", recordId);
  },
});
