import type { CoachEvidence } from "./coachEvidenceTypes";

type Status =
  | "ok"
  | "unavailable"
  | "invalid_continuation"
  | "invalid_call"
  | "error"
  | "no_result";

function resultStatus(output: unknown): Status {
  if (typeof output !== "object" || output === null || !("error" in output))
    return "ok";
  switch (output.error) {
    case "OPERATION_UNAVAILABLE":
      return "unavailable";
    case "INVALID_CONTINUATION":
      return "invalid_continuation";
    default:
      return "error";
  }
}

export const coachToolEvidence: CoachEvidence = {
  onGatewayFailure(sequence, phase, status) {
    if (!Number.isInteger(status) || status < 400 || status > 599) return;
    console.log(
      `COACH_ACCEPTANCE_GATEWAY_FAILURE ${JSON.stringify({ sequence, phase, status })}`,
    );
  },
  onTurn(sequence, steps, toolNames) {
    const resultStatuses = new Map<string, Status>();
    for (const step of steps) {
      for (const { toolCallId, output } of step.toolResults) {
        resultStatuses.set(toolCallId, resultStatus(output));
      }
    }

    const calls = steps.flatMap((step, stepIndex) =>
      step.toolCalls.map(({ toolCallId, toolName, invalid }) => ({
        stepIndex,
        name: toolNames.includes(toolName) ? toolName : "unknown",
        status: invalid
          ? "invalid_call"
          : (resultStatuses.get(toolCallId) ?? "no_result"),
      })),
    );
    console.log(
      `COACH_ACCEPTANCE_TOOLS ${JSON.stringify({ sequence, calls })}`,
    );
  },
};
