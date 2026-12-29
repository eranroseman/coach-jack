import type { StepResult, ToolSet } from "ai";

// The hosted acceptance runner overlays this module in the disposable app.
export const coachToolEvidence: {
  onTurn?(
    sequence: number,
    steps: readonly Pick<StepResult<ToolSet>, "toolCalls" | "toolResults">[],
    toolNames: readonly string[],
  ): void;
} = {};
