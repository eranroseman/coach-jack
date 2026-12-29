import { v, type Infer } from "convex/values";

const names = [
  "eligibleReminders",
  "postponeReminder",
  "readWeek",
  "saveActivities",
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
    }),
  ),
});
export type ProjectedStep = Infer<typeof projectedStep>;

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
export function projectStep(step: Step): ProjectedStep {
  const id = fields(step.response.body).id;
  const paired =
    step.toolCalls.length === step.toolResults.length &&
    new Set(step.toolCalls.map((call) => call.toolCallId)).size ===
      step.toolCalls.length;
  return {
    ordinal: step.stepNumber + 1,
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
        .filter(
          (date): date is string =>
            typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date),
        );
      return {
        name: names.find((name) => name === call.toolName) ?? "unknown",
        code:
          !paired || results.length !== 1 || results[0].output === undefined
            ? "missing"
            : "error" in fields(results[0].output)
              ? "error"
              : "ok",
        ...(typeof week === "string" && /^\d{4}-W\d{2}$/.test(week)
          ? { week }
          : {}),
        dates,
      };
    }),
  };
}
