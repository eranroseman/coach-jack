import { modelRatings, visibleRatings } from "./lifestyleReviews";
import { coachToolEvidence } from "./coachToolEvidence";
import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import {
  actionWeek,
  checkActivityDate,
  activityReceipt,
  normalizeActivity,
  receiptValidator,
  saveBatch,
  reviewWeeklyCount,
  matchValidator,
  basisValidator,
  choiceValidator,
  reportValidator,
  type CountBasis,
  type ReviewedItem,
  type ActivityDraft,
  type ActivityReceipt,
} from "./activities";
import { currentPromptActivation } from "./coachPrompts";
import { ACTIVITY_RECEIPT_BATCH_SIZE } from "./domain/activityLimits";
import { localDateAt, weekBounds, splitProgressDates } from "./domain/calendar";
import {
  plannedDraftValidator,
  sameActivityType,
  type PlannedId,
  type PlannedDraft,
} from "./domain/outcomes";
import { pendingProposal, proposalValidator, retire } from "./proposals";
import {
  acceptedVersion,
  requireActiveRecord,
  requireConsent,
  sameSelection,
  type RecordId,
} from "./records";
import {
  matchFor,
  type MatchChoice,
  type WeeklyReport,
} from "./domain/weeklyCounts";
import {
  activityInputFields,
  modelSelection,
  reviewVersions,
  turnFields,
  turnState,
} from "./schema";
import {
  findTurn,
  latestTurn,
  reading,
  requireContinuation,
  requireContext,
  requireLatestTurn,
  running,
  type Turn,
} from "./turnAccess";
import {
  coachProgressValidator,
  coachWeekValidator,
  readCoachProgress,
  readCoachWeek,
} from "./weekly";

import { readReviewFacts, reviewFactsValidator } from "./coachingFacts";

const weekArgs = v.object({ week: v.string() });
const pendingRead = v.union(
  v.object({
    name: v.union(v.literal("readWeek"), v.literal("readReview")),
    args: weekArgs,
  }),
  v.object({
    name: v.literal("readProgress"),
    args: v.object({
      start: v.string(),
      end: v.string(),
      includePlanAdherence: v.optional(v.boolean()),
    }),
  }),
);
export type PendingRead = Infer<typeof pendingRead>;
export const COACH_STEP_LIMIT = 6;

function validateReads(reads: PendingRead[]) {
  // One step per lookup, plus a final step for the answer.
  if (reads.length >= COACH_STEP_LIMIT)
    throw new ConvexError("INVALID_CONTINUATION");
  for (const read of reads) {
    if (read.name === "readProgress")
      splitProgressDates(read.args.start, read.args.end);
    else weekBounds(read.args.week);
  }
}

const scope = {
  reads: v.array(pendingRead),
  messages: v.array(
    v.object({
      role: v.union(v.literal("user"), v.literal("assistant")),
      content: v.string(),
    }),
  ),
};
export const continuationFields = { ...turnFields, ...scope };
const continuationValidator = v.object(continuationFields);
export type Continuation = Infer<typeof continuationValidator>;

