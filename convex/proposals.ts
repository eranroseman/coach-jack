import { ConvexError, convexToJson, v, type Infer } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import {
  internalMutation,
  mutation,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { currentDecline, rememberDecline } from "./planDeclines";
import { recordChanged, requireActiveRecord, type RecordId } from "./records";
import { closedState, planChange, turnFields } from "./schema";
import { findTurn, running } from "./turnAccess";
import { bumpWeeks, weekVersion } from "./weekly";
import {
  prepare,
  applyPrepared,
  proposalReviewLine,
  type Prepared,
  type PlanChange,
} from "./planChanges";
export type { PlanChange } from "./planChanges";
type Proposal = Doc<"proposals">;
export const proposalValidator = v.object({
  id: v.id("proposals"),
  reason: v.string(),
  change: planChange,
  goalNames: v.optional(v.record(v.string(), v.string())),
  context: v.optional(v.array(v.string())),
  review: v.optional(v.array(proposalReviewLine)),
  state: v.union(v.literal("pending"), closedState),
});
export type ProposalView = Infer<typeof proposalValidator>;
export type ProposalReceipt = {
  proposalId: Proposal["_id"];
  state: Infer<typeof closedState>;
};

function reviewFields({ review, goalNames }: Prepared) {
  // Keep the original string context for clients that have yet to reload.
  const context = review.map(
    ({ label, day, clockTime, startDescription, details }) =>
      [
        label,
        "date" in day ? day.date : day.week,
        clockTime ?? startDescription,
        ...details,
      ]
        .filter(Boolean)
        .join(" · "),
  );
  return {
    ...(goalNames && Object.keys(goalNames).length && { goalNames }),
    context,
    ...(review.length > 0 && { review }),
  };
}

const changedProposalErrors = new Set([
  "STALE_SUBSTITUTION_DECLINE",
  "INVALID_ACTIVITY",
  "GOAL_UNAVAILABLE",
  "INVALID_PLANNED_ACTIVITY",
  "PLAN_EXISTS",
  "PLAN_REQUIRED",
  "STALE_ACTIVITY_LINK",
  "SKIPPED_ACTIVITY",
  "ACTIVITY_ALREADY_LINKED",
  "INVALID_FALLBACK",
  "INCOMPATIBLE_LINK",
  "INVALID_UNSKIP",
]);

async function assess(
  ctx: QueryCtx,
  recordId: RecordId,
  change: PlanChange,
  versions?: Proposal["versions"],
): Promise<Prepared | "refused" | "changed"> {
  if (
    change.kind === "linkActivity" &&
    (await currentDecline(ctx, recordId, change))
  )
    return "refused";
  if (versions) {
    const matches = await Promise.all(
      versions.map(
        async ({ week, version }) =>
          ((await weekVersion(ctx, recordId, week))?.version ?? 0) === version,
      ),
    );
    if (!matches.every(Boolean)) return "changed";
  }
  try {
    return await prepare(ctx, recordId, change);
  } catch (error) {
    if (
      versions &&
      error instanceof ConvexError &&
      typeof error.data === "string" &&
      changedProposalErrors.has(error.data)
    )
      return "changed";
    throw error;
  }
}

async function view(
  ctx: QueryCtx,
  { _id, reason, change, state, versions, recordId }: Proposal,
): Promise<ProposalView> {
  const card = { id: _id, reason, change };
  if (state !== "pending") return { ...card, state, context: [] };
  const assessment = await assess(ctx, recordId, change, versions);
  if (typeof assessment === "string")
    return { ...card, state: "stale", context: [] };
  return { ...card, state, ...reviewFields(assessment) };
}

async function storedPendingProposal(ctx: QueryCtx, turn: Doc<"coachTurns">) {
  const proposal =
    turn.proposalId && (await ctx.db.get("proposals", turn.proposalId));
  if (
    proposal?.state === "pending" &&
    proposal.recordId === turn.recordId &&
    proposal.conversationId === turn.conversationId &&
    proposal.turnId === turn.turnId
  ) {
    return proposal;
  }
}

export async function pendingProposal(
  ctx: QueryCtx,
  turn: Doc<"coachTurns">,
): Promise<ProposalView | undefined> {
  const proposal = await storedPendingProposal(ctx, turn);
  if (proposal) return view(ctx, proposal);
}

async function close(
  ctx: MutationCtx,
  record: Doc<"records">,
  proposalId: Proposal["_id"],
  state: ProposalReceipt["state"],
  counts: Awaited<ReturnType<Prepared["apply"]>> = {},
) {
  await ctx.db.patch("proposals", proposalId, { state });
  await recordChanged(ctx, record, { kind: "proposalClosed", ...counts });
  return { proposalId, state };
}

export async function retire(
  ctx: MutationCtx,
  record: Doc<"records">,
  turn: Doc<"coachTurns">,
) {
  const pending = await storedPendingProposal(ctx, turn);
  if (pending) await close(ctx, record, pending._id, "retired");
}

export const offer = internalMutation({
  args: { ...turnFields, reason: v.string(), change: planChange },
  returns: proposalValidator,
  handler: async (
    ctx,
    { reason, change: requestedChange, ...turn },
  ): Promise<ProposalView> => {
    const { record, current } = await running(ctx, turn);
    if (!reason.trim()) throw new ConvexError("REASON_REQUIRED");
    if (current.proposalId) {
      const previous = await ctx.db.get("proposals", current.proposalId);
      const change =
        requestedChange.kind === "linkActivity" &&
        requestedChange.basis === "fallback" &&
        requestedChange.condition === undefined &&
        previous?.change.kind === "linkActivity"
          ? { ...requestedChange, condition: previous.change.condition }
          : requestedChange;
      if (
        !previous ||
        previous.reason !== reason ||
        JSON.stringify(convexToJson(previous.change)) !==
          JSON.stringify(convexToJson(change))
      ) {
        throw new ConvexError("TURN_ALREADY_OFFERED");
      }
      return view(ctx, previous);
    }
    const assessment = await assess(ctx, record._id, requestedChange);
    if (assessment === "refused")
      throw new ConvexError("SUBSTITUTION_DECLINED");
    if (assessment === "changed")
      throw new Error("New proposal has no saved versions");
    const { change, weeks } = assessment;
    const versions = await Promise.all(
      [...weeks].map(async (week) => ({
        week,
        version: (await weekVersion(ctx, record._id, week))?.version ?? 0,
      })),
    );
    const id = await ctx.db.insert("proposals", {
      ...turn,
      reason,
      change,
      versions,
      state: "pending",
    });
    await ctx.db.patch("coachTurns", current._id, { proposalId: id });
    await recordChanged(ctx, record, { kind: "proposalOffered" });
    return {
      id,
      reason,
      ...reviewFields(assessment),
      change,
      state: "pending",
    };
  },
});

export const respond = mutation({
  args: {
    recordId: v.id("records"),
    proposalId: v.id("proposals"),
    decision: v.union(v.literal("accept"), v.literal("decline")),
    reviewedKind: v.optional(
      v.union(
        v.literal("unskipActivity"),
        v.literal("unlinkActivity"),
        v.literal("reconsiderSubstitution"),
      ),
    ),
  },
  returns: v.object({ proposalId: v.id("proposals"), state: closedState }),
  handler: async (
    ctx,
    { recordId, proposalId, decision, reviewedKind },
  ): Promise<ProposalReceipt> => {
    const record = await requireActiveRecord(ctx, recordId);
    const proposal = await ctx.db.get("proposals", proposalId);
    if (proposal?.recordId !== recordId)
      throw new ConvexError("INVALID_PROPOSAL");
    if (proposal.state !== "pending")
      return { proposalId, state: proposal.state };

    const turn = await findTurn(ctx, proposal);
    if (!turn?.current || turn.proposalId !== proposalId)
      return close(ctx, record, proposalId, "retired");
    const { change } = proposal;
    if (
      decision === "accept" &&
      (change.kind === "unskipActivity" ||
        change.kind === "unlinkActivity" ||
        change.kind === "reconsiderSubstitution") &&
      reviewedKind !== change.kind
    ) {
      throw new ConvexError("PROPOSAL_REVIEW_REQUIRED");
    }
    const assessment = await assess(ctx, recordId, change, proposal.versions);
    if (assessment === "refused")
      return close(ctx, record, proposalId, "stale");
    if (assessment === "changed")
      return close(
        ctx,
        record,
        proposalId,
        decision === "decline" ? "declined" : "stale",
      );
    if (decision === "decline") {
      if (change.kind === "linkActivity" && change.basis === "substitution") {
        await rememberDecline(ctx, recordId, change, turn._id);
      } else if (change.kind === "reconsiderSubstitution") {
        const result = await rememberDecline(ctx, recordId, change, turn._id);
        // A fresh decision still invalidates competing cards if the stored refusal stays as-is.
        if (result !== "declined")
          await bumpWeeks(ctx, recordId, assessment.weeks);
      }
      return close(ctx, record, proposalId, "declined");
    }
    const counts = await applyPrepared(ctx, recordId, assessment);
    return close(ctx, record, proposalId, "applied", counts);
  },
});
