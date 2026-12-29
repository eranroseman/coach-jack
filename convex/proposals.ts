import { recomputeDue } from "./reminderSchedule";
import { ConvexError, convexToJson, v, type Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalMutation,
  mutation,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { weekBounds, weekOf } from "./domain/calendar";
import {
  assessOutcome,
  substitutionFingerprint,
  validatePlannedDraft,
} from "./domain/outcomes";
import {
  currentDecline,
  declinesForPlan,
  rememberDecline,
} from "./planDeclines";
import { recordChanged, requireActiveRecord, type RecordId } from "./records";
import { closedState, planChange, turnFields } from "./schema";
import { findTurn, running } from "./turnAccess";
import {
  bumpWeeks,
  completedLink,
  entryLabel,
  plannedLink,
  weekVersion,
} from "./weekly";

export type PlanChange = Infer<typeof planChange>;

type Proposal = Doc<"proposals">;
const proposalReviewLine = v.object({
  label: v.string(),
  day: v.union(v.object({ date: v.string() }), v.object({ week: v.string() })),
  clockTime: v.optional(v.string()),
  startDescription: v.optional(v.string()),
  details: v.array(v.string()),
});
type ProposalReviewLine = Infer<typeof proposalReviewLine>;
export const proposalValidator = v.object({
  id: v.id("proposals"),
  reason: v.string(),
  change: planChange,
  context: v.optional(v.array(v.string())),
  review: v.optional(v.array(proposalReviewLine)),
  state: v.union(v.literal("pending"), closedState),
});
export type ProposalView = Infer<typeof proposalValidator>;
export type ProposalReceipt = {
  proposalId: Proposal["_id"];
  state: Infer<typeof closedState>;
};

async function requireCompleted(
  ctx: QueryCtx,
  recordId: RecordId,
  id: Id<"activities">,
) {
  const activity = await ctx.db.get("activities", id);
  if (activity?.recordId !== recordId)
    throw new ConvexError("INVALID_ACTIVITY");
  return activity;
}

function completedReview(
  prefix: "Currently linked to" | "Completed ·",
  activity: Doc<"activities">,
): ProposalReviewLine {
  const { type, date, start, intensity, minutes } = activity;
  const isClockTime = start && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(start);
  return {
    label: `${prefix} ${entryLabel(activity)}`,
    day: { date },
    clockTime: isClockTime ? start : undefined,
    startDescription: isClockTime ? undefined : start,
    details: [
      type,
      intensity,
      minutes === null ? "duration unknown" : `${minutes} min`,
    ].filter((part): part is string => Boolean(part)),
  };
}

function plannedReview(planned: Doc<"plannedActivities">): ProposalReviewLine {
  const { type, date, minutes, intensity, localTime, schedule, fallback } =
    planned.effective;
  return {
    label: "Planned",
    day: date === null ? { week: planned.effectiveWeek } : { date },
    clockTime: localTime,
    details: [
      type,
      `${minutes} min`,
      intensity,
      schedule,
      fallback &&
        `If ${fallback.condition}, ${fallback.type} for ${fallback.minutes} min`,
      planned.state === "skipped" && "skipped",
    ].filter((part): part is string => Boolean(part)),
  };
}

function reviewFields(review: ProposalReviewLine[]) {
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
  return { context, ...(review.length > 0 && { review }) };
}

// Resolve all dependencies in one place for both review and confirmation.
// Only a successful confirmation invokes the returned write.
async function prepare(
  ctx: MutationCtx,
  record: Doc<"records">,
  change: PlanChange,
) {
  const recordId = record._id;
  const review: ProposalReviewLine[] = [];
  const weeks = new Set<string>();
  if (change.kind === "createWeek" || change.kind === "addActivity") {
    const { week } = change;
    weekBounds(week);
    weeks.add(week);
    const existing = await ctx.db
      .query("weeklyPlans")
      .withIndex("by_record_week", (q) =>
        q.eq("recordId", recordId).eq("week", week),
      )
      .unique();
    if (change.kind === "createWeek" && existing)
      throw new ConvexError("PLAN_EXISTS");
    if (change.kind === "addActivity" && !existing)
      throw new ConvexError("PLAN_REQUIRED");
    const activities =
      change.kind === "createWeek" ? change.activities : [change.activity];
    for (const activity of activities) {
      validatePlannedDraft(activity);
      if (activity.date !== null && weekOf(activity.date) !== week)
        throw new ConvexError("WRONG_WEEK");
    }
    return {
      change,
      review,
      weeks,
      apply: async () => {
        const planId =
          existing?._id ??
          (await ctx.db.insert("weeklyPlans", { recordId, week }));
        for (const activity of activities) {
          await ctx.db.insert("plannedActivities", {
            recordId,
            planId,
            original: activity,
            originalWeek: week,
            effective: activity,
            effectiveWeek: week,
            state: "active",
            version: 1,
          });
        }
        return {
          weeklyPlans: existing ? 0 : 1,
          plannedActivities: activities.length,
        };
      },
    };
  }

  const { plannedId } = change;
  const planned = await ctx.db.get("plannedActivities", plannedId);
  if (planned?.recordId !== recordId || planned.state === "removed") {
    throw new ConvexError("INVALID_PLANNED_ACTIVITY");
  }
  weeks.add(planned.originalWeek).add(planned.effectiveWeek);
  const { fallback } = planned.effective;
  review.push(plannedReview(planned));
  const prior = await plannedLink(ctx, recordId, plannedId);
  if (prior) {
    const previous = await requireCompleted(ctx, recordId, prior.activityId);
    weeks.add(weekOf(previous.date));
    review.push(completedReview("Currently linked to", previous));
  }

  if (change.kind === "unlinkActivity") {
    if (planned.state !== "active" || prior?.activityId !== change.activityId)
      throw new ConvexError("STALE_ACTIVITY_LINK");
    return {
      change,
      review,
      weeks,
      apply: async () => {
        await ctx.db.delete("activityLinks", prior._id);
        return {};
      },
    };
  }

  if (
    change.kind === "linkActivity" ||
    change.kind === "reconsiderSubstitution"
  ) {
    const { activityId } = change;
    const declineId =
      change.kind === "reconsiderSubstitution" ? change.declineId : undefined;
    if (
      declineId &&
      (await currentDecline(ctx, recordId, change))?._id !== declineId
    )
      throw new ConvexError("STALE_SUBSTITUTION_DECLINE");
    const basis =
      change.kind === "linkActivity" ? change.basis : "substitution";
    const condition =
      change.kind === "linkActivity" ? change.condition : undefined;
    if (planned.state !== "active") throw new ConvexError("SKIPPED_ACTIVITY");
    const activity = await requireCompleted(ctx, recordId, activityId);
    const claimed = await completedLink(ctx, recordId, activityId);
    if (claimed && claimed.plannedId !== plannedId)
      throw new ConvexError("ACTIVITY_ALREADY_LINKED");
    weeks.add(weekOf(activity.date));
    review.push(completedReview("Completed ·", activity));
    const facts = { ...activity, id: activityId };
    let decision: Doc<"activityLinks">["decision"];
    if (basis === "fallback") {
      if (
        !fallback ||
        (condition !== undefined && condition !== fallback.condition) ||
        activity.type.trim().toLowerCase() !==
          fallback.type.trim().toLowerCase()
      ) {
        throw new ConvexError("INVALID_FALLBACK");
      }
      decision = { basis, condition: fallback.condition };
    } else {
      if (condition !== undefined)
        throw new ConvexError("UNEXPECTED_CONDITION");
      decision =
        basis === "attempt"
          ? { basis }
          : { basis, fingerprint: substitutionFingerprint(facts) };
    }
    const outcome = assessOutcome(
      planned.effective,
      { ...decision, activityId },
      facts,
    );
    if (outcome.reason === "incompatible_link")
      throw new ConvexError("INCOMPATIBLE_LINK");
    return {
      change:
        change.kind === "linkActivity" && decision.basis === "fallback"
          ? { ...change, condition: decision.condition }
          : change,
      review,
      weeks,
      apply: async () => {
        if (prior) await ctx.db.delete("activityLinks", prior._id);
        await ctx.db.insert("activityLinks", {
          recordId,
          plannedId,
          activityId,
          decision,
        });
        if (declineId) await ctx.db.delete("declinedSubstitutions", declineId);
        return {};
      },
    };
  }

  if (change.kind === "unskipActivity" && planned.state !== "skipped")
    throw new ConvexError("INVALID_UNSKIP");
  const patch = change.kind === "reviseActivity" ? change.patch : {};
  if (change.kind === "reviseActivity" && !Object.keys(patch).length)
    throw new ConvexError("EMPTY_REVISION");
  const effective =
    change.kind === "unskipActivity"
      ? planned.effective
      : validatePlannedDraft({
          ...planned.effective,
          ...patch,
          localTime:
            patch.localTime === null
              ? undefined
              : (patch.localTime ?? planned.effective.localTime),
          fallback:
            patch.fallback === null
              ? undefined
              : (patch.fallback ?? planned.effective.fallback),
        });
  const effectiveWeek =
    change.kind === "unskipActivity" || effective.date === null
      ? planned.effectiveWeek
      : weekOf(effective.date);
  weeks.add(effectiveWeek);
  const state: Doc<"plannedActivities">["state"] =
    change.kind === "skipActivity"
      ? "skipped"
      : change.kind === "unskipActivity"
        ? "active"
        : change.kind === "removePlannedActivity"
          ? "removed"
          : planned.state;
  const revision = {
    version: planned.version + 1,
    effective,
    effectiveWeek,
    state,
  };
  return {
    change,
    review,
    weeks,
    apply: async () => {
      if (prior && (state !== "active" || change.kind === "unskipActivity"))
        await ctx.db.delete("activityLinks", prior._id);
      await ctx.db.patch("plannedActivities", plannedId, revision);
      await ctx.db.insert("planRevisions", {
        recordId,
        plannedId,
        ...revision,
      });
      if (state === "removed") {
        for await (const decline of declinesForPlan(ctx, recordId, plannedId))
          await ctx.db.delete("declinedSubstitutions", decline._id);
        return { plannedActivities: -1 };
      }
      return {};
    },
  };
}

async function view(
  ctx: QueryCtx,
  { _id, reason, change, state, versions, recordId }: Proposal,
): Promise<ProposalView> {
  const review: ProposalReviewLine[] = [];
  const valid =
    state === "pending" &&
    (
      await Promise.all(
        versions.map(
          async ({ week, version }) =>
            ((await weekVersion(ctx, recordId, week))?.version ?? 0) ===
            version,
        ),
      )
    ).every(Boolean);
  if (valid && change.kind !== "createWeek" && change.kind !== "addActivity") {
    const planned = await ctx.db.get("plannedActivities", change.plannedId);
    if (planned?.recordId === recordId && planned.state !== "removed") {
      review.push(plannedReview(planned));
      const prior = await plannedLink(ctx, recordId, change.plannedId);
      const previous =
        prior && (await ctx.db.get("activities", prior.activityId));
      if (previous?.recordId === recordId)
        review.push(completedReview("Currently linked to", previous));
      if (
        change.kind === "linkActivity" ||
        change.kind === "reconsiderSubstitution"
      ) {
        const completed = await ctx.db.get("activities", change.activityId);
        if (completed?.recordId === recordId)
          review.push(completedReview("Completed ·", completed));
      }
    }
  }
  return { id: _id, reason, ...reviewFields(review), change, state };
}

export async function pendingProposal(ctx: QueryCtx, turn: Doc<"coachTurns">) {
  const proposal =
    turn.proposalId && (await ctx.db.get("proposals", turn.proposalId));
  if (
    proposal?.state === "pending" &&
    proposal.recordId === turn.recordId &&
    proposal.conversationId === turn.conversationId &&
    proposal.turnId === turn.turnId
  ) {
    return view(ctx, proposal);
  }
}

async function close(
  ctx: MutationCtx,
  record: Doc<"records">,
  proposalId: Proposal["_id"],
  state: ProposalReceipt["state"],
  counts: { weeklyPlans?: number; plannedActivities?: number } = {},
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
  const pending = await pendingProposal(ctx, turn);
  if (pending) await close(ctx, record, pending.id, "retired");
}

function ordinarySubstitution(change: PlanChange) {
  if (change.kind === "linkActivity" && change.basis === "substitution")
    return { plannedId: change.plannedId, activityId: change.activityId };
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
    const substitution = ordinarySubstitution(requestedChange);
    if (substitution && (await currentDecline(ctx, record._id, substitution))) {
      throw new ConvexError("SUBSTITUTION_DECLINED");
    }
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
    const { change, review, weeks } = await prepare(
      ctx,
      record,
      requestedChange,
    );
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
    return { id, reason, ...reviewFields(review), change, state: "pending" };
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
    const substitution = ordinarySubstitution(change);
    if (
      decision === "decline" &&
      !substitution &&
      change.kind !== "reconsiderSubstitution"
    )
      return close(ctx, record, proposalId, "declined");
    if (
      decision === "accept" &&
      (change.kind === "unskipActivity" ||
        change.kind === "unlinkActivity" ||
        change.kind === "reconsiderSubstitution") &&
      reviewedKind !== change.kind
    ) {
      throw new ConvexError("PROPOSAL_REVIEW_REQUIRED");
    }
    if (substitution && (await currentDecline(ctx, recordId, substitution)))
      return close(ctx, record, proposalId, "stale");
    for (const { week, version } of proposal.versions) {
      if (
        ((await weekVersion(ctx, recordId, week))?.version ?? 0) !== version
      ) {
        return close(
          ctx,
          record,
          proposalId,
          decision === "decline" ? "declined" : "stale",
        );
      }
    }
    if (decision === "decline" && substitution) {
      await rememberDecline(ctx, recordId, substitution, turn._id);
      return close(ctx, record, proposalId, "declined");
    }
    const { apply, weeks } = await prepare(ctx, record, change).catch(
      (error: unknown) => {
        if (
          error instanceof ConvexError &&
          error.data === "STALE_SUBSTITUTION_DECLINE"
        )
          return { apply: null, weeks: [] };
        throw error;
      },
    );
    if (!apply)
      return close(
        ctx,
        record,
        proposalId,
        decision === "decline" ? "declined" : "stale",
      );
    if (decision === "decline" && change.kind === "reconsiderSubstitution") {
      const result = await rememberDecline(ctx, recordId, change, turn._id);
      // A fresh decision still invalidates competing cards if the stored refusal stays as-is.
      if (result !== "declined") await bumpWeeks(ctx, recordId, weeks);
      return close(ctx, record, proposalId, "declined");
    }
    const counts = await apply();
    await bumpWeeks(ctx, recordId, weeks);
    await recomputeDue(ctx, recordId, Date.now());
    return close(ctx, record, proposalId, "applied", counts);
  },
});