export async function continuationDigest({
  reads,
  messages,
}: Pick<Continuation, "reads" | "messages">) {
  if (
    !reads.length ||
    messages.at(-1)?.role !== "user" ||
    !messages.at(-1)?.content.trim()
  )
    throw new ConvexError("INVALID_CONTINUATION");
  const ordered = reads.map((read) =>
    read.name === "readProgress"
      ? [
          read.name,
          read.args.start,
          read.args.end,
          read.args.includePlanAdherence ?? null,
        ]
      : [read.name, read.args.week],
  );
  const bytes = new TextEncoder().encode(
    JSON.stringify([ordered, messages.map((m) => [m.role, m.content])]),
  );
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

async function boundContinuation(ctx: QueryCtx, args: Continuation) {
  const { current, selection } = await requireContinuation(ctx, args);
  if ((await continuationDigest(args)) !== current.continuationDigest)
    throw new ConvexError("INVALID_CONTINUATION");
  return { current, selection, today: current.reservationDate! };
}

export const continuationAccess = internalQuery({
  args: continuationFields,
  returns: v.object({
    ratings: modelRatings,
    selection: modelSelection,
    storageId: v.id("_storage"),
    today: v.string(),
    sequence: v.number(),
  }),
  handler: async (ctx, args) => {
    const { current, selection, today } = await boundContinuation(ctx, args);
    const revision = await ctx.db.get(
      "coachPromptRevisions",
      current.promptRevisionId!,
    );
    if (!revision?.storageId) throw new ConvexError("TURN_CLOSED");
    return {
      selection,
      today,
      storageId: revision.storageId,
      sequence: current.sequence!,
      ratings: await visibleRatings(ctx, args),
    };
  },
});

export const continuationRead = internalQuery({
  args: { ...continuationFields, index: v.number() },
  returns: v.union(
    reviewFactsValidator,
    coachProgressValidator,
    coachWeekValidator,
  ),
  handler: async (ctx, { index, ...args }) => {
    const { today } = await boundContinuation(ctx, args);
    const read = args.reads[index];
    if (!Number.isSafeInteger(index) || !read)
      throw new ConvexError("INVALID_CONTINUATION");
    if (read.name === "readProgress")
      return readCoachProgress(ctx, args.recordId, read.args, today);
    if (read.name === "readReview")
      return readReviewFacts(ctx, args.recordId, read.args.week, today);
    return readCoachWeek(ctx, args.recordId, read.args.week, today);
  },
});

// Only the action reply carries the ID. A receipt arriving first, or a lost
// reply, must not give older chat context access to a newer review version.
function reviewSnapshot(
  current: Doc<"coachTurns">,
  versions: Record<string, number>,
) {
  const previous = current.reviewSnapshot;
  if (
    previous &&
    Object.entries(versions).every(
      ([week, version]) => previous.versions[week] === version,
    )
  )
    return previous;
  return {
    id: crypto.randomUUID(),
    versions: { ...previous?.versions, ...versions },
  };
}

export const rememberContinuedReviews = internalMutation({
  args: { ...continuationFields, versions: reviewVersions },
  returns: v.string(),
  handler: async (ctx, { versions, ...args }) => {
    const { current } = await boundContinuation(ctx, args);
    const updated = reviewSnapshot(current, versions);
    await ctx.db.patch("coachTurns", current._id, { reviewSnapshot: updated });
    return updated.id;
  },
});

type DraftRow = ActivityDraft & {
  matches?: ReviewedItem["matches"];
  match?: { plannedId: PlannedId; version: number };
};
export type ReviewBatch = Turn & {
  activities: ReviewedItem[];
  basis?: CountBasis;
};

const reviewedFields = {
  ...activityInputFields,
  matches: v.optional(v.array(matchValidator)),
  match: v.optional(
    v.object({
      plannedId: v.id("plannedActivities"),
      version: v.number(),
    }),
  ),
};
export const draftValidator = v.object({
  basis: v.optional(basisValidator),
  choices: v.optional(
    v.array(choiceValidator.extend({ week: v.optional(v.string()) })),
  ),
  report: v.optional(reportValidator),
  activities: v.array(
    v.object({ ...reviewedFields, planned: v.optional(plannedDraftValidator) }),
  ),
  reads: v.array(pendingRead),
});
export type ActivityLogDraft = {
  basis?: CountBasis;
  choices?: (MatchChoice & { week?: string })[];
  report?: WeeklyReport;
  activities: (DraftRow & { planned?: PlannedDraft })[];
  reads: PendingRead[];
};

const receipts = v.array(receiptValidator);
const snapshot = {
  receipts,
  proposal: v.optional(proposalValidator),
  preservesReview: v.optional(v.literal(true)),
};

function reviewTurn(ctx: QueryCtx, { recordId, conversationId }: Turn) {
  return ctx.db
    .query("coachTurns")
    .withIndex("by_current", (q) =>
      q
        .eq("recordId", recordId)
        .eq("conversationId", conversationId)
        .eq("current", true),
    )
    .unique();
}

async function retireReview(
  ctx: MutationCtx,
  record: Doc<"records">,
  previous: Doc<"coachTurns">,
) {
  await ctx.db.patch("coachTurns", previous._id, {
    current: false,
    factOffer: undefined,
    reviewSnapshot: undefined,
    continuationDigest: undefined,
    declineReceipts: undefined,
    state: previous.state === "running" ? "failed" : previous.state,
  });
  await retire(ctx, record, previous);
}

async function recover(
  ctx: QueryCtx,
  turn: Doc<"coachTurns">,
  submissionIds?: string[],
): Promise<ActivityReceipt[]> {
  return Promise.all(
    (turn.activityIds ?? []).map(async (activityId, index) => {
      const row = await activityReceipt(ctx, turn.recordId, activityId);
      if (!row) throw new ConvexError("MISSING_RECEIPT");
      if (submissionIds && row.submissionId !== submissionIds[index])
        throw new ConvexError("SUBMISSION_MISMATCH");
      return { activityId, status: row.status };
    }),
  );
}

async function result(ctx: QueryCtx, turn: Doc<"coachTurns">) {
  const terminal = turn.state === "complete" || turn.state === "failed";
  const proposal =
    turn.current && terminal && (await pendingProposal(ctx, turn));
  const existing = turn.readOnly && (await reviewTurn(ctx, turn));
  return {
    receipts: await recover(ctx, turn),
    ...(proposal ? { proposal } : {}),
    ...(existing &&
    (existing.draftOffered || existing.proposalId || existing.factOffer)
      ? { preservesReview: true as const }
      : {}),
  };
}

export const receipt = query({
  args: turnFields,
  returns: v.union(
    v.null(),
    v.object({
      state: turnState,
      failureRecovery: v.optional(
        v.union(v.literal("readOnly"), v.literal("possibleWrites")),
      ),
      ...snapshot,
    }),
  ),
  handler: async (ctx, turn) => {
    const record = await requireActiveRecord(ctx, turn.recordId);
    const row = await findTurn(ctx, turn);
    if (!row?.state) return null;
    // A read-only question can be latest while an older review stays current.
    const eligible =
      row.state === "failed" &&
      row.contextVersion === record.contextVersion &&
      row.consentVersion === acceptedVersion(record) &&
      (await latestTurn(ctx, turn))?._id === row._id;
    return {
      state: row.state,
      ...(await result(ctx, row)),
      ...(eligible && {
        failureRecovery:
          row.readOnly === true
            ? ("readOnly" as const)
            : ("possibleWrites" as const),
      }),
    };
  },
});

export const historicalRemovals = query({
  args: { recordId: v.id("records"), activityIds: v.array(v.id("activities")) },
  returns: v.array(v.id("activities")),
  handler: async (ctx, { recordId, activityIds }) => {
    await requireActiveRecord(ctx, recordId);
    if (activityIds.length > ACTIVITY_RECEIPT_BATCH_SIZE)
      throw new ConvexError("TOO_MANY_ACTIVITY_RECEIPTS");
    const rows = await Promise.all(
      [...new Set(activityIds)].map((id) => activityReceipt(ctx, recordId, id)),
    );
    return rows.flatMap((row) =>
      row?.status === "removed" ? [row.activityId] : [],
    );
  },
});

export const reserve = internalMutation({
  args: {
    ...turnFields,
    consentVersion: v.number(),
    contextVersion: v.optional(v.number()),
    sequence: v.number(),
    reviewSnapshotId: v.optional(v.string()),
  },
  returns: v.union(
    v.object({
      today: v.string(),
      profileVersion: v.number(),
      selection: modelSelection,
      reviewVersions: v.optional(reviewVersions),
      answersActivityDate: v.optional(v.literal(true)),
      prompt: v.union(
        v.null(),
        v.object({
          revisionId: v.id("coachPromptRevisions"),
          storageId: v.union(v.id("_storage"), v.null()),
        }),
      ),
    }),
    v.object({ state: turnState, result: v.object(snapshot) }),
  ),
  handler: async (
    ctx,
    { consentVersion, contextVersion = 0, sequence, reviewSnapshotId, ...turn },
  ) => {
    const { recordId, conversationId, turnId } = turn;
    const record = await requireActiveRecord(ctx, recordId);
    if (
      !conversationId.trim() ||
      !turnId.trim() ||
      !Number.isSafeInteger(sequence) ||
      sequence < 1
    ) {
      throw new ConvexError("INVALID_TURN");
    }
    const previous = await latestTurn(ctx, turn);
    const seen = await findTurn(ctx, turn);
    if (seen) {
      if (previous?._id !== seen._id || (!seen.current && !seen.readOnly))
        throw new ConvexError("STALE_TURN");
      if (!seen.state) throw new ConvexError("TURN_CLOSED");
      return { state: seen.state, result: await result(ctx, seen) };
    }

    requireContext(record, contextVersion);
    const selection = requireConsent(record, consentVersion);
    // A stopped request can reach the server after a later message in the tab.
    if (sequence <= (previous?.sequence ?? 0))
      throw new ConvexError("STALE_TURN");
    const review = previous?.current ? previous : await reviewTurn(ctx, turn);
    const activation = await currentPromptActivation(ctx);
    const prompt =
      activation && sameSelection(activation.selection, selection)
        ? {
            revisionId: activation.revisionId,
            storageId:
              (await ctx.db.get("coachPromptRevisions", activation.revisionId))
                ?.storageId ?? null,
          }
        : null;
    await coachToolEvidence.onReserve?.(
      ctx,
      record.accountId,
      turn,
      prompt?.revisionId,
    );
    const today = localDateAt(Date.now(), record.timeZone);
    // A continuation can add facts to the older review after a status reply.
    const acknowledged = [previous, review].find(
      (row) =>
        row?.consentVersion === consentVersion &&
        row.contextVersion === contextVersion &&
        row.reviewSnapshot?.id === reviewSnapshotId &&
        row.reviewSnapshot,
    )?.reviewSnapshot;
    const id = await ctx.db.insert("coachTurns", {
      reservationDate: today,
      contextVersion,
      ...turn,
      reviewSnapshot: acknowledged,
      promptRevisionId: prompt?.revisionId,
      consentVersion,
      sequence,
      current: false,
      readOnly: true,
      state: "running",
    });
    // Convex runtime actions can execute for up to 30 minutes.
    await ctx.scheduler.runAfter(31 * 60 * 1000, internal.coachTurns.expire, {
      id,
    });
    return {
      today,
      profileVersion: record.profileVersion ?? 0,
      selection,
      prompt,
      ...(previous?.consentVersion === consentVersion &&
      previous.contextVersion === contextVersion &&
      previous.sequence === sequence - 1 &&
      previous.asksActivityDate
        ? { answersActivityDate: true as const }
        : {}),
      reviewVersions: acknowledged?.versions,
    };
  },
});

export const grantWork = internalMutation({
  args: turnFields,
  returns: v.null(),
  handler: async (ctx, turn) => {
    const { record, current } = await requireLatestTurn(ctx, turn);
    requireContext(record, current.contextVersion);
    requireConsent(record, current.consentVersion);
    const previous = await reviewTurn(ctx, turn);
    if (!current.readOnly) throw new ConvexError("TURN_CLOSED");
    if (previous) await retireReview(ctx, record, previous);
    await ctx.db.patch("coachTurns", current._id, {
      current: true,
      readOnly: undefined,
    });
    return null;
  },
});

// A running turn has not disclosed its offer yet. Close it before a terminal
// receipt can publish obsolete model text. A provider pause alone leaves the
// consent generation unchanged and keeps the existing approval available.
async function retireStaleOffer(
  ctx: MutationCtx,
  record: Doc<"records">,
  turn: Doc<"coachTurns">,
) {
  if (
    !turn.proposalId ||
    (record.contextVersion === turn.contextVersion &&
      record.consent?.version === turn.consentVersion)
  )
    return;
  await retire(ctx, record, turn);
  await ctx.db.patch("coachTurns", turn._id, { proposalId: undefined });
}

export const expire = internalMutation({
  args: { id: v.id("coachTurns") },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const turn = await ctx.db.get("coachTurns", id);
    if (turn?.state === "running") {
      if (turn.proposalId) {
        const record = await ctx.db.get("records", turn.recordId);
        if (record?.state === "active")
          await retireStaleOffer(ctx, record, turn);
      }
      await ctx.db.patch("coachTurns", id, {
        state: "failed",
        declineReceipts: undefined,
      });
    }
    return null;
  },
});

