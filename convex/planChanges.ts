import { startRoutine, validateRepeat, type RoutineId } from "./routines";
import { advanceMatchVersion, forPlan, forPair } from "./actionMatches";
import { ConvexError, v, type Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, type MutationCtx, type QueryCtx } from "./_generated/server";
import { insertGoal } from "./goals";
import { actionWeek } from "./activities";
import { weekBounds, weekOf } from "./domain/calendar";
import {
  assessOutcome,
  type PlannedDraft,
  substitutionFingerprint,
  validatePlannedDraft,
} from "./domain/outcomes";
import { currentDecline, declinesForPlan } from "./planDeclines";
import { recordChanged, requireActiveRecord, type RecordId } from "./records";
import { planChange } from "./schema";
import { recomputeDue } from "./reminderSchedule";
import { describeCriteria, type Criteria } from "./domain/actions";
import { bumpWeeks, entryLabel, weekVersion } from "./weekly";

export type PlanChange = Infer<typeof planChange>;

export const proposalReviewLine = v.object({
  label: v.string(),
  day: v.union(v.object({ date: v.string() }), v.object({ week: v.string() })),
  clockTime: v.optional(v.string()),
  startDescription: v.optional(v.string()),
  details: v.array(v.string()),
});
export type ProposalReviewLine = Infer<typeof proposalReviewLine>;

async function requireCompleted(
  ctx: QueryCtx,
  recordId: RecordId,
  id: Id<"activities">,
) {
  const activity = await ctx.db.get("activities", id);
  if (activity?.recordId !== recordId)
    throw new ConvexError("INVALID_ACTIVITY");
  return activity;
}

function completedReview(
  prefix: "Currently linked to" | "Completed ·",
  activity: Doc<"activities">,
): ProposalReviewLine {
  const { type, date, start, intensity, minutes } = activity;
  const isClockTime = start && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(start);
  return {
    label: `${prefix} ${entryLabel(activity)}`,
    day: date === null ? { week: actionWeek(activity) } : { date },
    clockTime: isClockTime ? start : undefined,
    startDescription: isClockTime ? undefined : start,
    details: [
      type,
      activity.pillar,
      activity.repsBySet &&
        `Reps per set ${activity.repsBySet.map((reps) => reps ?? "?").join(", ")}`,
      intensity,
      minutes === null
        ? activity.pillar === "movement"
          ? "duration unknown"
          : undefined
        : `${minutes} min`,
    ].filter((part): part is string => Boolean(part)),
  };
}

function plannedReview(planned: Doc<"plannedActivities">): ProposalReviewLine {
  const {
    type,
    date,
    criteria,
    times,
    pillar,
    hopedFor,
    localTime,
    schedule,
    fallback,
  } = planned.effective;
  return {
    label: "Planned",
    day: date === null ? { week: planned.effectiveWeek } : { date },
    clockTime: localTime,
    details: [
      type,
      pillar,
      describeCriteria(criteria),
      times > 1 && `${times} times`,
      hopedFor,
      schedule,
      fallback &&
        `If ${fallback.condition}, ${fallback.type} · ${describeCriteria(fallback.criteria)}`,
      planned.state === "skipped" && "skipped",
    ].filter((part): part is string => Boolean(part)),
  };
}

export type Prepared = {
  change: PlanChange;
  review: ProposalReviewLine[];
  weeks: Set<string>;
  sourceWeek?: string;
  goalNames?: Record<string, string>;
  moved?: boolean;
  apply: (write: MutationCtx) => Promise<{
    goals?: number;
    routines?: number;
    weeklyPlans?: number;
    plannedActivities?: number;
  }>;
};

