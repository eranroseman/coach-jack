import { ConvexError, v, type Infer } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { requireActiveRecord, requireConsent } from "./records";
import { turnFields } from "./schema";

const turnValidator = v.object(turnFields);
export type Turn = Infer<typeof turnValidator>;

export function requireContext(record: Doc<"records">, version: number) {
  if (record.contextVersion !== version) throw new ConvexError("STALE_CONTEXT");
}

export function findTurn(
  ctx: QueryCtx,
  { recordId, conversationId, turnId }: Turn,
) {
  return ctx.db
    .query("coachTurns")
    .withIndex("by_turn", (q) =>
      q
        .eq("recordId", recordId)
        .eq("conversationId", conversationId)
        .eq("turnId", turnId),
    )
    .unique();
}

export function latestTurn(ctx: QueryCtx, { recordId, conversationId }: Turn) {
  return ctx.db
    .query("coachTurns")
    .withIndex("by_sequence", (q) =>
      q.eq("recordId", recordId).eq("conversationId", conversationId),
    )
    .order("desc")
    .first();
}

// Finishing remains possible after a consent change. Inference and tools do not.
export async function requireLatestTurn(ctx: QueryCtx, turn: Turn) {
  const record = await requireActiveRecord(ctx, turn.recordId);
  const current = await latestTurn(ctx, turn);
  if (
    current?.turnId !== turn.turnId ||
    (!current.current && !current.readOnly)
  )
    throw new ConvexError("STALE_TURN");
  if (current.state !== "running") throw new ConvexError("TURN_CLOSED");
  return { record, current };
}

export async function reading(ctx: QueryCtx, turn: Turn) {
  const { record, current } = await requireLatestTurn(ctx, turn);
  requireContext(record, current.contextVersion);
  return { record, selection: requireConsent(record, current.consentVersion) };
}

export async function running(ctx: QueryCtx, turn: Turn) {
  const { record, current } = await requireLatestTurn(ctx, turn);
  requireContext(record, current.contextVersion);
  if (!current.current) throw new ConvexError("STALE_TURN");
  return {
    record,
    current,
    selection: requireConsent(record, current.consentVersion),
  };
}

export async function requireContinuation(
  ctx: QueryCtx,
  turn: Turn,
): ReturnType<typeof running> {
  const record = await requireActiveRecord(ctx, turn.recordId);
  const current = await findTurn(ctx, turn);
  if (!current?.current) throw new ConvexError("STALE_TURN");
  requireContext(record, current.contextVersion);
  if (
    current.state !== "complete" ||
    !current.draftOffered ||
    !current.activityIds?.length ||
    !current.continuationDigest ||
    !current.reservationDate ||
    !current.promptRevisionId ||
    current.consentVersion === undefined ||
    current.sequence === undefined
  )
    throw new ConvexError("TURN_CLOSED");
  return {
    record,
    current,
    selection: requireConsent(record, current.consentVersion),
  };
}