export const checkAccess = internalQuery({
  args: turnFields,
  returns: v.object({ selection: modelSelection, ratings: modelRatings }),
  handler: async (ctx, turn) => {
    const { selection } = await reading(ctx, turn);
    return {
      selection,
      ratings: await visibleRatings(ctx, turn),
    };
  },
});

export const finish = internalMutation({
  args: {
    ...turnFields,
    failed: v.boolean(),
    factOffer: v.optional(
      v.object({ digest: v.string(), version: v.number() }),
    ),
    asksActivityDate: v.optional(v.literal(true)),
    reviewVersions: v.optional(reviewVersions),
    continuation: v.optional(v.object(scope)),
    draftOffered: v.optional(v.literal(true)),
  },
  returns: v.object({
    ...snapshot,
    interrupted: v.optional(v.literal(true)),
    reviewSnapshotId: v.optional(v.string()),
  }),
  handler: async (
    ctx,
    {
      failed,
      factOffer,
      asksActivityDate,
      draftOffered,
      continuation,
      reviewVersions,
      ...turn
    },
  ) => {
    const { record, current } = await requireLatestTurn(ctx, turn);
    const interrupted =
      acceptedVersion(record) !== current.consentVersion ||
      record.contextVersion !== current.contextVersion;
    if (interrupted) await retireStaleOffer(ctx, record, current);
    const state = failed || interrupted ? "failed" : "complete";
    const offered =
      state === "complete" &&
      current.current &&
      !current.proposalId &&
      !current.activityIds
        ? draftOffered
        : undefined;
    if (offered && continuation) validateReads(continuation.reads);
    const updated =
      state === "complete" && reviewVersions
        ? reviewSnapshot(current, reviewVersions)
        : undefined;
    await ctx.db.patch("coachTurns", current._id, {
      state,
      asksActivityDate:
        state === "complete" && current.readOnly ? asksActivityDate : undefined,
      ...(updated ? { reviewSnapshot: updated } : {}),
      factOffer:
        state === "complete" &&
        current.current &&
        !current.proposalId &&
        !offered
          ? factOffer
          : undefined,
      draftOffered: offered,
      continuationDigest:
        offered && continuation
          ? await continuationDigest(continuation)
          : undefined,
      declineReceipts: undefined,
    });
    const saved = await result(ctx, { ...current, state });
    return {
      ...saved,
      ...(updated ? { reviewSnapshotId: updated.id } : {}),
      ...(interrupted ? { interrupted: true as const } : {}),
    };
  },
});

