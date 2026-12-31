import { internal } from "./_generated/api";
import { expectTurn } from "./acceptanceEvidence";
import { projectStep } from "./acceptanceProjection";
import type { CoachEvidence } from "./coachEvidenceTypes";
import { coachToolEvidence as pilotToolEvidence } from "./pilotToolEvidence";

export const coachToolEvidence: CoachEvidence = {
  onGatewayStart: pilotToolEvidence.onGatewayStart,
  onGatewayFailure: pilotToolEvidence.onGatewayFailure,
  onOperationFailure: pilotToolEvidence.onOperationFailure,
  onTurn: pilotToolEvidence.onTurn,
  onReserve: expectTurn,
  captureOptions(ctx, turn, phase) {
    return {
      include: { responseBody: true },
      async onStepEnd(step) {
        await ctx.runMutation(internal.acceptanceEvidence.capture, {
          ...turn,
          step: projectStep(step, phase),
        });
      },
    };
  },
};
