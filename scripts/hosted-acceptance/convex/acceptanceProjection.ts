import { v, type Infer } from "convex/values";

const names = [
  "eligibleReminders",
  "postponeReminder",
  "readWeek",
  "readProgress",
  "draftActivities",
  "readAnswers",
  "saveAnswers",
  "readReview",
  "saveReview",
  "readReflections",
  "saveReflection",
  "declineSubstitution",
  "offer",
] as const;
export const projectedStep = v.object({
  ordinal: v.number(),
  phase: v.optional(v.union(v.literal("initial"), v.literal("continuation"))),
  responseId: v.union(v.string(), v.null()),
  finish: v.union(
    v.literal("stop"),
    v.literal("tool-calls"),
    v.literal("other"),
  ),
  tools: v.array(
    v.object({
      name: v.union(
        v.literal("unknown"),
        ...names.map((name) => v.literal(name)),
      ),
      code: v.union(v.literal("ok"), v.literal("error"), v.literal("missing")),
      week: v.optional(v.string()),
      dates: v.array(v.string()),
      progress: v.optional(
        v.object({
          start: v.string(),
          end: v.string(),
          includePlanAdherence: v.boolean(),
        }),
      ),
    }),
  ),
});
export type ProjectedStep = Infer<typeof projectedStep>;
export type ProgressRange = NonNullable<
  ProjectedStep["tools"][number]["progress"]
>;

type Call = { toolName: string; toolCallId: string };
type Step = {
  stepNumber: number;
  response: { id: string; body?: unknown };
  finishReason: string;
  toolCalls: readonly (Call & { input: unknown })[];
  toolResults: readonly (Call & { output: unknown })[];
};
function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}
function isDate(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function progressRange(input: Record<string, unknown>): ProgressRange | null {
  const { start, end, includePlanAdherence } = input;
  if (
    !isDate(start) ||
    !isDate(end) ||
    (includePlanAdherence !== undefined &&
      typeof includePlanAdherence !== "boolean")
  )
    return null;
  return { start, end, includePlanAdherence: includePlanAdherence ?? false };
}
export function projectStep(
  step: Step,
  phase: ProjectedStep["phase"] = "initial",
): ProjectedStep {
  const id = fields(step.response.body).id;
  const paired =
    step.toolCalls.length === step.toolResults.length &&
    new Set(step.toolCalls.map((call) => call.toolCallId)).size ===
      step.toolCalls.length;
  return {
    ordinal: step.stepNumber + 1,
    phase,
    responseId:
      typeof id === "string" &&
      /^[A-Za-z0-9._:-]{1,256}$/.test(id) &&
      id === step.response.id
        ? id
        : null,
    finish:
      paired &&
      (step.finishReason === "stop" || step.finishReason === "tool-calls")
        ? step.finishReason
        : "other",
    tools: step.toolCalls.map((call) => {
      const results = step.toolResults.filter(
        (result) =>
          result.toolCallId === call.toolCallId &&
          result.toolName === call.toolName,
      );
      const input = fields(call.input);
      const name = names.find((name) => name === call.toolName) ?? "unknown";
      const code =
        !paired || results.length !== 1 || results[0].output === undefined
          ? "missing"
          : "error" in fields(results[0].output)
            ? "error"
            : "ok";
      if (name === "readProgress") {
        const progress = progressRange(input);
        return { name, code, dates: [], ...(progress && { progress }) };
      }
      const change = fields(input.change);
      const week = input.week ?? change.week;
      const activities = input.activities ?? change.activities;
      const dates = [
        input,
        change.activity,
        change.patch,
        ...(Array.isArray(activities) ? activities : []),
      ]
        .map((activity) => fields(activity).date)
        .filter(isDate);
      return {
        name,
        code,
        ...(typeof week === "string" && /^\d{4}-W\d{2}$/.test(week)
          ? { week }
          : {}),
        dates,
      };
    }),
  };
}