export const week = internalQuery({
  args: { ...turnFields, week: v.string(), asOf: v.string() },
  returns: coachWeekValidator,
  handler: async (ctx, { week, asOf, ...turn }) => {
    await reading(ctx, turn);
    return readCoachWeek(ctx, turn.recordId, week, asOf);
  },
});

export const progress = internalQuery({
  args: {
    ...turnFields,
    start: v.string(),
    end: v.string(),
    includePlanAdherence: v.optional(v.boolean()),
    asOf: v.string(),
  },
  returns: coachProgressValidator,
  handler: async (ctx, { start, end, includePlanAdherence, asOf, ...turn }) => {
    await reading(ctx, turn);
    return readCoachProgress(
      ctx,
      turn.recordId,
      { start, end, includePlanAdherence },
      asOf,
    );
  },
});

export const prepareWeeklyDraft = internalQuery({
  args: { ...turnFields, weekly: reportValidator, reads: v.array(pendingRead) },
  returns: v.union(
    draftValidator,
    v.object({ clarify: v.literal(true) }),
    v.object({ alreadyCounted: v.literal(true) }),
  ),
  handler: async (
    ctx,
    { weekly, reads, ...turn },
  ): Promise<
    ActivityLogDraft | { clarify: true } | { alreadyCounted: true }
  > => {
    const { current } = await running(ctx, turn);
    if (!current.reservationDate) throw new ConvexError("TURN_CLOSED");
    validateReads(reads);
    if (!weekly.type.trim()) return { clarify: true };
    checkActivityDate({ ...weekly, date: null }, current.reservationDate);
    const { items, basis, choices, clarify } = await reviewWeeklyCount(
      ctx,
      turn.recordId,
      weekly,
    );
    if (clarify) return { clarify: true };
    if (!items.length) return { alreadyCounted: true };
    return { activities: items, basis, choices, report: weekly, reads };
  },
});

