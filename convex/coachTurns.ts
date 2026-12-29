import { coachToolEvidence } from "./coachToolEvidence";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type QueryCtx,
} from "./_generated/server";
import {
  normalizeActivity,
  receiptValidator,
  REVIEW_SUBMISSION_PREFIX,
  saveCompleted,
  type ActivityDraft,
  type ActivityId,
  type ActivityReceipt,
} from "./activities";
import { currentPromptActivation } from "./coachPrompts";
import { ACTIVITY_RECEIPT_BATCH_SIZE } from "./domain/activityLimits";
import { localDateAt, weekOf } from "./domain/calendar";
import { sameActivityType, type PlannedId } from "./domain/outcomes";
import { pendingProposal, proposalValidator, retire } from "./proposals";
import {
  acceptedVersion,
  requireActiveRecord,
  requireConsent,
  type RecordId,
} from "./records";
import { recomputeDue } from "./reminderSchedule";
import {
  activityFields,
  modelSelection,
  turnFields,
  turnState,
} from "./schema";
import { findTurn, requireRunningTurn, running, type Turn } from "./turnAccess";
import {
  coachProgressValidator,
  coachWeekValidator,
  plannedLink,
  readCoachProgress,
  readCoachWeek,
} from "./weekly";

export type ReviewedItem = ActivityDraft & {
  match?: { plannedId: PlannedId; version: number };
};
export type ReviewBatch = Turn & { activities: ReviewedItem[] };

const receipts = v.array(receiptValidator);
const snapshot = { receipts, proposal: v.optional(proposalValidator) };

function activityReceipt(
  ctx: QueryCtx,
  recordId: RecordId,
  activityId: ActivityId,
) {
  return ctx.db
    .query("activityReceipts")
    .withIndex("by_record_activity", (q) =>
      q.eq("recordId", recordId).eq("activityId", activityId),
    )
    .unique();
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
  return {
    receipts: await recover(ctx, turn),
    ...(proposal ? { proposal } : {}),
  };
}