// Resolve all dependencies in one place for both review and confirmation.
// Only a successful confirmation invokes the returned write.
export async function prepare(
  ctx: QueryCtx,
  recordId: RecordId,
  change: PlanChange,
): Promise<Prepared> {
  const review: ProposalReviewLine[] = [];
  const weeks = new Set<string>();
  if (change.kind === "createGoal") {
    if (!change.words.trim()) throw new ConvexError("GOAL_WORDS_REQUIRED");
    return {
      change,
      review,
      weeks,
      apply: async (write) => {
        await insertGoal(write, recordId, change);
        return { goals: 1 };
      },
    };
  }
  const goalNames: Record<string, string> = {};
  if (change.kind === "createWeek" || change.kind === "addActivity") {
    const { week } = change;
    weekBounds(week);
    weeks.add(week);
    const existing = await ctx.db
      .query("weeklyPlans")
      .withIndex("by_record_week", (q) =>
        q.eq("recordId", recordId).eq("week", week),
      )
      .unique();
    if (change.kind === "createWeek" && existing)
      throw new ConvexError("PLAN_EXISTS");
    if (change.kind === "addActivity" && !existing)
      throw new ConvexError("PLAN_REQUIRED");
    const activities = (
      change.kind === "createWeek" ? change.activities : [change.activity]
    ).map((item) => normalize(item));
    for (const activity of activities) {
      validateRepeat(activity, week);
      await validateGoals(ctx, recordId, activity, goalNames);
      if (activity.date !== null && weekOf(activity.date) !== week)
        throw new ConvexError("WRONG_WEEK");
    }
    return {
      change,
      review,
      weeks,
      goalNames,
      sourceWeek: week,
      apply: async (write) => {
        const planId =
          existing?._id ??
          (await write.db.insert("weeklyPlans", { recordId, week }));
        let routines = 0;
        for (const activity of activities) {
          const routineId = await startRoutine(write, recordId, activity, week);
          if (routineId) routines++;
          await insertOccurrence(
            write,
            recordId,
            planId,
            week,
            activity,
            routineId,
          );
        }
        return {
          routines,
          weeklyPlans: existing ? 0 : 1,
          plannedActivities: activities.length,
        };
      },
    };
  }

  const { plannedId } = change;
  const planned = await ctx.db.get("plannedActivities", plannedId);
  if (
    planned?.recordId !== recordId ||
    planned.state === "removed" ||
    planned.state === "paused"
  ) {
    throw new ConvexError("INVALID_PLANNED_ACTIVITY");
  }
  weeks.add(planned.originalWeek).add(planned.effectiveWeek);
  const { fallback } = planned.effective;
  const current = plannedReview(planned);
  if (change.kind === "reviseActivity" && change.patch.goalIds) {
    for (const id of planned.effective.goalIds) {
      const goal = await ctx.db.get("goals", id);
      if (goal?.recordId === recordId)
        current.details.push(`Supports ${goal.words}`);
    }
  }
  review.push(current);
  const priorId =
    change.kind === "linkActivity"
      ? change.replaceActivityId
      : change.kind === "unlinkActivity"
        ? change.activityId
        : undefined;
  const links = await forPlan(ctx, recordId, plannedId);
  const prior = links.find((link) => link.activityId === priorId);
  if (priorId && !prior) throw new ConvexError("STALE_ACTIVITY_LINK");
  for (const link of links) {
    if (prior && link !== prior) continue;
    const previous = await requireCompleted(ctx, recordId, link.activityId);
    weeks.add(actionWeek(previous));
    review.push(completedReview("Currently linked to", previous));
  }

  if (change.kind === "unlinkActivity") {
    if (planned.state !== "active" || prior?.activityId !== change.activityId)
      throw new ConvexError("STALE_ACTIVITY_LINK");
    return {
      change,
      review,
      weeks,
      sourceWeek: planned.effectiveWeek,
      apply: async (write) => {
        await write.db.delete("activityLinks", prior._id);
        await advanceMatchVersion(write, plannedId, planned.version);
        return {};
      },
    };
  }

  if (
    change.kind === "linkActivity" ||
    change.kind === "reconsiderSubstitution"
  ) {
    const { activityId } = change;
    if (change.kind === "reconsiderSubstitution") {
      const decline = await currentDecline(ctx, recordId, change);
      if (
        decline?._id !== change.declineId ||
        decline.sourceTurnId !== change.sourceTurnId
      )
        throw new ConvexError("STALE_SUBSTITUTION_DECLINE");
    }
    const basis =
      change.kind === "linkActivity" ? change.basis : "substitution";
    const condition =
      change.kind === "linkActivity" ? change.condition : undefined;
    if (planned.state !== "active") throw new ConvexError("SKIPPED_ACTIVITY");
    const activity = await requireCompleted(ctx, recordId, activityId);
    const claimed = await forPair(ctx, recordId, plannedId, activityId);
    if (claimed && claimed._id !== prior?._id)
      throw new ConvexError("ACTIVITY_ALREADY_LINKED");
    weeks.add(actionWeek(activity));
    review.push(completedReview("Completed ·", activity));
    const facts = { ...activity, id: activityId };
    let decision: Doc<"activityLinks">["decision"];
    if (basis === "fallback") {
      if (
        !fallback ||
        (condition !== undefined && condition !== fallback.condition) ||
        activity.type.trim().toLowerCase() !==
          fallback.type.trim().toLowerCase()
      ) {
        throw new ConvexError("INVALID_FALLBACK");
      }
      decision = { basis, condition: fallback.condition };
    } else {
      if (condition !== undefined)
        throw new ConvexError("UNEXPECTED_CONDITION");
      decision =
        basis === "shared"
          ? {
              basis,
              targetPillar: planned.effective.pillar,
              targetType: planned.effective.type,
              pillar: activity.pillar,
              type: activity.type,
              week: activity.week,
            }
          : basis === "attempt"
            ? { basis }
            : {
                basis,
                fingerprint: substitutionFingerprint(facts, planned.effective),
              };
    }
    const outcome = assessOutcome(
      planned.effective,
      { ...decision, activityId },
      facts,
    );
    if (outcome.reason === "incompatible_link")
      throw new ConvexError("INCOMPATIBLE_LINK");
    return {
      change:
        change.kind === "linkActivity" && decision.basis === "fallback"
          ? { ...change, condition: decision.condition }
          : change,
      review,
      weeks,
      sourceWeek: planned.effectiveWeek,
      apply: async (write) => {
        if (prior) await write.db.delete("activityLinks", prior._id);
        await write.db.insert("activityLinks", {
          recordId,
          plannedId,
          activityId,
          decision,
        });
        await advanceMatchVersion(write, plannedId, planned.version);
        if (change.kind === "reconsiderSubstitution")
          await write.db.delete("declinedSubstitutions", change.declineId);
        return {};
      },
    };
  }

  if (change.kind === "unskipActivity" && planned.state !== "skipped")
    throw new ConvexError("INVALID_UNSKIP");
  const patch = change.kind === "reviseActivity" ? change.patch : {};
  if (change.kind === "reviseActivity" && !Object.keys(patch).length)
    throw new ConvexError("EMPTY_REVISION");
  if (patch.repeat) throw new ConvexError("EDIT_ROUTINE_SEPARATELY");
  const effective =
    change.kind === "reviseActivity"
      ? normalize(
          { ...planned.effective, ...patch, criteria: patch.criteria },
          planned.effective,
        )
      : planned.effective;
  if (change.kind === "reviseActivity")
    await validateGoals(
      ctx,
      recordId,
      effective,
      goalNames,
      planned.effective.goalIds,
    );
  const effectiveWeek =
    change.kind === "unskipActivity" || effective.date === null
      ? planned.effectiveWeek
      : weekOf(effective.date);
  if (change.kind === "reviseActivity")
    validateRepeat(effective, effectiveWeek);
  weeks.add(effectiveWeek);
  const state: Doc<"plannedActivities">["state"] =
    change.kind === "skipActivity"
      ? "skipped"
      : change.kind === "unskipActivity"
        ? "active"
        : change.kind === "removePlannedActivity"
          ? "removed"
          : planned.state;
  const revision = {
    version: planned.version + 1,
    effective,
    effectiveWeek,
    state,
  };
  return {
    change,
    review,
    weeks,
    sourceWeek: planned.effectiveWeek,
    goalNames,
    moved: effectiveWeek !== planned.effectiveWeek,
    apply: async (write) => {
      if (state !== "active" || change.kind === "unskipActivity")
        for (const link of links)
          await write.db.delete("activityLinks", link._id);
      await write.db.patch("plannedActivities", plannedId, revision);
      await write.db.insert("planRevisions", {
        recordId,
        plannedId,
        ...revision,
      });
      if (state === "removed") {
        for await (const decline of declinesForPlan(write, recordId, plannedId))
          await write.db.delete("declinedSubstitutions", decline._id);
        return { plannedActivities: -1 };
      }
      return {};
    },
  };
}