export const prepareDraft = internalQuery({
  args: {
    ...turnFields,
    activities: v.array(
      v.object({
        ...activityInputFields,
        plannedIds: v.optional(v.array(v.id("plannedActivities"))),
        plannedId: v.optional(v.id("plannedActivities")),
      }),
    ),
    reads: v.array(pendingRead),
  },
  returns: draftValidator,
  handler: async (
    ctx,
    { activities, reads, ...turn },
  ): Promise<ActivityLogDraft> => {
    const { current } = await running(ctx, turn);
    if (!activities.length) throw new ConvexError("EMPTY_REPORT");
    if (activities.length > ACTIVITY_RECEIPT_BATCH_SIZE)
      throw new ConvexError("REPORT_TOO_LARGE");
    if (!current.reservationDate) throw new ConvexError("TURN_CLOSED");
    const today = current.reservationDate;
    validateReads(reads);
    const choices = new Map<PlannedId, MatchChoice>();
    const items = await Promise.all(
      activities.map(async ({ plannedId, plannedIds, ...fields }, index) => {
        const item = normalizeActivity(fields);
        checkActivityDate(item, today);
        if (plannedIds) {
          if (plannedId || new Set(plannedIds).size !== plannedIds.length)
            throw new ConvexError({ code: "MATCH_CHANGED", index });
          const matches = [];
          for (const id of plannedIds) {
            const plan = await ctx.db.get("plannedActivities", id);
            if (
              plan?.recordId !== turn.recordId ||
              plan.state !== "active" ||
              plan.effectiveWeek !== item.week
            )
              throw new ConvexError({ code: "MATCH_CHANGED", index });
            const choice = {
              plannedId: id,
              week: plan.effectiveWeek,
              planned: plan.effective,
              version: plan.version,
            };
            const match = matchFor(item, choice);
            // A fallback names a different action, so leave it unlinked. The
            // person approves that credit separately after saving.
            if (!match) continue;
            choices.set(id, choice);
            matches.push(match);
          }
          return { ...item, matches };
        }
        if (!plannedId) return item;
        const planned = await ctx.db.get("plannedActivities", plannedId);
        if (planned?.recordId !== turn.recordId)
          throw new ConvexError({ code: "MATCH_CHANGED", index });
        return {
          ...item,
          planned: planned.effective,
          match: { plannedId, version: planned.version },
        };
      }),
    );
    await checkMatches(ctx, turn.recordId, items);
    return {
      activities: items,
      reads,
      ...(choices.size && { choices: [...choices.values()] }),
    };
  },
});

