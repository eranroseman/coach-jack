import { ConvexError, v, type Infer } from "convex/values";
import type { ActivityDraft, ActivityId } from "../activities";
import type { Id } from "../_generated/dataModel";
import type { linkDecision } from "../schema";
import { plannedFields } from "../schema";
import type { Criteria, Report } from "./actions";
import { validateLocalDate, weekOf } from "./calendar";

export const plannedDraftValidator = v.object(plannedFields);
export type PlannedDraft = Infer<typeof plannedDraftValidator>;
export type PlannedId = Id<"plannedActivities">;
export type OutcomeLink = { activityId: ActivityId } & Infer<
  typeof linkDecision
>;
export type CompletedFacts = ActivityDraft & { id: ActivityId };
export type Outcome = {
  status: "fulfilled" | "partial" | "skipped" | "unknown";
  reason?: "no_link" | "untimed_attempt" | "missing_reps" | "incompatible_link";
  activityId?: ActivityId;
};

export function validatePlannedDraft(draft: PlannedDraft): PlannedDraft {
  const { type, pillar, times, criteria, date, localTime, fallback } = draft;
  function valid(target: Criteria) {
    if (target.kind === "done") return true;
    if (target.kind === "strength")
      return (
        pillar === "movement" &&
        positiveInteger(target.sets) &&
        positiveInteger(target.reps)
      );
    return (
      positiveInteger(target.minutes) &&
      (target.intensity === undefined ||
        (pillar === "movement" && !!target.intensity.trim()))
    );
  }
  if (
    !type.trim() ||
    !positiveInteger(times) ||
    !valid(criteria) ||
    (times > 1 && date !== null)
  ) {
    throw new ConvexError("INVALID_PLANNED_ACTIVITY");
  }
  if (
    localTime !== undefined &&
    !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(localTime)
  ) {
    throw new ConvexError("INVALID_LOCAL_TIME");
  }
  if (
    fallback &&
    (!fallback.condition.trim() ||
      !fallback.type.trim() ||
      !valid(fallback.criteria))
  ) {
    throw new ConvexError("INVALID_FALLBACK");
  }
  if (date !== null) validateLocalDate(date);
  return draft;
}

function positiveInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

function comparisonValue(value: string) {
  return value.trim().toLowerCase();
}

export function sameActivityType(a: string, b: string): boolean {
  return comparisonValue(a) === comparisonValue(b);
}

export function substitutionFingerprint(
  activity: CompletedFacts,
  target: PlannedDraft,
): string {
  const { criteria } = target;
  return JSON.stringify([
    target.pillar,
    comparisonValue(target.type),
    criteria.kind,
    criteria.kind === "minutes"
      ? [criteria.minutes, comparisonValue(criteria.intensity ?? "")]
      : criteria.kind === "strength"
        ? [criteria.sets, criteria.reps]
        : null,
    activity.id,
    activity.pillar,
    activity.date ?? activity.week,
    activity.repsBySet,
    comparisonValue(activity.type),
    activity.minutes,
    activity.intensity === undefined
      ? null
      : comparisonValue(activity.intensity),
    activity.start ?? null,
  ]);
}

export function assessCriteria(
  goal: Criteria,
  actual: Report,
): Outcome["status"] {
  // The caller has confirmed both the occurrence and its match.
  if (goal.kind === "done") return "fulfilled";

  if (goal.kind === "minutes") {
    if (!positiveInteger(goal.minutes))
      throw new ConvexError("INVALID_CRITERIA");
    if (actual.minutes === null || actual.minutes === undefined)
      return "unknown";

    const matchingIntensity =
      goal.intensity === undefined ||
      actual.intensity === undefined ||
      comparisonValue(actual.intensity) === comparisonValue(goal.intensity);
    return matchingIntensity && actual.minutes >= goal.minutes
      ? "fulfilled"
      : "partial";
  }

  if (!positiveInteger(goal.sets) || !positiveInteger(goal.reps)) {
    throw new ConvexError("INVALID_CRITERIA");
  }
  if (actual.repsBySet === undefined) return "unknown";

  let qualifyingSets = 0;
  let unknownSets = 0;
  for (const reps of actual.repsBySet) {
    if (reps === null) {
      unknownSets++;
    } else {
      if (!Number.isSafeInteger(reps) || reps < 0) {
        throw new ConvexError("INVALID_REPORTED_REPS");
      }
      if (reps >= goal.reps) qualifyingSets++;
    }
  }
  if (qualifyingSets >= goal.sets) return "fulfilled";
  if (qualifyingSets + unknownSets >= goal.sets) return "unknown";
  return "partial";
}