type Patch = Extract<PlanChange, { kind: "reviseActivity" }>["patch"];

function measure(
  input: Pick<Patch, "criteria" | "minutes" | "intensity">,
  prior?: Criteria,
): Criteria {
  const { criteria, minutes, intensity } = input;
  if (minutes === undefined && intensity === undefined) {
    if (criteria) return criteria;
    if (prior) return prior;
    throw new ConvexError("INVALID_PLANNED_ACTIVITY");
  }
  if (criteria) throw new ConvexError("CONFLICTING_MEASURES");
  const timed = prior?.kind === "minutes" ? prior : undefined;
  const duration = minutes ?? timed?.minutes;
  if (duration === undefined) throw new ConvexError("INVALID_PLANNED_ACTIVITY");
  return {
    kind: "minutes",
    minutes: duration,
    intensity: intensity ?? timed?.intensity,
  };
}

function normalize(
  input: Patch & Pick<PlannedDraft, "type" | "date" | "schedule">,
  prior?: PlannedDraft,
): PlannedDraft {
  const {
    type,
    date,
    schedule,
    repeat,
    pillar = "movement",
    goalIds = [],
    times = 1,
    localTime,
    fallback,
    hopedFor,
  } = input;
  return validatePlannedDraft({
    repeat,
    type,
    date,
    schedule,
    pillar,
    goalIds,
    times,
    localTime: localTime ?? undefined,
    hopedFor: hopedFor ?? undefined,
    criteria: measure(input, prior?.criteria),
    fallback: fallback
      ? {
          condition: fallback.condition,
          type: fallback.type,
          criteria: measure(fallback),
        }
      : undefined,
  });
}