async function checkMatches(
  ctx: QueryCtx,
  recordId: RecordId,
  items: DraftRow[],
): Promise<void> {
  const seen = new Set<PlannedId>();
  for (const [index, item] of items.entries()) {
    const { match, type } = item;
    if (!match) continue;
    const { plannedId, version } = match;
    const planned = await ctx.db.get("plannedActivities", plannedId);
    if (
      seen.has(plannedId) ||
      planned?.recordId !== recordId ||
      planned.version !== version ||
      planned.state !== "active" ||
      planned.effectiveWeek !== actionWeek(item) ||
      planned.effective.pillar !== item.pillar ||
      !sameActivityType(type, planned.effective.type)
    ) {
      throw new ConvexError({ code: "MATCH_CHANGED", index });
    }
    seen.add(plannedId);
  }
}

export const confirmActivities = mutation({
  args: {
    ...turnFields,
    activities: v.array(v.object(reviewedFields)),
    basis: v.optional(basisValidator),
  },
  returns: receipts,
  handler: async (ctx, { activities, basis, ...turn }) => {
    await requireActiveRecord(ctx, turn.recordId, "STALE_RECORD");
    const row = await findTurn(ctx, turn);
    if (row?.state !== "complete" || !row.draftOffered)
      throw new ConvexError("TURN_CLOSED");
    if (!activities.length) throw new ConvexError("EMPTY_REPORT");
    if (activities.length > ACTIVITY_RECEIPT_BATCH_SIZE)
      throw new ConvexError("REPORT_TOO_LARGE");

    const legacy =
      !basis && activities.every((item) => item.matches === undefined);
    const key = legacy ? `review:${row._id}` : `review:batch:${row._id}`;
    if (row.activityIds) {
      if (row.activityIds.length !== activities.length)
        throw new ConvexError("SUBMISSION_MISMATCH");
      await recover(
        ctx,
        row,
        activities.map((_, i) => `${key}:${i}`),
      );
    } else if (!row.current) throw new ConvexError("STALE_TURN");

    // Preserve the singular-match contract for old clients only.
    const seen = new Set<PlannedId>();
    const items = activities.map(({ match, matches, ...activity }, index) => {
      if (
        match &&
        (matches || (legacy && !row.activityIds && seen.has(match.plannedId)))
      )
        throw new ConvexError({ code: "MATCH_CHANGED", index });
      if (match) seen.add(match.plannedId);
      return {
        ...activity,
        matches:
          matches ??
          (match
            ? [{ ...match, decision: { basis: "attempt" as const } }]
            : []),
      };
    });
    const saved = await saveBatch(
      ctx,
      turn.recordId,
      key,
      items,
      basis,
      legacy ? "coach" : undefined,
    );
    if (!row.activityIds)
      await ctx.db.patch("coachTurns", row._id, {
        activityIds: saved.map((item) => item.activityId),
      });
    return saved;
  },
});
