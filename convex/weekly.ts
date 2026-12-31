import {
  paginationOptsValidator,
  paginationResultValidator,
} from "convex/server";
import { v, type Infer } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { query, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { ActivityId } from "./activities";
import {
  splitProgressDates,
  validateLocalDate,
  weekBounds,
  type IsoWeek,
  type LocalDate,
} from "./domain/calendar";
import { assessOutcome, type PlannedId } from "./domain/outcomes";
import { declinesForPlan } from "./planDeclines";
import { requireActiveRecord, type RecordId } from "./records";
import { activityFields, plannedFields } from "./schema";

const activityTotalFields = {
  start: v.string(),
  end: v.string(),
  open: v.boolean(),
  totalActivities: v.number(),
  activeDays: v.number(),
  knownMinutes: v.number(),
  missingDurations: v.number(),
};
const outcomeCountsValidator = v.object({
  fulfilled: v.number(),
  partial: v.number(),
  skipped: v.number(),
  unknown: v.number(),
});
const totalFields = {
  ...activityTotalFields,
  week: v.string(),
  counts: outcomeCountsValidator,
};
export const coachProgressValidator = v.object({
  ...activityTotalFields,
  weeks: v.array(
    v.object({
      ...activityTotalFields,
      week: v.string(),
      planAdherence: v.optional(
        v.object({
          start: v.string(),
          end: v.string(),
          counts: outcomeCountsValidator,
        }),
      ),
    }),
  ),
});
export type CoachProgress = Infer<typeof coachProgressValidator>;
const outcomeFields = {
  status: v.union(
    v.literal("fulfilled"),
    v.literal("partial"),
    v.literal("skipped"),
    v.literal("unknown"),
  ),
  reason: v.optional(
    v.union(
      v.literal("no_link"),
      v.literal("untimed_attempt"),
      v.literal("incompatible_link"),
    ),
  ),
};
const planValidator = v.array(
  v.object({
    id: v.id("plannedActivities"),
    ...plannedFields,
    fulfilledCount: v.number(),
    outcome: v.object({
      ...outcomeFields,
      activityId: v.optional(v.id("activities")),
    }),
  }),
);
const editableActivity = v.object({
  id: v.id("activities"),
  entryLabel: v.string(),
  ...activityFields,
  version: v.number(),
});
const weekOverviewValidator = v.object({
  hasPlan: v.boolean(),
  revision: v.number(),
  ...totalFields,
  planned: planValidator,
  rescheduled: v.array(v.id("plannedActivities")),
  rescheduledDetails: v.optional(
    v.array(
      v.object({
        id: v.id("plannedActivities"),
        type: v.string(),
        week: v.string(),
        date: plannedFields.date,
      }),
    ),
  ),
});
const thisWeekValidator = v.object({
  ...weekOverviewValidator.fields,
  activities: v.array(editableActivity),
});
export type CompletedActivity = Infer<typeof editableActivity>;
export type WeekOverview = Infer<typeof weekOverviewValidator>;
export type WeekSummary = Infer<typeof thisWeekValidator>;

export const coachWeekValidator = v.object({
  ...totalFields,
  hasPlan: v.boolean(),
  declinedSubstitutions: v.array(
    v.object({
      plannedId: v.id("plannedActivities"),
      activityId: v.id("activities"),
      declineId: v.id("declinedSubstitutions"),
      sourceTurnId: v.id("coachTurns"),
    }),
  ),
  planned: planValidator,
  rescheduled: v.number(),
  activities: v.array(
    editableActivity.pick(
      "id",
      "entryLabel",
      "type",
      "date",
      "minutes",
      "intensity",
    ),
  ),
});
const timing = {
  date: plannedFields.date,
  schedule: plannedFields.schedule,
  localTime: plannedFields.localTime,
};
export const checkInValidator = v.object({
  ...totalFields,
  planned: v.array(
    v.object({
      ...timing,
      type: v.string(),
      outcome: v.object(outcomeFields),
      originalTiming: v.optional(v.object({ week: v.string(), ...timing })),
    }),
  ),
});

export function weekVersion(ctx: QueryCtx, recordId: RecordId, week: IsoWeek) {
  return ctx.db
    .query("weekVersions")
    .withIndex("by_record_week", (q) =>
      q.eq("recordId", recordId).eq("week", week),
    )
    .unique();
}

export async function bumpWeeks(
  ctx: MutationCtx,
  recordId: RecordId,
  weeks: Iterable<IsoWeek>,
  minimumPreviousVersion = 0,
) {
  for (const week of new Set(weeks)) {
    const row = await weekVersion(ctx, recordId, week);
    const version = Math.max(row?.version ?? 0, minimumPreviousVersion) + 1;
    if (row) await ctx.db.patch("weekVersions", row._id, { version });
    else await ctx.db.insert("weekVersions", { recordId, week, version });
  }
}

export function plannedLink(
  ctx: QueryCtx,
  recordId: RecordId,
  plannedId: PlannedId,
) {
  return ctx.db
    .query("activityLinks")
    .withIndex("by_record_planned", (q) =>
      q.eq("recordId", recordId).eq("plannedId", plannedId),
    )
    .unique();
}

export function completedLink(
  ctx: QueryCtx,
  recordId: RecordId,
  activityId: ActivityId,
) {
  return ctx.db
    .query("activityLinks")
    .withIndex("by_record_activity", (q) =>
      q.eq("recordId", recordId).eq("activityId", activityId),
    )
    .unique();
}

export function entryLabel(row: Doc<"activities">) {
  return `Entry #${row.entryNumber ?? row._id}`;
}

function coachActivity(row: Doc<"activities">) {
  const { _id, type, date, minutes, intensity } = row;
  return {
    id: _id,
    entryLabel: entryLabel(row),
    type,
    date,
    minutes,
    intensity,
  };
}

function activityDetail(row: Doc<"activities">): CompletedActivity {
  return {
    ...coachActivity(row),
    version: row.version,
    start: row.start,
    notes: row.notes,
  };
}

async function plannedOutcomes(
  ctx: QueryCtx,
  recordId: RecordId,
  week: IsoWeek,
) {
  const rows = ctx.db
    .query("plannedActivities")
    .withIndex("by_record_effective_week", (q) =>
      q.eq("recordId", recordId).eq("effectiveWeek", week),
    );
  const planned = [];
  for await (const row of rows) {
    if (row.state !== "removed") planned.push(row);
  }
  planned.sort((a, b) =>
    (a.effective.date ?? "").localeCompare(b.effective.date ?? ""),
  );
  return Promise.all(
    planned.map(async (row) => {
      const link = await plannedLink(ctx, recordId, row._id);
      const completed =
        link && (await ctx.db.get("activities", link.activityId));
      const outcome = assessOutcome(
        {
          ...row.effective,
          state: row.state === "skipped" ? "skipped" : "active",
        },
        link && { activityId: link.activityId, ...link.decision },
        completed?.recordId === recordId
          ? { ...completed, id: completed._id }
          : null,
      );
      const fulfilledCount = outcome.status === "fulfilled" ? 1 : 0;
      if (fulfilledCount && row.effective.times > 1) outcome.status = "partial";
      return { row, outcome, fulfilledCount };
    }),
  );
}

export async function readFollowUps(
  ctx: QueryCtx,
  recordId: RecordId,
  week: IsoWeek,
) {
  weekBounds(week);
  const planned = await plannedOutcomes(ctx, recordId, week);
  return planned.map(({ row, outcome: { status, reason } }) => ({
    id: row._id,
    date: row.effective.date,
    localTime: row.effective.localTime,
    outcome: { status, reason },
  }));
}

function completedBetween(
  ctx: QueryCtx,
  recordId: RecordId,
  start: LocalDate,
  end: LocalDate,
) {
  return ctx.db
    .query("activities")
    .withIndex("by_record_date", (q) =>
      q.eq("recordId", recordId).gte("date", start).lte("date", end),
    );
}

async function completedWeek(
  ctx: QueryCtx,
  recordId: RecordId,
  start: LocalDate,
  end: LocalDate,
  activities?: Doc<"activities">[],
) {
  const days = new Set<string>();
  let totalActivities = 0;
  let knownMinutes = 0;
  let missingDurations = 0;
  for await (const activity of completedBetween(ctx, recordId, start, end)) {
    activities?.push(activity);
    totalActivities++;
    days.add(activity.date);
    if (activity.minutes === null) missingDurations++;
    else knownMinutes += activity.minutes;
  }
  return {
    totalActivities,
    activeDays: days.size,
    knownMinutes,
    missingDurations,
  };
}

function outcomeCounts(planned: Awaited<ReturnType<typeof plannedOutcomes>>) {
  const counts = { fulfilled: 0, partial: 0, skipped: 0, unknown: 0 };
  for (const { outcome } of planned) counts[outcome.status]++;
  return counts;
}

export async function readCoachProgress(
  ctx: QueryCtx,
  recordId: RecordId,
  {
    start,
    end,
    includePlanAdherence,
  }: {
    start: LocalDate;
    end: LocalDate;
    includePlanAdherence?: boolean;
  },
  asOf: LocalDate,
): Promise<CoachProgress> {
  const slices = splitProgressDates(start, end);
  const today = validateLocalDate(asOf);
  const weeks = await Promise.all(
    slices.map(async (slice) => {
      const { week, start, end } = slice;
      const [totals, planned] = await Promise.all([
        completedWeek(ctx, recordId, start, end),
        includePlanAdherence ? plannedOutcomes(ctx, recordId, week) : null,
      ]);
      return {
        ...slice,
        ...totals,
        open: today >= start && today <= end,
        ...(planned && {
          planAdherence: {
            ...weekBounds(week),
            counts: outcomeCounts(planned),
          },
        }),
      };
    }),
  );
  const totals = {
    totalActivities: 0,
    activeDays: 0,
    knownMinutes: 0,
    missingDurations: 0,
  };
  for (const week of weeks) {
    totals.totalActivities += week.totalActivities;
    totals.activeDays += week.activeDays;
    totals.knownMinutes += week.knownMinutes;
    totals.missingDurations += week.missingDurations;
  }
  return { ...totals, start, end, open: today >= start && today <= end, weeks };
}

async function weekFacts(
  ctx: QueryCtx,
  recordId: RecordId,
  week: IsoWeek,
  asOf: LocalDate,
  activities?: Doc<"activities">[],
) {
  const { start, end } = weekBounds(week);
  const today = validateLocalDate(asOf);
  const [completed, planned] = await Promise.all([
    completedWeek(ctx, recordId, start, end, activities),
    plannedOutcomes(ctx, recordId, week),
  ]);
  return {
    planned,
    totals: {
      week,
      start,
      end,
      open: today >= start && today <= end,
      counts: outcomeCounts(planned),
      ...completed,
    },
  };
}

function originalTiming({
  originalWeek,
  effectiveWeek,
  original,
  effective,
}: Doc<"plannedActivities">) {
  const { date, schedule, localTime } = original;
  if (
    originalWeek === effectiveWeek &&
    date === effective.date &&
    schedule === effective.schedule &&
    localTime === effective.localTime
  )
    return undefined;
  return { week: originalWeek, date, schedule, localTime };
}

export async function readCheckIn(
  ctx: QueryCtx,
  recordId: RecordId,
  week: IsoWeek,
  asOf: LocalDate,
) {
  const { totals, planned } = await weekFacts(ctx, recordId, week, asOf);
  return {
    ...totals,
    planned: planned.map(({ row, outcome: { status, reason } }) => {
      const { date, type, schedule, localTime } = row.effective;
      return {
        date,
        type,
        schedule,
        localTime,
        originalTiming: originalTiming(row),
        outcome: { status, reason },
      };
    }),
  };
}

async function movesOut(ctx: QueryCtx, recordId: RecordId, week: IsoWeek) {
  const original = ctx.db
    .query("plannedActivities")
    .withIndex("by_record_original_week", (q) =>
      q.eq("recordId", recordId).eq("originalWeek", week),
    );
  const moved = [];
  for await (const row of original) {
    if (row.state !== "removed" && row.effectiveWeek !== week) {
      moved.push({
        id: row._id,
        type: row.effective.type,
        week: row.effectiveWeek,
        date: row.effective.date,
      });
    }
  }
  return moved;
}

async function weekDetails(
  ctx: QueryCtx,
  recordId: RecordId,
  week: IsoWeek,
  asOf: LocalDate,
  activities?: Doc<"activities">[],
) {
  const [{ totals, planned }, rescheduled] = await Promise.all([
    weekFacts(ctx, recordId, week, asOf, activities),
    movesOut(ctx, recordId, week),
  ]);
  const plan = planned.map(({ row, outcome, fulfilledCount }) => ({
    id: row._id,
    ...row.effective,
    fulfilledCount,
    outcome,
  }));
  return { totals, planned: plan, rescheduled };
}

export async function readCoachWeek(
  ctx: QueryCtx,
  recordId: RecordId,
  week: IsoWeek,
  asOf: LocalDate,
) {
  const activities: Doc<"activities">[] = [];
  const [{ totals, planned, rescheduled }, plan] = await Promise.all([
    weekDetails(ctx, recordId, week, asOf, activities),
    ctx.db
      .query("weeklyPlans")
      .withIndex("by_record_week", (q) =>
        q.eq("recordId", recordId).eq("week", week),
      )
      .unique(),
  ]);
  const declinedSubstitutions: Infer<
    typeof coachWeekValidator
  >["declinedSubstitutions"] = [];
  for (const { id: plannedId } of planned) {
    for await (const {
      _id: declineId,
      activityId,
      sourceTurnId,
    } of declinesForPlan(ctx, recordId, plannedId)) {
      const completed = await ctx.db.get("activities", activityId);
      if (completed?.recordId === recordId)
        declinedSubstitutions.push({
          plannedId,
          activityId,
          declineId,
          sourceTurnId,
        });
    }
  }
  return {
    ...totals,
    hasPlan: plan !== null,
    declinedSubstitutions,
    planned,
    activities: activities.map(coachActivity),
    rescheduled: rescheduled.length,
  };
}

async function readWeekOverview(
  ctx: QueryCtx,
  recordId: RecordId,
  week: IsoWeek,
  asOf: LocalDate,
  activities?: Doc<"activities">[],
): Promise<WeekOverview> {
  const [{ totals, planned, rescheduled }, version, plan] = await Promise.all([
    weekDetails(ctx, recordId, week, asOf, activities),
    weekVersion(ctx, recordId, week),
    ctx.db
      .query("weeklyPlans")
      .withIndex("by_record_week", (q) =>
        q.eq("recordId", recordId).eq("week", week),
      )
      .unique(),
  ]);
  return {
    ...totals,
    revision: version?.version ?? 0,
    hasPlan: plan !== null,
    planned,
    rescheduled: rescheduled.map(({ id }) => id),
    ...(rescheduled.length > 0 && { rescheduledDetails: rescheduled }),
  };
}

export const get = query({
  args: { week: v.string(), asOf: v.string() },
  returns: thisWeekValidator,
  handler: async (ctx, { week, asOf }): Promise<WeekSummary> => {
    const record = await requireActiveRecord(ctx);
    const activities: Doc<"activities">[] = [];
    const overview = await readWeekOverview(
      ctx,
      record._id,
      week,
      asOf,
      activities,
    );
    return { ...overview, activities: activities.map(activityDetail) };
  },
});

export const overview = query({
  args: { recordId: v.id("records"), week: v.string(), asOf: v.string() },
  returns: weekOverviewValidator,
  handler: async (ctx, { recordId, week, asOf }) => {
    const record = await requireActiveRecord(ctx, recordId);
    return readWeekOverview(ctx, record._id, week, asOf);
  },
});

export const listActivities = query({
  args: {
    recordId: v.id("records"),
    week: v.string(),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(editableActivity),
  handler: async (ctx, { recordId, week, paginationOpts }) => {
    const record = await requireActiveRecord(ctx, recordId);
    const { start, end } = weekBounds(week);
    const result = await completedBetween(ctx, record._id, start, end).paginate(
      {
        ...paginationOpts,
        numItems: Math.min(paginationOpts.numItems, 20),
        maximumRowsRead: 20,
      },
    );
    return { ...result, page: result.page.map(activityDetail) };
  },
});