export function insertOccurrence(
  ctx: MutationCtx,
  recordId: RecordId,
  planId: Id<"weeklyPlans">,
  week: string,
  activity: PlannedDraft,
  routineId?: RoutineId,
) {
  return ctx.db.insert("plannedActivities", {
    recordId,
    planId,
    routineId,
    original: activity,
    originalWeek: week,
    effective: activity,
    effectiveWeek: week,
    state: "active",
    version: 1,
  });
}

export async function validateGoals(
  ctx: QueryCtx,
  recordId: RecordId,
  { goalIds }: PlannedDraft,
  names?: Record<string, string>,
  previous: PlannedDraft["goalIds"] = [],
) {
  if (new Set(goalIds).size !== goalIds.length)
    throw new ConvexError("GOAL_UNAVAILABLE");
  for (const id of goalIds) {
    const goal = await ctx.db.get("goals", id);
    if (
      goal?.recordId !== recordId ||
      (goal.status !== "active" && !previous.includes(id))
    )
      throw new ConvexError("GOAL_UNAVAILABLE");
    if (names) names[id] = goal.words;
  }
}

export async function applyPrepared(
  ctx: MutationCtx,
  recordId: RecordId,
  prepared: Prepared,
) {
  const counts = await prepared.apply(ctx);
  // A moved action carries its old editor's revision across weeks. Advance
  // the destination past it even when the destination was previously empty.
  if (prepared.change.kind === "createGoal") return counts;
  const previous =
    prepared.moved && prepared.sourceWeek
      ? (await weekVersion(ctx, recordId, prepared.sourceWeek))?.version
      : undefined;
  await bumpWeeks(ctx, recordId, prepared.weeks, previous);
  await recomputeDue(ctx, recordId, Date.now());
  return counts;
}

export const apply = mutation({
  args: { recordId: v.id("records"), change: planChange, revision: v.number() },
  returns: v.null(),
  handler: async (ctx, { recordId, change, revision }) => {
    const record = await requireActiveRecord(ctx, recordId);
    if (
      change.kind === "createGoal" ||
      change.kind === "linkActivity" ||
      change.kind === "unlinkActivity" ||
      change.kind === "reconsiderSubstitution"
    )
      throw new ConvexError("PROPOSAL_REVIEW_REQUIRED");
    const prepared = await prepare(ctx, recordId, change);
    if (!prepared.sourceWeek) throw new ConvexError("PLAN_REQUIRED");
    const source = await weekVersion(ctx, recordId, prepared.sourceWeek);
    if ((source?.version ?? 0) !== revision)
      throw new ConvexError("STALE_PLAN");
    const counts = await applyPrepared(ctx, recordId, prepared);
    await recordChanged(ctx, record, { kind: "planChanged", ...counts });
    return null;
  },
});

export async function pauseAction(
  ctx: MutationCtx,
  row: Doc<"plannedActivities">,
) {
  const revision = {
    state: "paused" as const,
    version: row.version + 1,
    effective: row.effective,
    effectiveWeek: row.effectiveWeek,
  };
  await ctx.db.patch("plannedActivities", row._id, revision);
  await ctx.db.insert("planRevisions", {
    recordId: row.recordId,
    plannedId: row._id,
    ...revision,
  });
}
