import { recomputeDue } from "./reminderSchedule";
import { ConvexError, v, type Infer } from "convex/values";
import type { Id } from "./_generated/dataModel";
import {
  query,
  mutation,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { sameActivityType, type PlannedId } from "./domain/outcomes";
import {
  advanceMatchVersion,
  forEntry,
  checkMatches,
  type Match,
} from "./actionMatches";
import { bumpWeeks, completedIn, weekVersion } from "./weekly";
import {
  localDateAt,
  weekBounds,
  weekOf,
  type IsoWeek,
  type LocalDate,
} from "./domain/calendar";
import { recordChanged, requireActiveRecord, type RecordId } from "./records";
import { declinesForActivity } from "./planDeclines";
import {
  describeCriteria,
  pillarLabels,
  type Pillar,
  type Report,
} from "./domain/actions";
import {
  activityFields,
  activityInputFields,
  plannedFields,
  linkDecision,
} from "./schema";
import {
  additionalCount,
  type CountBasis,
  type WeeklyReport,
} from "./domain/weeklyCounts";
import {
  ACTIVITY_TEXT_MAX_LENGTH,
  ACTIVITY_RECEIPT_BATCH_SIZE,
} from "./domain/activityLimits";

export const REVIEW_SUBMISSION_PREFIX = "review:";

const activityValidator = v.object(activityInputFields);
export const receiptValidator = v.object({
  activityId: v.id("activities"),
  status: v.union(v.literal("saved"), v.literal("removed")),
});

export type ActivityId = Id<"activities">;
export type ActivityInput = Infer<typeof activityValidator>;
export type ActivityReceipt = Infer<typeof receiptValidator>;
export type ActivityDraft = Report & {
  type: string;
  pillar: Pillar;
  start?: string;
  notes?: string;
} & ({ date: LocalDate; week?: IsoWeek } | { date: null; week: IsoWeek });

export function actionWeek(activity: ActivityDraft): IsoWeek {
  if (activity.date === null) {
    weekBounds(activity.week);
    return activity.week;
  }
  const week = weekOf(activity.date);
  if (activity.week !== undefined && activity.week !== week)
    throw new ConvexError("INVALID_WEEK");
  return week;
}

export function checkActivityDate(activity: ActivityDraft, today: LocalDate) {
  if (
    activity.date === null
      ? actionWeek(activity) > weekOf(today)
      : activity.date > today
  )
    throw new ConvexError("FUTURE_ACTIVITY_DATE");
}

export function activityReceipt(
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

export function normalizeActivity(activity: ActivityInput) {
  if (
    [activity.type, activity.start, activity.intensity, activity.notes].some(
      (text) => text !== undefined && text.length > ACTIVITY_TEXT_MAX_LENGTH,
    )
  )
    throw new ConvexError("ACTIVITY_TEXT_TOO_LONG");
  const type = activity.type.trim();
  if (!type) throw new ConvexError("INVALID_ACTIVITY_TYPE");
  const { minutes = null, repsBySet, date, week } = activity;
  if (date === null && !activity.pillar)
    throw new ConvexError("PILLAR_REQUIRED");
  const timing = date === null ? { date, week: week ?? "" } : { date, week };
  const pillar = activity.pillar ?? "movement";
  if (
    pillar !== "movement" &&
    (activity.intensity !== undefined || repsBySet !== undefined)
  )
    throw new ConvexError("MOVEMENT_ONLY");
  if (
    repsBySet?.some(
      (reps) => reps !== null && (!Number.isSafeInteger(reps) || reps < 0),
    )
  )
    throw new ConvexError("INVALID_REPORTED_REPS");
  if (minutes !== null && (!Number.isSafeInteger(minutes) || minutes <= 0)) {
    throw new ConvexError("INVALID_DURATION");
  }

  return {
    type,
    pillar,
    date,
    week: actionWeek({ type, pillar, ...timing }),
    repsBySet,
    minutes,
    start: activity.start?.trim() || undefined,
    intensity: activity.intensity?.trim() || undefined,
    notes: activity.notes?.trim() || undefined,
  };
}

export type ReviewedItem = ActivityDraft & { matches: Match[] };
export type { CountBasis } from "./domain/weeklyCounts";
export const basisValidator = v.object({
  week: v.string(),
  version: v.number(),
});
export const matchValidator = v.object({
  plannedId: v.id("plannedActivities"),
  version: v.number(),
  decision: linkDecision,
});
const reviewedItem = v.object({
  ...activityInputFields,
  pillar: activityFields.pillar,
  matches: v.array(matchValidator),
});
export const reportValidator = v.object({
  week: v.string(),
  pillar: activityFields.pillar,
  type: v.string(),
  count: v.number(),
  mode: v.union(
    v.literal("total"),
    v.literal("additional"),
    v.literal("ambiguous"),
  ),
});
export const choiceValidator = v.object({
  plannedId: v.id("plannedActivities"),
  version: v.number(),
  planned: v.object(plannedFields),
});

export async function reviewWeeklyCount(
  ctx: QueryCtx,
  recordId: RecordId,
  report: WeeklyReport,
) {
  const record = await requireActiveRecord(ctx, recordId, "STALE_RECORD");
  const { week, pillar, count, mode } = report;
  const type = report.type.trim();
  const sample = normalizeActivity({ date: null, week, pillar, type });
  checkActivityDate(sample, localDateAt(Date.now(), record.timeZone));
  let known = 0;
  for await (const row of completedIn(ctx, recordId, week)) {
    if (row.pillar === pillar && sameActivityType(type, row.type)) known++;
  }
  const extra = additionalCount(known, count, mode);
  if (extra !== "clarify" && extra > ACTIVITY_RECEIPT_BATCH_SIZE)
    throw new ConvexError("REPORT_TOO_LARGE");
  const choices = [];
  for await (const row of ctx.db
    .query("plannedActivities")
    .withIndex("by_record_effective_week", (q) =>
      q.eq("recordId", recordId).eq("effectiveWeek", week),
    )) {
    if (row.state === "active")
      choices.push({
        plannedId: row._id,
        version: row.version,
        planned: row.effective,
      });
  }
  const version = (await weekVersion(ctx, recordId, week))?.version ?? 0;
  return {
    basis: { week, version },
    known,
    clarify: extra === "clarify",
    choices,
    items: Array.from({ length: extra === "clarify" ? 0 : extra }, () => ({
      ...sample,
      matches: [],
    })),
  };
}

export const reviewCount = query({
  args: { recordId: v.id("records"), report: reportValidator },
  returns: v.object({
    basis: basisValidator,
    known: v.number(),
    clarify: v.boolean(),
    choices: v.array(choiceValidator),
    items: v.array(
      v.object({ ...activityFields, matches: v.array(matchValidator) }),
    ),
  }),
  handler: (ctx, { recordId, report }) =>
    reviewWeeklyCount(ctx, recordId, report),
});

export async function digest(value: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export function findReceipt(
  ctx: QueryCtx,
  recordId: RecordId,
  submissionId: string,
) {
  return ctx.db
    .query("activityReceipts")
    .withIndex("by_record_submission", (q) =>
      q.eq("recordId", recordId).eq("submissionId", submissionId),
    )
    .unique();
}

type Single = { plannedId?: PlannedId; requirePlannedMatch?: boolean };

async function submissionDigests(
  items: (ReturnType<typeof normalizeActivity> & { matches: Match[] })[],
  basis?: CountBasis,
  legacy?: Single | "coach",
) {
  // Keep the original receipt format for single-entry and singular-match clients.
  if (legacy)
    return Promise.all(
      items.map(({ matches, ...activity }) => {
        const match = matches[0];
        const plannedId =
          legacy === "coach" ? match?.plannedId : legacy.plannedId;
        const required =
          legacy === "coach" ? !!match : legacy.requirePlannedMatch;
        return digest({
          ...activity,
          plannedId,
          ...(required && { requirePlannedMatch: true }),
          ...(match && { reviewedVersion: match.version }),
        });
      }),
    );
  // Bind the whole ordered submission to every receipt, including tombstones.
  const canonical = items.map(({ matches, ...fields }) => ({
    ...fields,
    matches: matches.map(({ plannedId, version, decision }) => [
      plannedId,
      version,
      Object.entries(decision).sort(),
    ]),
  }));
  const hash = await digest([canonical, basis && [basis.week, basis.version]]);
  return items.map(() => `batch:${hash}`);
}

export async function saveBatch(
  ctx: MutationCtx,
  recordId: RecordId,
  key: string,
  items: (ActivityInput & { matches: Match[] })[],
  basis?: CountBasis,
  legacy?: Single | "coach",
): Promise<ActivityReceipt[]> {
  let record = await requireActiveRecord(ctx, recordId, "STALE_RECORD");
  if (!key.trim()) throw new ConvexError("INVALID_SUBMISSION_ID");
  if (!items.length) throw new ConvexError("EMPTY_REPORT");
  if (items.length > ACTIVITY_RECEIPT_BATCH_SIZE)
    throw new ConvexError("REPORT_TOO_LARGE");
  const single = typeof legacy === "object" ? legacy : undefined;
  const ids = items.map((_, index) => (single ? key : `${key}:${index}`));
  const existing = await Promise.all(
    ids.map((id) => findReceipt(ctx, recordId, id)),
  );
  // Singular receipts were bound independently. A removed row no longer
  // has a digest, so only validate the surviving rows on legacy replay.
  if (legacy && existing.some(Boolean)) {
    return Promise.all(
      existing.map(async (receipt, i) => {
        if (!receipt) throw new ConvexError("MISSING_RECEIPT");
        if (receipt.status !== "removed") {
          const { matches, ...fields } = items[i];
          const [expected] = await submissionDigests(
            [{ ...normalizeActivity(fields), matches }],
            basis,
            legacy,
          );
          if (receipt.digest !== expected)
            throw new ConvexError("SUBMISSION_MISMATCH");
        }
        return { activityId: receipt.activityId, status: receipt.status };
      }),
    );
  }
  const normalized = items.map(({ matches, ...fields }) => ({
    ...normalizeActivity(fields),
    matches,
  }));
  const digests = await submissionDigests(normalized, basis, legacy);
  if (existing.some(Boolean)) {
    return existing.map((receipt, i) => {
      if (!receipt) throw new ConvexError("MISSING_RECEIPT");
      if (receipt.digest !== digests[i])
        throw new ConvexError("SUBMISSION_MISMATCH");
      return { activityId: receipt.activityId, status: receipt.status };
    });
  }
  if (
    basis &&
    (normalized.some((item) => item.week !== basis.week) ||
      ((await weekVersion(ctx, recordId, basis.week))?.version ?? 0) !==
        basis.version)
  )
    throw new ConvexError("COUNT_CHANGED");
  const today = localDateAt(Date.now(), record.timeZone);
  const weeks: string[] = [];
  const prepared = [];
  const linkedPlans = new Map<PlannedId, number>();
  for (const [i, item] of normalized.entries()) {
    checkActivityDate(item, today);
    const { matches, ...activity } = item;
    const checked = await checkMatches(ctx, recordId, item, i);
    for (const match of matches)
      linkedPlans.set(match.plannedId, match.version);
    if (single?.plannedId) {
      const planned = await ctx.db.get("plannedActivities", single.plannedId);
      if (planned?.recordId !== recordId)
        throw new ConvexError("INVALID_PLANNED_ACTIVITY");
      const compatible =
        planned.state === "active" &&
        planned.effective.pillar === item.pillar &&
        sameActivityType(planned.effective.type, item.type);
      if (
        single.requirePlannedMatch &&
        (!compatible || planned.effectiveWeek !== item.week)
      )
        throw new ConvexError("PLAN_MATCH_UNAVAILABLE");
      if (compatible) {
        linkedPlans.set(planned._id, planned.version);
        checked.links.push({
          plannedId: planned._id,
          decision: { basis: "attempt" },
        });
        checked.weeks.push(planned.originalWeek, planned.effectiveWeek);
      }
    }
    weeks.push(item.week, ...checked.weeks);
    prepared.push({ activity, links: checked.links });
  }
  // Several occurrences may share a plan and its original review version.
  for (const [id, version] of linkedPlans)
    await advanceMatchVersion(ctx, id, version);
  const receipts: ActivityReceipt[] = [];
  for (const [i, { activity, links }] of prepared.entries()) {
    if (i) record = await requireActiveRecord(ctx, recordId, "STALE_RECORD");
    const entryNumber = await recordChanged(ctx, record, {
      kind: "activityLogged",
    });
    const activityId = await ctx.db.insert("activities", {
      recordId,
      entryNumber,
      version: 1,
      ...activity,
    });
    for (const link of links)
      await ctx.db.insert("activityLinks", { recordId, activityId, ...link });
    await ctx.db.insert("activityReceipts", {
      recordId,
      submissionId: ids[i],
      activityId,
      status: "saved",
      digest: digests[i],
    });
    receipts.push({ activityId, status: "saved" });
  }
  await bumpWeeks(ctx, recordId, weeks);
  if (prepared.some((row) => row.links.length))
    await recomputeDue(ctx, recordId, Date.now());
  return receipts;
}

export const logBatch = mutation({
  args: {
    recordId: v.id("records"),
    key: v.string(),
    items: v.array(reviewedItem),
    basis: v.optional(basisValidator),
  },
  returns: v.array(receiptValidator),
  handler: (ctx, { recordId, key, items, basis }) => {
    if (!key.trim() || key.startsWith(REVIEW_SUBMISSION_PREFIX))
      throw new ConvexError("INVALID_SUBMISSION_ID");
    return saveBatch(ctx, recordId, `review:week:${key}`, items, basis);
  },
});
export const log = mutation({
  args: {
    recordId: v.id("records"),
    submissionId: v.string(),
    activity: activityValidator,
    plannedId: v.optional(v.id("plannedActivities")),
    requirePlannedMatch: v.optional(v.boolean()),
  },
  returns: receiptValidator,
  handler: async (
    ctx,
    { recordId, submissionId, activity, plannedId, requirePlannedMatch },
  ) => {
    if (submissionId.startsWith(REVIEW_SUBMISSION_PREFIX))
      throw new ConvexError("INVALID_SUBMISSION_ID");
    if (requirePlannedMatch && !plannedId)
      throw new ConvexError("INVALID_PLANNED_ACTIVITY");
    return (
      await saveBatch(
        ctx,
        recordId,
        submissionId,
        [{ ...activity, matches: [] }],
        undefined,
        { plannedId, requirePlannedMatch },
      )
    )[0];
  },
});

async function requireActivity(
  ctx: QueryCtx,
  recordId: RecordId,
  activityId: ActivityId,
  expectedVersion?: number,
) {
  const record = await requireActiveRecord(ctx, recordId, "STALE_RECORD");
  const activity = await ctx.db.get("activities", activityId);
  if (
    !activity ||
    activity.recordId !== recordId ||
    (expectedVersion !== undefined && activity.version !== expectedVersion)
  ) {
    throw new ConvexError("STALE_ACTIVITY");
  }
  return { record, activity };
}

async function activityChanged(
  ctx: MutationCtx,
  recordId: RecordId,
  activityId: ActivityId,
  oldWeek: IsoWeek,
  newWeek?: IsoWeek,
) {
  const weeks = [oldWeek];
  if (newWeek) weeks.push(newWeek);
  for (const link of await forEntry(ctx, recordId, activityId)) {
    const planned = await ctx.db.get("plannedActivities", link.plannedId);
    if (planned?.recordId !== recordId)
      throw new ConvexError("INVALID_PLANNED_ACTIVITY");
    weeks.push(planned.originalWeek, planned.effectiveWeek);
    if (!newWeek) await ctx.db.delete("activityLinks", link._id);
    await advanceMatchVersion(ctx, planned._id, planned.version);
  }
  await bumpWeeks(ctx, recordId, weeks);
}

const changeArgs = {
  recordId: v.id("records"),
  activityId: v.id("activities"),
  expectedVersion: v.number(),
};

export const correct = mutation({
  args: { ...changeArgs, activity: activityValidator },
  returns: v.object({ activityId: v.id("activities"), version: v.number() }),
  handler: async (ctx, { recordId, activityId, expectedVersion, activity }) => {
    const current = await requireActivity(
      ctx,
      recordId,
      activityId,
      expectedVersion,
    );
    const normalized = normalizeActivity(activity);
    if (
      normalized.date !== current.activity.date ||
      normalized.week !== current.activity.week
    )
      checkActivityDate(
        normalized,
        localDateAt(Date.now(), current.record.timeZone),
      );
    function changed(field: keyof ActivityDraft) {
      if (field === "repsBySet")
        return (
          JSON.stringify(current.activity[field]) !==
          JSON.stringify(normalized[field])
        );
      return current.activity[field] !== normalized[field];
    }
    const fields = Object.keys(activityFields) as Array<keyof ActivityDraft>;
    if (!fields.some(changed)) {
      return { activityId, version: expectedVersion };
    }

    if (fields.some((field) => field !== "notes" && changed(field))) {
      await activityChanged(
        ctx,
        recordId,
        activityId,
        actionWeek(current.activity),
        normalized.week,
      );
    }
    const version = expectedVersion + 1;
    await ctx.db.patch("activities", activityId, { ...normalized, version });
    await recordChanged(ctx, current.record, { kind: "activityCorrected" });
    await recomputeDue(ctx, recordId, Date.now());
    return { activityId, version };
  },
});

const entryArgs = {
  recordId: changeArgs.recordId,
  activityId: changeArgs.activityId,
};
const affectedPlans = v.array(
  v.object({
    id: v.id("plannedActivities"),
    type: v.string(),
    label: v.string(),
  }),
);

async function matchedPlans(
  ctx: QueryCtx,
  recordId: RecordId,
  activityId: ActivityId,
) {
  const links = await forEntry(ctx, recordId, activityId);
  return Promise.all(
    links.map(async ({ plannedId }) => {
      const planned = await ctx.db.get("plannedActivities", plannedId);
      if (planned?.recordId !== recordId)
        throw new ConvexError("INVALID_PLANNED_ACTIVITY");
      const { type, pillar, date, localTime, criteria, times } =
        planned.effective;
      const label = [
        type,
        pillarLabels[pillar],
        date ?? planned.effectiveWeek,
        localTime,
        describeCriteria(criteria),
        times > 1 && `${times} times`,
      ]
        .filter(Boolean)
        .join(" · ");
      return { id: plannedId, type, label };
    }),
  );
}

// The live editor may remain open after removal in another tab.
export const matches = query({
  args: entryArgs,
  returns: affectedPlans,
  handler: async (ctx, { recordId, activityId }) => {
    await requireActiveRecord(ctx, recordId);
    return matchedPlans(ctx, recordId, activityId);
  },
});

export const previewRemoval = query({
  args: entryArgs,
  returns: v.object({
    expectedVersion: v.number(),
    revision: v.number(),
    affected: affectedPlans,
  }),
  handler: async (ctx, { recordId, activityId }) => {
    const { record, activity } = await requireActivity(
      ctx,
      recordId,
      activityId,
    );
    return {
      expectedVersion: activity.version,
      revision: record.revision,
      affected: await matchedPlans(ctx, recordId, activityId),
    };
  },
});

export const remove = mutation({
  args: { ...changeArgs, revision: v.number() },
  returns: receiptValidator,
  handler: async (
    ctx,
    { recordId, activityId, expectedVersion, revision },
  ): Promise<ActivityReceipt> => {
    const { record, activity } = await requireActivity(
      ctx,
      recordId,
      activityId,
      expectedVersion,
    );
    if (record.revision !== revision) throw new ConvexError("STALE_PREVIEW");
    const receipt = await activityReceipt(ctx, recordId, activityId);
    if (!receipt) throw new ConvexError("ACTIVITY_RECEIPT_REQUIRED");

    await activityChanged(ctx, recordId, activityId, actionWeek(activity));
    for await (const decline of declinesForActivity(ctx, recordId, activityId))
      await ctx.db.delete("declinedSubstitutions", decline._id);
    await ctx.db.delete("activities", activityId);
    await ctx.db.patch("activityReceipts", receipt._id, {
      status: "removed",
      digest: receipt.digest?.startsWith("batch:") ? receipt.digest : undefined,
    });
    await recordChanged(ctx, record, { kind: "activityRemoved" });
    await recomputeDue(ctx, recordId, Date.now());
    return { activityId, status: "removed" };
  },
});
