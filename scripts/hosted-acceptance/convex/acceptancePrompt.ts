import { internalMutation } from "./_generated/server";
import { activateCoachPrompt, activationFields } from "./coachPrompts";

export const activateCandidate = internalMutation({
  args: activationFields,
  handler: (ctx, args) =>
    activateCoachPrompt(ctx, { ...args, proof: { kind: "candidate" } }),
});