export const receipt = query({
  args: turnFields,
  returns: v.union(v.null(), v.object({ state: turnState, ...snapshot })),
  handler: async (ctx, turn) => {
    await requireActiveRecord(ctx, turn.recordId);
    const row = await findTurn(ctx, turn);
    return row?.state
      ? { state: row.state, ...(await result(ctx, row)) }
      : null;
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
  args: { ...turnFields, consentVersion: v.number(), sequence: v.number() },
  returns: v.union(
    v.object({
      today: v.string(),
      selection: modelSelection,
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
  handler: async (ctx, { consentVersion, sequence, ...turn }) => {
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
    const seen = await findTurn(ctx, turn);
    if (seen) {
      if (!seen.current) throw new ConvexError("STALE_TURN");
      if (!seen.state) throw new ConvexError("TURN_CLOSED");
      return { state: seen.state, result: await result(ctx, seen) };
    }

    const selection = requireConsent(record, consentVersion);
    const previous = await ctx.db
      .query("coachTurns")
      .withIndex("by_current", (q) =>
        q
          .eq("recordId", recordId)
          .eq("conversationId", conversationId)
          .eq("current", true),
      )
      .unique();
    if (previous) {
      // A stopped request can reach reservation after a later message in the same tab.
      if (sequence <= (previous.sequence ?? 0))
        throw new ConvexError("STALE_TURN");
      await ctx.db.patch("coachTurns", previous._id, {
        current: false,
        declineReceipts: undefined,
        state: previous.state === "running" ? "failed" : previous.state,
      });
      await retire(ctx, record, previous);
    }
    const activation = await currentPromptActivation(ctx);
    const prompt = activation && {
      revisionId: activation.revisionId,
      storageId:
        (await ctx.db.get("coachPromptRevisions", activation.revisionId))
          ?.storageId ?? null,
    };
    await coachToolEvidence.onReserve?.(
      ctx,
      record.accountId,
      turn,
      prompt?.revisionId,
    );
    const id = await ctx.db.insert("coachTurns", {
      ...turn,
      promptRevisionId: prompt?.revisionId,
      consentVersion,
      sequence,
      current: true,
      state: "running",
    });
    // Convex runtime actions can execute for up to 30 minutes.
    await ctx.scheduler.runAfter(31 * 60 * 1000, internal.coachTurns.expire, {
      id,
    });
    return {
      today: localDateAt(Date.now(), record.timeZone),
      selection,
      prompt,
    };
  },
});

export const expire = internalMutation({
  args: { id: v.id("coachTurns") },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const turn = await ctx.db.get("coachTurns", id);
    if (turn?.state === "running")
      await ctx.db.patch("coachTurns", id, {
        state: "failed",
        declineReceipts: undefined,
      });
    return null;
  },
});

export const checkAccess = internalQuery({
  args: turnFields,
  returns: modelSelection,
  handler: async (ctx, turn) => (await running(ctx, turn)).selection,
});

export const finish = internalMutation({
  args: {
    ...turnFields,
    failed: v.boolean(),
    draftOffered: v.optional(v.literal(true)),
  },
  returns: v.object({ ...snapshot, interrupted: v.optional(v.literal(true)) }),
  handler: async (ctx, { failed, draftOffered, ...turn }) => {
    const { record, current } = await requireRunningTurn(ctx, turn);
    const interrupted = acceptedVersion(record) !== current.consentVersion;
    const state = failed || interrupted ? "failed" : "complete";
    await ctx.db.patch("coachTurns", current._id, {
      state,
      draftOffered:
        state === "complete" && !current.proposalId && !current.activityIds
          ? draftOffered
          : undefined,
      declineReceipts: undefined,
    });
    const saved = await result(ctx, { ...current, state });
    return { ...saved, ...(interrupted ? { interrupted: true as const } : {}) };
  },
});

export const week = internalQuery({
  args: { ...turnFields, week: v.string(), asOf: v.string() },
  returns: coachWeekValidator,
  handler: async (ctx, { week, asOf, ...turn }) => {
    await running(ctx, turn);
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
    await running(ctx, turn);
    return readCoachProgress(
      ctx,
      turn.recordId,
      { start, end, includePlanAdherence },
      asOf,
    );
  },
});

export const saveActivities = internalMutation({
  args: {
    ...turnFields,
    activities: v.array(
      v.object({
        ...activityFields,
        plannedId: v.optional(v.id("plannedActivities")),
      }),
    ),
  },
  returns: receipts,
  handler: async (ctx, { activities, ...turn }) => {
    const { current } = await running(ctx, turn);
    if (!activities.length) throw new ConvexError("EMPTY_REPORT");
    if (current.activityIds && current.activityIds.length !== activities.length)
      throw new ConvexError("SUBMISSION_MISMATCH");
    const saved = [];
    for (const [index, { plannedId, ...activity }] of activities.entries()) {
      saved.push(
        await saveCompleted(
          ctx,
          turn.recordId,
          `coach:${current._id}:${index}`,
          activity,
          plannedId,
          { recompute: false },
        ),
      );
    }
    if (
      !current.activityIds &&
      activities.some((activity) => activity.plannedId)
    ) {
      await recomputeDue(ctx, turn.recordId, Date.now());
    }
    await ctx.db.patch("coachTurns", current._id, {
      activityIds: saved.map((item) => item.activityId),
    });
    return saved;
  },
});

async function checkMatches(
  ctx: QueryCtx,
  recordId: RecordId,
  items: ReviewedItem[],
): Promise<void> {
  const seen = new Set<PlannedId>();
  for (const [index, { match, type, date }] of items.entries()) {
    if (!match) continue;
    const { plannedId, version } = match;
    const planned = await ctx.db.get("plannedActivities", plannedId);
    if (
      seen.has(plannedId) ||
      planned?.recordId !== recordId ||
      planned.version !== version ||
      planned.state !== "active" ||
      planned.effectiveWeek !== weekOf(date) ||
      !sameActivityType(type, planned.effective.type) ||
      (await plannedLink(ctx, recordId, plannedId))
    ) {
      throw new ConvexError({ code: "MATCH_CHANGED", index });
    }
    seen.add(plannedId);
  }
}

export const confirmActivities = mutation({
  args: {
    ...turnFields,
    activities: v.array(
      v.object({
        ...activityFields,
        match: v.optional(
          v.object({
            plannedId: v.id("plannedActivities"),
            version: v.number(),
          }),
        ),
      }),
    ),
  },
  returns: receipts,
  handler: async (ctx, { activities, ...turn }: ReviewBatch) => {
    await requireActiveRecord(ctx, turn.recordId, "STALE_RECORD");
    const row = await findTurn(ctx, turn);
    if (row?.state !== "complete" || !row.draftOffered)
      throw new ConvexError("TURN_CLOSED");
    if (!activities.length) throw new ConvexError("EMPTY_REPORT");

    const submissionIds = activities.map(
      (_, index) => `${REVIEW_SUBMISSION_PREFIX}${row._id}:${index}`,
    );
    const committed = row.activityIds !== undefined;
    if (row.activityIds) {
      if (row.activityIds.length !== activities.length)
        throw new ConvexError("SUBMISSION_MISMATCH");
      // Establish that every original item key has a receipt before any call that can insert.
      await recover(ctx, row, submissionIds);
    } else if (!row.current) {
      throw new ConvexError("STALE_TURN");
    }

    const items = activities.map(({ match, ...activity }) => ({
      ...(committed ? activity : normalizeActivity(activity)),
      match,
    }));
    if (!committed) await checkMatches(ctx, turn.recordId, items);

    const saved: ActivityReceipt[] = [];
    for (const [index, { match, ...activity }] of items.entries()) {
      saved.push(
        await saveCompleted(
          ctx,
          turn.recordId,
          submissionIds[index],
          activity,
          match?.plannedId,
          {
            recompute: false,
            requirePlannedMatch: !!match,
            reviewedVersion: match?.version,
          },
        ),
      );
    }
    if (!committed) {
      await ctx.db.patch("coachTurns", row._id, {
        activityIds: saved.map((item) => item.activityId),
      });
      if (items.some((item) => item.match))
        await recomputeDue(ctx, turn.recordId, Date.now());
    }
    return saved;
  },
});
