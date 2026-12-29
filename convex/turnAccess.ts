import { ConvexError, v, type Infer } from "convex/values";
import type { QueryCtx } from "./_generated/server";
import { requireActiveRecord, requireConsent } from "./records";
import { turnFields } from "./schema";

const turnValidator = v.object(turnFields);
export type Turn = Infer<typeof turnValidator>;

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

// Finishing remains possible after a consent change. Inference and tools do not.
export async function requireRunningTurn(ctx: QueryCtx, turn: Turn) {
  const record = await requireActiveRecord(ctx, turn.recordId);
  const current = await findTurn(ctx, turn);
  if (!current?.current) throw new ConvexError("STALE_TURN");
  if (current.state !== "running") throw new ConvexError("TURN_CLOSED");
  return { record, current };
}

export async function running(ctx: QueryCtx, turn: Turn) {
  const { record, current } = await requireRunningTurn(ctx, turn);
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
