import { Temporal } from "@js-temporal/polyfill";
import { ConvexError, v, type Infer } from "convex/values";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { localDateAt, validateLocalDate } from "./domain/calendar";
import { pillars } from "./domain/actions";
import {
  acceptedVersion,
  recordChanged,
  requireActiveRecord,
  requireConsent,
  type RecordId,
} from "./records";
import { pillar, sharing } from "./schema";
import type { Turn } from "./turnAccess";

export type Sharing = Infer<typeof sharing>;
export const modelRatings = v.array(v.object({ pillar, value: v.number() }));

// The caller has authenticated the turn and checked its pinned versions in
// this transaction. Query only the two scopes that can reach this model call.
export async function visibleRatings(
  ctx: QueryCtx,
  turn: Turn,
): Promise<Pick<Rating, "pillar" | "value">[]> {
  const consentVersion = acceptedVersion(
    await requireActiveRecord(ctx, turn.recordId),
  );
  if (consentVersion === null) throw new ConvexError("CONSENT_REQUIRED");
  const permitted = (scope: Sharing) =>
    ctx.db
      .query("ratings")
      .withIndex("by_record_sharing", (q) =>
        q.eq("recordId", turn.recordId).eq("sharing", scope),
      )
      .collect();
  const [remembered, temporary] = await Promise.all([
    permitted({ kind: "remember" }),
    permitted({
      kind: "now",
      conversationId: turn.conversationId,
      consentVersion,
    }),
  ]);
  return [...remembered, ...temporary].map(({ pillar, value }) => ({
    pillar,
    value,
  }));
}

const rating = v.object({
  id: v.id("ratings"),
  sharing,
  pillar,
  value: v.number(),
  version: v.number(),
});
export type Rating = Infer<typeof rating>;
export type RatingId = Rating["id"];
const review = v.object({ date: v.string(), ratings: v.array(rating) });
export type Review = Infer<typeof review>;
const optionalRating = v.optional(v.number());
const values = v.object({
  movement: optionalRating,
  nutrition: optionalRating,
  sleep: optionalRating,
  stress: optionalRating,
  connection: optionalRating,
  substances: optionalRating,
});
function validate(value: number) {
  if (!Number.isInteger(value) || value < 1 || value > 10)
    throw new ConvexError("INVALID_RATING");
}
function reviewsByDate(ctx: QueryCtx, recordId: RecordId) {
  return ctx.db
    .query("lifestyleReviews")
    .withIndex("by_record_date", (q) => q.eq("recordId", recordId));
}
function isDue(date: string | undefined, today: string) {
  return !date || Temporal.PlainDate.from(date).until(today).days >= 28;
}
export const history = query({
  args: { recordId: v.id("records"), asOf: v.string() },
  returns: v.object({ due: v.boolean(), reviews: v.array(review) }),
  handler: async (ctx, { recordId, asOf }) => {
    const record = await requireActiveRecord(ctx, recordId);
    validateLocalDate(asOf);
    const parents = await reviewsByDate(ctx, recordId).collect();
    const reviews = await Promise.all(
      parents.map(async (parent) => {
        const rows = await ctx.db
          .query("ratings")
          .withIndex("by_record_review_pillar", (q) =>
            q.eq("recordId", recordId).eq("reviewId", parent._id),
          )
          .collect();
        return {
          date: parent.date,
          ratings: rows.map(({ _id: id, pillar, value, version, sharing }) => ({
            sharing,
            id,
            pillar,
            value,
            version,
          })),
        };
      }),
    );
    return {
      due: isDue(
        parents.at(-1)?.date,
        localDateAt(Date.now(), record.timeZone),
      ),
      reviews,
    };
  },
});
export const submit = mutation({
  args: { recordId: v.id("records"), values, revision: v.number() },
  returns: v.null(),
  handler: async (ctx, { recordId, values, revision }) => {
    const record = await requireActiveRecord(ctx, recordId);
    const date = localDateAt(Date.now(), record.timeZone);
    const last = await reviewsByDate(ctx, recordId).order("desc").first();
    if (
      revision !== (record.lifestyleReviewCount ?? 0) ||
      !isDue(last?.date, date)
    )
      throw new ConvexError("STALE_REVIEW");
    const reviewId = await ctx.db.insert("lifestyleReviews", {
      recordId,
      date,
    });
    let ratings = 0;
    for (const pillar of pillars) {
      const value = values[pillar];
      if (value === undefined) continue;
      validate(value);
      await ctx.db.insert("ratings", {
        recordId,
        reviewId,
        pillar,
        value,
        version: 1,
        sharing: { kind: "private" },
      });
      ratings++;
    }
    await recordChanged(ctx, record, {
      kind: "lifestyleReview",
      ratings,
    });
  },
});
export const edit = mutation({
  args: {
    recordId: v.id("records"),
    id: v.id("ratings"),
    version: v.number(),
    value: v.nullable(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, { recordId, id, version, value }) => {
    const record = await requireActiveRecord(ctx, recordId);
    const saved = await ctx.db.get("ratings", id);
    if (!saved || saved.recordId !== recordId || saved.version !== version)
      throw new ConvexError("STALE_RATING");
    if (value === null) await ctx.db.delete("ratings", id);
    else {
      validate(value);
      if (value === saved.value) return null;
      await ctx.db.patch("ratings", id, {
        value,
        version: version + 1,
        sharing: { kind: "private" },
      });
    }
    await recordChanged(ctx, record, {
      kind: "ratingChanged",
      ratings: value === null ? -1 : 0,
    });
    return null;
  },
});

export const share = mutation({
  args: {
    recordId: v.id("records"),
    id: v.id("ratings"),
    version: v.number(),
    sharing,
  },
  returns: v.null(),
  handler: async (ctx, { recordId, id, version, sharing }) => {
    const record = await requireActiveRecord(ctx, recordId);
    const saved = await ctx.db.get("ratings", id);
    if (!saved || saved.recordId !== recordId || saved.version !== version)
      throw new ConvexError("STALE_RATING");
    if (sharing.kind === "now") {
      requireConsent(record, sharing.consentVersion);
      if (!sharing.conversationId.trim()) throw new ConvexError("INVALID_TURN");
    }
    const previous = saved.sharing;
    if (
      previous.kind === sharing.kind &&
      (sharing.kind !== "now" ||
        (previous.kind === "now" &&
          previous.consentVersion === sharing.consentVersion &&
          previous.conversationId === sharing.conversationId))
    )
      return null;
    await ctx.db.patch("ratings", id, { sharing, version: version + 1 });
    await recordChanged(ctx, record, {
      kind: "ratingChanged",
      ratings: 0,
    });
    return null;
  },
});
