import { z } from "zod";
import type { CoachEvidence } from "./coachEvidenceTypes";

// Keep the category out of gateway results and correlate by object identity.
const failureCategory = z.enum([
  "MATCH_CHANGED",
  "INVALID_ACTIVITY",
  "INVALID_PLANNED_ACTIVITY",
  "INCOMPATIBLE_LINK",
  "STALE_ACTIVITY_LINK",
  "STALE_SUBSTITUTION_DECLINE",
  "SUBSTITUTION_DECLINED",
]);
const failures = new WeakMap<object, z.infer<typeof failureCategory>>();

type Status =
  | z.infer<typeof failureCategory>
  | "ok"
  | "unavailable"
  | "ambiguous_activity_date"
  | "invalid_continuation"
  | "invalid_call"
  | "error"
  | "no_result";

function resultStatus(output: unknown): Status {
  if (typeof output !== "object" || output === null || !("error" in output))
    return "ok";
  switch (output.error) {
    case "OPERATION_UNAVAILABLE":
      return failures.get(output) ?? "unavailable";
    case "AMBIGUOUS_ACTIVITY_DATE":
      return "ambiguous_activity_date";
    case "INVALID_CONTINUATION":
      return "invalid_continuation";
    default:
      return "error";
  }
}

// Only the first validation failure's known field and JSON type may leave
// the staged deployment. The SDK error contains the entire tool input.
const activityField = z.enum([
  "type",
  "date",
  "minutes",
  "plannedId",
  "start",
  "intensity",
  "notes",
]);
function draftIssue(error: unknown, input: unknown) {
  const cause = error instanceof Error ? error.cause : undefined;
  const failure = cause instanceof Error ? cause.cause : undefined;
  const [root, index, key] =
    failure instanceof z.ZodError ? (failure.issues[0]?.path ?? []) : [];
  let field = "input";
  let value = input;
  if (typeof input === "object" && input !== null) {
    if (root === "reads") {
      field = "reads";
      value = "reads" in input ? input.reads : undefined;
    } else if (root === "activities") {
      field = "activities";
      value = "activities" in input ? input.activities : undefined;
      const known = activityField.safeParse(key).data;
      if (known && Array.isArray(value) && typeof index === "number") {
        field = known;
        value = value[index]?.[known];
      }
    }
  }
  const kind =
    value === undefined
      ? "missing"
      : value === null
        ? "null"
        : Array.isArray(value)
          ? "array"
          : typeof value;
  return { field, kind };
}

export const coachToolEvidence: CoachEvidence = {
  onGatewayStart(sequence, phase) {
    const start = performance.now();
    return () => {
      const durationMs = Math.round(performance.now() - start);
      console.log(
        `COACH_ACCEPTANCE_GATEWAY_TIMING ${JSON.stringify({ sequence, phase, durationMs })}`,
      );
    };
  },
  onGatewayFailure(sequence, phase, status) {
    if (!Number.isInteger(status) || status < 400 || status > 599) return;
    console.log(
      `COACH_ACCEPTANCE_GATEWAY_FAILURE ${JSON.stringify({ sequence, phase, status })}`,
    );
  },
  onOperationFailure(result, data) {
    const code =
      typeof data === "object" && data !== null && "code" in data
        ? data.code
        : data;
    const category = failureCategory.safeParse(code).data;
    if (category) failures.set(result, category);
  },
  onTurn(sequence, steps, toolNames) {
    const resultStatuses = new Map<string, Status>();
    for (const step of steps) {
      for (const { toolCallId, output } of step.toolResults) {
        resultStatuses.set(toolCallId, resultStatus(output));
      }
    }

    const calls = steps.flatMap((step, stepIndex) =>
      step.toolCalls.map(({ toolCallId, toolName, invalid, error, input }) => ({
        stepIndex,
        name: toolNames.includes(toolName) ? toolName : "unknown",
        status: invalid
          ? "invalid_call"
          : (resultStatuses.get(toolCallId) ?? "no_result"),
        ...(invalid && toolName === "draftActivities"
          ? { draftIssue: draftIssue(error, input) }
          : {}),
      })),
    );
    console.log(
      `COACH_ACCEPTANCE_TOOLS ${JSON.stringify({ sequence, calls })}`,
    );
  },
};
