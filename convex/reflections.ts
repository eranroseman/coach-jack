import {
  paginationOptsValidator,
  paginationResultValidator,
  type PaginationResult,
} from "convex/server";
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import {
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { weekBounds, type LocalDate } from "./domain/calendar";
import { recordChanged, requireActiveRecord, type RecordId } from "./records";
import { entryLabel } from "./weekly";

export type ReflectionView = {
  id: Id<"reflections">;
  date: LocalDate;
  text: string;
  version: number;
  editable: boolean;
  activityLabel?: string;
};

const reflectionViewValidator = v.object({
  id: v.id("reflections"),
  date: v.string(),
  text: v.string(),
  version: v.number(),
  editable: v.boolean(),
  activityLabel: v.optional(v.string()),
});

async function sourceIsRunning(ctx: QueryCtx, reflection: Doc<"reflections">) {
  if (!reflection.turnId) return false;
  const source = await ctx.db.get("coachTurns", reflection.turnId);
  return source?.current === true && source.state === "running";
}

export function reflectionsForWeek(
  ctx: QueryCtx,
  recordId: RecordId,
  week: string,
) {
  const { start, end } = weekBounds(week);
  return ctx.db
    .query("reflections")
    .withIndex("by_record_date", (q) =>
      q.eq("recordId", recordId).gte("date", start).lte("date", end),
    )
    .order("desc");
}

export const listWeek = query({
  args: {
    recordId: v.id("records"),
    week: v.string(),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(reflectionViewValidator),
  handler: async (
    ctx,
    { recordId, week, paginationOpts },
  ): Promise<PaginationResult<ReflectionView>> => {
    const record = await requireActiveRecord(ctx, recordId);
    const result = await reflectionsForWeek(ctx, record._id, week).paginate(
      paginationOpts,
    );
    const page = await Promise.all(
      result.page.map(async (reflection): Promise<ReflectionView> => {
        const [running, activity] = await Promise.all([
          sourceIsRunning(ctx, reflection),
          reflection.activityId
            ? ctx.db.get("activities", reflection.activityId)
            : null,
        ]);
        return {
          id: reflection._id,
          date: reflection.date,
          text: reflection.text,
          version: reflection.version ?? 1,
          editable: !running,
          ...(activity?.recordId === record._id
            ? { activityLabel: entryLabel(activity) }
            : {}),
        };
      }),
    );
    return { ...result, page };
  },
});

async function requireEditableReflection(
  ctx: MutationCtx,
  recordId: RecordId,
  reflectionId: Id<"reflections">,
  expectedVersion: number,
) {
  const record = await requireActiveRecord(ctx, recordId, "STALE_RECORD");
  const reflection = await ctx.db.get("reflections", reflectionId);
  if (
    !reflection ||
    reflection.recordId !== record._id ||
    (reflection.version ?? 1) !== expectedVersion
  ) {
    throw new ConvexError("STALE_REFLECTION");
  }
  if (await sourceIsRunning(ctx, reflection))
    throw new ConvexError("REFLECTION_PENDING");
  return { record, reflection };
}

const changeArgs = {
  recordId: v.id("records"),
  reflectionId: v.id("reflections"),
  expectedVersion: v.number(),
};

export const correct = mutation({
  args: { ...changeArgs, text: v.string() },
  returns: v.object({ reflectionId: v.id("reflections"), version: v.number() }),
  handler: async (ctx, { recordId, reflectionId, expectedVersion, text }) => {
    const { record, reflection } = await requireEditableReflection(
      ctx,
      recordId,
      reflectionId,
      expectedVersion,
    );
    if (!text.trim()) throw new ConvexError("EMPTY_REFLECTION");
    if (text === reflection.text)
      return { reflectionId, version: expectedVersion };

    const version = expectedVersion + 1;
    await ctx.db.patch("reflections", reflectionId, { text, version });
    await recordChanged(ctx, record, { kind: "coachingFact", added: false });
    return { reflectionId, version };
  },
});

export const remove = mutation({
  args: changeArgs,
  returns: v.object({
    reflectionId: v.id("reflections"),
    status: v.literal("removed"),
  }),
  handler: async (ctx, { recordId, reflectionId, expectedVersion }) => {
    const { record } = await requireEditableReflection(
      ctx,
      recordId,
      reflectionId,
      expectedVersion,
    );
    await ctx.db.delete("reflections", reflectionId);
    await recordChanged(ctx, record, { kind: "reflectionRemoved" });
    return { reflectionId, status: "removed" as const };
  },
});
