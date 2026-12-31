import { z } from "zod";

const callSchema = z.object({
  name: z.enum([
    "beginCoachWork",
    "readWeek",
    "offer",
    "readProgress",
    "draftActivities",
    "readGoals",
    "readResource",
    "readAnswers",
    "readReview",
    "readReflections",
    "saveReview",
    "saveAnswers",
    "saveReflection",
    "postponeReminder",
    "eligibleReminders",
    "declineSubstitution",
    "unknown",
  ]),
  stepIndex: z.number().int().min(0).max(5),
  status: z.enum([
    "ok",
    "unavailable",
    "MATCH_CHANGED",
    "INVALID_ACTIVITY",
    "INVALID_PLANNED_ACTIVITY",
    "INCOMPATIBLE_LINK",
    "STALE_ACTIVITY_LINK",
    "STALE_SUBSTITUTION_DECLINE",
    "SUBSTITUTION_DECLINED",
    "ambiguous_activity_date",
    "invalid_continuation",
    "invalid_call",
    "error",
    "no_result",
  ]),
  draftIssue: z
    .object({
      field: z.enum([
        "activities",
        "type",
        "date",
        "minutes",
        "plannedId",
        "start",
        "intensity",
        "notes",
        "reads",
        "input",
      ]),
      kind: z.enum([
        "missing",
        "null",
        "string",
        "number",
        "boolean",
        "array",
        "object",
      ]),
    })
    .optional(),
});

const markerFields = { sequence: z.number().int() };
const phase = z.enum(["initial", "continuation"]);
const gatewayStatus = z.number().int().min(400).max(599);
export const gatewayFailureMarkerSchema = z.object({
  ...markerFields,
  phase,
  status: gatewayStatus,
});
const successfulCall = callSchema.extend({ status: z.literal("ok") });
export const successfulMarkerSchema = z.object({
  ...markerFields,
  calls: z.array(successfulCall),
});
export const activityDateMarkerSchema = z.object({
  ...markerFields,
  calls: z.array(
    z.union([
      successfulCall,
      callSchema.extend({
        name: z.literal("beginCoachWork"),
        status: z.literal("ambiguous_activity_date"),
      }),
    ]),
  ),
});
const diagnosticCalls = z.array(callSchema).max(48);
const markerSchema = z.object({ ...markerFields, calls: diagnosticCalls });

const stage = z.enum([
  "shared-week-review",
  "twelve-week-range",
  "twelve-week-review",
  "twelve-week-partial",
  "plan-decisions-initial",
  "plan-decisions-first-substitution",
  "plan-decisions-second-substitution",
  "plan-decisions-reconsideration",
  "week-match-plan",
  "week-match-selection",
  "week-match-link",
  "week-match-unlink",
  "stale-match-draft",
  "forty-five-minute-plan",
  "forty-five-minute-batch",
  "forty-five-minute-fallback",
  "quick-log-clarify",
  "quick-log-draft",
  "quick-log-advice",
  "quick-log-save-status",
  "quick-log-status-and-new-report",
  "quick-log-status-during-review",
  "quick-log-second-clarification",
  "quick-log-status-during-clarification",
  "quick-log-ambiguous-date",
  "quick-log-explicit-date",
]);
export type DiagnosticStage = z.infer<typeof stage>;

const callsUnavailable = z.enum(["missing", "invalid"]);
export const coachDiagnosticSchema = z.union([
  z.object({
    stage,
    phase,
    calls: z.union([diagnosticCalls, callsUnavailable]),
    gatewayStatus: gatewayStatus.optional(),
  }),
  z.object({
    stage,
    proposal: z.enum([
      "absent",
      "plan",
      "fallback",
      "substitution",
      "reconsideration",
      "attempt",
      "other",
      "unobserved",
    ]),
  }),
]);
export type CoachDiagnostic = z.infer<typeof coachDiagnosticSchema>;

export function diagnosticMarker(events: readonly unknown[], sequence: number) {
  if (events.length === 0) return "missing";
  if (events.length !== 1) return "invalid";
  const marker = markerSchema.safeParse(events[0]);
  if (marker.data?.sequence !== sequence) return "invalid";
  return marker.data.calls;
}