export function assessOutcome(
  planned: PlannedDraft & { state?: "active" | "skipped" },
  link: OutcomeLink | null | undefined,
  completed: CompletedFacts | null | undefined,
): Outcome {
  if (planned.state === "skipped") return { status: "skipped" };
  if (!link || !completed) return { status: "unknown", reason: "no_link" };

  const activityId = link.activityId;
  const incompatible: Outcome = {
    status: "unknown",
    reason: "incompatible_link",
    activityId,
  };
  if (completed.id !== activityId) return incompatible;
  if (planned.repeat?.kind === "experiment") {
    const { through } = planned.repeat;
    // A week-only report gives no evidence of which day it happened.
    if (
      completed.date === null
        ? completed.week > weekOf(through)
        : completed.date > through
    )
      return incompatible;
  }
  if (link.basis === "shared") {
    return planned.pillar !== "movement" &&
      planned.criteria.kind === "done" &&
      link.targetPillar === planned.pillar &&
      sameActivityType(link.targetType, planned.type) &&
      link.pillar === completed.pillar &&
      sameActivityType(link.type, completed.type) &&
      link.week ===
        (completed.date === null ? completed.week : weekOf(completed.date))
      ? { status: "fulfilled", activityId }
      : incompatible;
  }
  if (link.basis === "substitution") {
    return link.fingerprint === substitutionFingerprint(completed, planned)
      ? { status: "fulfilled", activityId }
      : incompatible;
  }

  const target = link.basis === "fallback" ? planned.fallback : planned;
  if (
    completed.pillar !== planned.pillar ||
    !target ||
    !sameActivityType(completed.type, target.type)
  )
    return incompatible;
  if (
    link.basis === "fallback" &&
    link.condition !== planned.fallback?.condition
  )
    return incompatible;
  const status = assessCriteria(target.criteria, completed);
  if (status === "unknown") {
    const reason =
      target.criteria.kind === "strength" ? "missing_reps" : "untimed_attempt";
    return { status, reason, activityId };
  }
  return { status, activityId };
}

export function needsFollowUp(outcome: Outcome): boolean {
  return outcome.reason === "no_link" || outcome.reason === "incompatible_link";
}

export function aggregateOutcomes(
  times: number,
  skipped: boolean,
  attempts: Outcome[],
): { outcome: Outcome; fulfilledCount: number } {
  if (skipped) return { outcome: { status: "skipped" }, fulfilledCount: 0 };
  const fulfilledCount = attempts.filter(
    (item) => item.status === "fulfilled",
  ).length;
  const outcome: Outcome = { status: "unknown" };
  if (fulfilledCount >= times) outcome.status = "fulfilled";
  else if (
    fulfilledCount > 0 ||
    attempts.some((item) => item.status === "partial")
  )
    outcome.status = "partial";
  else {
    // A compatible attempt settles the reminder even if a different entry was corrected.
    const compatible = attempts.find(
      ({ reason }) => reason === "untimed_attempt" || reason === "missing_reps",
    );
    outcome.reason = compatible?.reason ?? attempts[0]?.reason ?? "no_link";
  }
  if (attempts.length === 1) outcome.activityId = attempts[0].activityId;
  return { outcome, fulfilledCount };
}
