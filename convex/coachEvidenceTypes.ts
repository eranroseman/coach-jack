import type { GenerateTextStepEndEvent, StepResult, ToolSet } from "ai";
import type { Id } from "./_generated/dataModel";
import type { ActionCtx, MutationCtx } from "./_generated/server";
import type { Turn } from "./turnAccess";

export type EvidencePhase = "initial" | "continuation";
export type CoachEvidence = {
  onGatewayStart?(sequence: number, phase: EvidencePhase): () => void;
  onGatewayFailure?(
    sequence: number,
    phase: EvidencePhase,
    status: number,
  ): void;
  onOperationFailure?(result: object, data: unknown): void;
  onTurn?(
    sequence: number,
    steps: readonly Pick<StepResult<ToolSet>, "toolCalls" | "toolResults">[],
    toolNames: readonly string[],
  ): void;
  onReserve?(
    ctx: MutationCtx,
    accountId: Id<"users">,
    turn: Turn,
    revisionId?: Id<"coachPromptRevisions">,
  ): Promise<void>;
  captureOptions?(
    ctx: ActionCtx,
    turn: Turn,
    phase?: EvidencePhase,
  ): {
    include: { responseBody: true };
    onStepEnd(step: GenerateTextStepEndEvent): Promise<void>;
  };
};
