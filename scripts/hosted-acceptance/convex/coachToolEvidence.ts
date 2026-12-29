import type { StepResult, ToolSet } from "ai";

type Status = "ok" | "unavailable" | "no_result";

export const coachToolEvidence = {
  onTurn(
    sequence: number,
    steps: readonly Pick<StepResult<ToolSet>, "toolCalls" | "toolResults">[],
    toolNames: readonly string[],
  ): void {
    const resultStatuses = new Map<string, Status>();
    for (const step of steps) {
      for (const { toolCallId, output } of step.toolResults) {
        const unavailable =
          typeof output === "object" &&
          output !== null &&
          "error" in output &&
          output.error === "OPERATION_UNAVAILABLE";
        resultStatuses.set(toolCallId, unavailable ? "unavailable" : "ok");
      }
    }

    const calls = steps.flatMap((step, stepIndex) =>
      step.toolCalls.map(({ toolCallId, toolName }) => ({
        stepIndex,
        name: toolNames.includes(toolName) ? toolName : "unknown",
        status: resultStatuses.get(toolCallId) ?? "no_result",
      })),
    );
    console.log(
      `COACH_ACCEPTANCE_TOOLS ${JSON.stringify({ sequence, calls })}`,
    );
  },
};
