import { weekOf } from "./domain/calendar";
import { expect, onTestFinished, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import {
  assessOutcome,
  needsFollowUp,
  type PlannedDraft,
  validatePlannedDraft,
} from "./domain/outcomes";
import type { PlanChange } from "./proposals";
import {
  reviewRemoval,
  newPilot,
  startFixtureRecord,
  startFixtureWork,
} from "./test.setup";
import { seedWeek45 } from "./weekFixtures";
import { readFollowUps, readCoachWeek, readCoachProgress } from "./weekly";

const asOf = "2026-12-20";
const week = "2026-W51";

test("Week totals cover every activity while editable details are paginated", async () => {
  const { t, alice, bob } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const otherRecord = await startFixtureRecord(bob);
  await t.run(async (ctx) => {
    for (let index = 0; index < 23; index++) {
      await ctx.db.insert("activities", {
        recordId,
        pillar: "movement",
        week,
        type: `Fictional walk ${index + 1}`,
        date: index < 21 ? "2026-12-14" : "2026-12-18",
        minutes: index % 5 === 0 ? null : 15,
        version: 1,
        notes: "Fictional activity note",
      });
    }
    for (const entry of [
      { recordId, date: "2026-12-13" },
      { recordId, date: "2026-12-21" },
      { recordId: otherRecord, date: "2026-12-14" },
    ]) {
      await ctx.db.insert("activities", {
        ...entry,
        pillar: "movement",
        week: weekOf(entry.date),
        type: "Dance",
        minutes: 30,
        version: 1,
      });
    }
  });

  const args = { recordId, week };
  const readPage = (cursor: string | null) =>
    alice.query(api.weekly.listActivities, {
      ...args,
      paginationOpts: { cursor, numItems: 100 },
    });
  const [overview, oldWeek, first] = await Promise.all([
    alice.query(api.weekly.overview, { ...args, asOf }),
    alice.query(api.weekly.get, { week, asOf }),
    readPage(null),
  ]);
  const { activities: oldDetails, ...oldOverview } = oldWeek;
  expect(overview).toEqual(oldOverview);
  expect(overview).toMatchObject({
    totalActivities: 23,
    knownMinutes: 270,
    activeDays: 2,
    missingDurations: 5,
  });
  expect(first.page).toHaveLength(20);
  expect(first.isDone).toBe(false);
  const second = await readPage(first.continueCursor);
  expect(second.isDone).toBe(true);
  expect([...first.page, ...second.page]).toEqual(oldDetails);
  await expect(
    bob.query(api.weekly.listActivities, {
      ...args,
      paginationOpts: { cursor: null, numItems: 20 },
    }),
  ).rejects.toThrow("ACTIVE_RECORD_REQUIRED");
});

test("a fallback linked under an old condition needs follow-up", () => {
  const id = "activity" as import("./activities").ActivityId;
  const planned: PlannedDraft = {
    type: "Walk",
    pillar: "movement",
    goalIds: [],
    times: 1,
    criteria: { kind: "minutes", minutes: 30, intensity: "moderate" },
    date: "2026-12-18",
    schedule: "Morning",
    fallback: {
      condition: "heat",
      type: "Indoor walk",
      criteria: { kind: "minutes", minutes: 10 },
    },
  };
  const outcome = assessOutcome(
    planned,
    { basis: "fallback", condition: "rain", activityId: id },
    {
      id,
      pillar: "movement",
      type: "Indoor walk",
      date: "2026-12-18",
      minutes: 10,
    },
  );
  expect(outcome).toEqual({
    status: "unknown",
    reason: "incompatible_link",
    activityId: id,
  });
  expect(needsFollowUp(outcome)).toBe(true);
});

async function plannedWeek(
  date: string | null = asOf,
  overrides: Partial<
    Extract<PlanChange, { kind: "addActivity" }>["activity"]
  > = {},
) {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime(new Date("2026-12-20T18:00:00Z"));
  const { alice } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const turn = { recordId, conversationId: "weekly", turnId: "" };
  let sequence = 0;
  async function accept(change: PlanChange) {
    turn.turnId = String(++sequence);
    await startFixtureWork(alice, {
      ...turn,
      consentVersion: 1,
      sequence,
    });
    const { id } = await alice.mutation(internal.proposals.offer, {
      ...turn,
      reason: "Schedule",
      change,
    });
    const receipt = await alice.mutation(api.proposals.respond, {
      recordId,
      proposalId: id,
      decision: "accept",
    });
    expect(receipt.state).toBe("applied");
  }
  const original = {
    type: "Walk",
    minutes: 20,
    intensity: "moderate",
    date,
    schedule: "Morning",
    localTime: "09:00",
    fallback: { condition: "rain", type: "Indoor walk", minutes: 10 },
    ...overrides,
  };
  await accept({ kind: "createWeek", week, activities: [original] });
  const details = (which = week) =>
    alice.query(api.weekly.get, { week: which, asOf });
  const plannedId = (await details()).planned[0].id;
  return {
    alice,
    recordId,
    plannedId,
    original,
    accept,
    details,
    revise: (patch: Extract<PlanChange, { kind: "reviseActivity" }>["patch"]) =>
      accept({ kind: "reviseActivity", plannedId, patch }),
    summary: (which = week) =>
      alice.query(internal.coachTurns.week, { ...turn, week: which, asOf }),
    checkIn: async (which = week) =>
      (
        await alice.query(internal.coachingFacts.readReview, {
          ...turn,
          week: which,
          asOf,
        })
      ).summary,
    followUps: () => alice.query((ctx) => readFollowUps(ctx, recordId, week)),
    enableDaily: () =>
      alice.mutation(api.reminders.update, {
        recordId,
        timeZone: "America/Chicago",
        daily: { enabled: true },
        weekly: { enabled: false, weekday: 7, time: "18:00" },
      }),
    eligible: () => alice.query(internal.reminders.eligible, turn),
  };
}

test("the four weekly views share outcomes and select just their own facts after a date change", async () => {
  const {
    alice,
    recordId,
    plannedId,
    original,
    revise,
    details,
    summary,
    checkIn,
    followUps,
  } = await plannedWeek();
  const date = "2026-12-19";
  await revise({ date });
  const activity = { type: "Walk", minutes: 20, intensity: "moderate", date };
  const extra = { notes: "Test note", start: "09:05" };
  const { activityId } = await alice.mutation(api.activities.log, {
    recordId,
    plannedId,
    activity: { ...activity, ...extra },
    submissionId: "walk",
  });
  const totals = {
    week,
    start: "2026-12-14",
    end: asOf,
    open: true,
    completedCount: 1,
    undatedCount: 0,
    excludedUndatedCount: 0,
    recorded: true,
    totalActivities: 1,
    activeDays: 1,
    knownMinutes: 20,
    missingDurations: 0,
    counts: { fulfilled: 1, partial: 0, skipped: 0, unknown: 0 },
  };
  const planned = [
    {
      type: original.type,
      localTime: original.localTime,
      schedule: original.schedule,
      pillar: "movement",
      goalIds: [],
      times: 1,
      criteria: { kind: "minutes", minutes: 20, intensity: "moderate" },
      fallback: {
        condition: "rain",
        type: "Indoor walk",
        criteria: { kind: "minutes", minutes: 10 },
      },
      fulfilledCount: 1,
      date,
      id: plannedId,
      outcome: { status: "fulfilled", activityId },
    },
  ];
  const completed = {
    ...activity,
    pillar: "movement",
    week,
    id: activityId,
    entryLabel: expect.stringMatching(/^Entry #\d+$/),
  };
  expect(await details()).toStrictEqual({
    revision: expect.any(Number),
    hasPlan: true,
    ...totals,
    planned,
    rescheduled: [],
    activities: [{ ...completed, ...extra, version: 1 }],
  });
  expect(await summary()).toStrictEqual({
    ...totals,
    hasPlan: true,
    declinedSubstitutions: [],
    planned,
    rescheduled: 0,
    activities: [completed],
  });
  const timing = { schedule: original.schedule, localTime: original.localTime };
  expect(await checkIn()).toStrictEqual({
    ...totals,
    planned: [
      {
        ...timing,
        pillar: "movement",
        times: 1,
        fulfilledCount: 1,
        type: original.type,
        date,
        outcome: { status: "fulfilled" },
        originalTiming: { week, date: asOf, ...timing },
      },
    ],
  });
  expect(await followUps()).toStrictEqual([
    {
      id: plannedId,
      date,
      localTime: original.localTime,
      outcome: { status: "fulfilled" },
    },
  ]);

  vi.setSystemTime(new Date("2026-12-21T13:00:00Z"));
  await alice.mutation(api.activities.correct, {
    recordId,
    activityId,
    expectedVersion: 1,
    activity: { ...activity, date: "2026-12-21" },
  });
  for (const view of [details, summary, checkIn]) {
    expect(await view()).toMatchObject({
      knownMinutes: 0,
      totalActivities: 0,
      counts: { fulfilled: 1 },
    });
    expect(await view("2026-W52")).toMatchObject({
      knownMinutes: 20,
      totalActivities: 1,
      counts: { fulfilled: 0 },
    });
  }
});

test("a check-in distinguishes time and schedule changes from a duration change", async () => {
  const { revise, checkIn } = await plannedWeek();
  const originalTiming = {
    week,
    date: asOf,
    localTime: "09:00",
    schedule: "Morning",
  };
  await revise({ localTime: "10:00" });
  expect((await checkIn()).planned[0]).toMatchObject({
    localTime: "10:00",
    originalTiming,
  });
  await revise({ localTime: "09:00", schedule: "After breakfast" });
  expect((await checkIn()).planned[0]).toMatchObject({
    schedule: "After breakfast",
    originalTiming,
  });
  await revise({ schedule: "Morning", minutes: 40 });
  expect((await checkIn()).planned[0]).not.toHaveProperty("originalTiming");
});

test("an open day stays in the latest agreed week and a full reversal clears the move", async () => {
  const {
    plannedId,
    revise,
    details,
    summary,
    checkIn,
    enableDaily,
    eligible,
  } = await plannedWeek(null);
  const next = "2026-W52";
  await enableDaily();
  await revise({ date: "2026-12-21" });
  vi.setSystemTime(new Date("2026-12-21T13:00:00Z"));
  expect(await eligible()).toHaveLength(1);
  await revise({ date: null });
  expect(await eligible()).toEqual([]);
  expect(await details()).toMatchObject({
    planned: [],
    rescheduled: [plannedId],
  });
  expect(await summary()).toMatchObject({ planned: [], rescheduled: 1 });
  expect(await checkIn()).toMatchObject({
    planned: [],
    counts: { unknown: 0 },
  });
  expect(await checkIn(next)).toMatchObject({
    planned: [{ date: null, originalTiming: { week, date: null } }],
    counts: { unknown: 1 },
  });
  await revise({ date: asOf });
  await revise({ date: null });
  expect(await details()).toMatchObject({
    planned: [{ id: plannedId, date: null }],
    rescheduled: [],
  });
  expect((await checkIn()).planned[0]).not.toHaveProperty("originalTiming");
  expect((await checkIn(next)).planned).toEqual([]);
});

const indoorWalk = { type: "Indoor walk", minutes: 10, date: asOf };

test("logging a planned attempt cannot count an unconfirmed fallback", async () => {
  const { alice, recordId, plannedId, details, enableDaily, eligible } =
    await plannedWeek();
  await enableDaily();
  await expect(
    alice.mutation(api.activities.log, {
      recordId,
      plannedId,
      requirePlannedMatch: true,
      activity: indoorWalk,
      submissionId: "planned-walk",
    }),
  ).rejects.toThrow("PLAN_MATCH_UNAVAILABLE");
  expect((await details()).totalActivities).toBe(0);
  expect(await eligible()).toHaveLength(1);
});

test("five minutes is partial for an attempt and fulfills an agreed fallback", async () => {
  const targets = {
    minutes: 30,
    fallback: { condition: "rain", type: "Indoor walk", minutes: 5 },
  };
  const attemptFixture = await plannedWeek(asOf, targets);
  await attemptFixture.alice.mutation(api.activities.log, {
    recordId: attemptFixture.recordId,
    plannedId: attemptFixture.plannedId,
    requirePlannedMatch: true,
    activity: { type: "Walk", minutes: 5, date: asOf },
    submissionId: "short-attempt",
  });
  const attemptWeek = await attemptFixture.details();
  const attempt = attemptWeek.planned[0].outcome;

  const fallbackFixture = await plannedWeek(asOf, targets);
  const { recordId, plannedId, accept, details } = fallbackFixture;
  const { activityId } = await fallbackFixture.alice.mutation(
    api.activities.log,
    {
      recordId,
      activity: {
        type: "Indoor walk",
        minutes: 5,
        intensity: "light",
        date: asOf,
      },
      submissionId: "short-fallback",
    },
  );
  const unconfirmed = (await details()).planned[0].outcome;
  await accept({
    kind: "linkActivity",
    plannedId,
    activityId,
    basis: "fallback",
  });
  const fallbackWeek = await details();
  const confirmed = fallbackWeek.planned[0].outcome;

  expect([attempt.status, unconfirmed.status, confirmed.status]).toEqual([
    "partial",
    "unknown",
    "fulfilled",
  ]);
  expect([attemptWeek.knownMinutes, fallbackWeek.knownMinutes]).toEqual([5, 5]);
});

test("correcting an attempt to a fallback restores follow-up until confirmed", async () => {
  const { alice, recordId, plannedId, checkIn, accept, enableDaily, eligible } =
    await plannedWeek();
  await enableDaily();
  const { activityId } = await alice.mutation(api.activities.log, {
    recordId,
    plannedId,
    requirePlannedMatch: true,
    activity: { type: "Walk", minutes: 20, date: asOf },
    submissionId: "planned-walk",
  });
  expect(await eligible()).toEqual([]);
  await alice.mutation(api.activities.correct, {
    recordId,
    activityId,
    expectedVersion: 1,
    activity: indoorWalk,
  });
  expect((await checkIn()).planned[0].outcome).toEqual({
    status: "unknown",
    reason: "incompatible_link",
  });
  expect(await eligible()).toHaveLength(1);
  await accept({
    kind: "linkActivity",
    plannedId,
    activityId,
    replaceActivityId: activityId,
    basis: "fallback",
  });
  expect((await checkIn()).planned[0].outcome).toEqual({ status: "fulfilled" });
  expect(await eligible()).toEqual([]);
});

test("correcting a substitution reopens follow-up and an untimed attempt settles it", async () => {
  const { alice, recordId, plannedId, accept, checkIn, enableDaily, eligible } =
    await plannedWeek();
  await enableDaily();
  const dance = { type: "Dance", minutes: 20, date: asOf };
  const { activityId } = await alice.mutation(api.activities.log, {
    recordId,
    activity: dance,
    submissionId: "dance",
  });
  await accept({
    kind: "linkActivity",
    plannedId,
    activityId,
    basis: "substitution",
  });
  expect(await eligible()).toEqual([]);
  await alice.mutation(api.activities.correct, {
    recordId,
    activityId,
    expectedVersion: 1,
    activity: { ...dance, minutes: 25 },
  });
  expect(await eligible()).toHaveLength(1);
  expect((await checkIn()).planned[0].outcome).toEqual({
    status: "unknown",
    reason: "incompatible_link",
  });
  const walk = await alice.mutation(api.activities.log, {
    recordId,
    activity: { type: "Walk", minutes: null, date: asOf },
    submissionId: "walk",
  });
  await accept({
    kind: "linkActivity",
    plannedId,
    activityId: walk.activityId,
    basis: "attempt",
  });
  expect((await checkIn()).planned[0].outcome).toEqual({
    status: "unknown",
    reason: "untimed_attempt",
  });
  expect(await eligible()).toEqual([]);
});

test("a week's known minutes are independent of its plan outcomes", async () => {
  const { t, alice, bob } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const { fridayId, danceId } = await seedWeek45(t, recordId);
  const args = { week, asOf };
  const summary = await alice.query(api.weekly.get, args);
  expect(summary).toMatchObject({
    counts: { fulfilled: 1, partial: 1, skipped: 0, unknown: 1 },
    knownMinutes: 45,
    totalActivities: 3,
    missingDurations: 0,
    activeDays: 3,
    open: true,
  });
  const friday = summary.planned.find(({ id }) => id === fridayId)!;
  expect(friday.outcome).toEqual({ status: "unknown", reason: "no_link" });
  const dance = summary.activities.find(({ id }) => id === danceId)!;
  const link = { basis: "attempt" as const, activityId: danceId };
  const untimed = assessOutcome(friday, link, {
    ...dance,
    type: "WALK",
    minutes: null,
  });
  expect(untimed).toMatchObject({
    status: "unknown",
    reason: "untimed_attempt",
  });
  expect(needsFollowUp(untimed)).toBe(false);
  const incompatible = assessOutcome(friday, link, dance);
  expect(incompatible).toMatchObject({
    status: "unknown",
    reason: "incompatible_link",
  });
  expect(needsFollowUp(incompatible)).toBe(true);

  await startFixtureRecord(bob);
  await expect(bob.query(api.weekly.get, args)).resolves.toMatchObject({
    planned: [],
    activities: [],
  });
  await expect(t.query(api.weekly.get, args)).rejects.toThrow(
    "SIGN_IN_REQUIRED",
  );
});

test("the same planned activity moves to a new week", async () => {
  const { plannedId, revise, details } = await plannedWeek();
  await revise({ date: "2026-12-21" });
  const origin = await details();
  const destination = await details("2026-W52");
  expect(origin.rescheduled).toContain(plannedId);
  expect(origin.rescheduledDetails).toEqual([
    {
      id: plannedId,
      type: "Walk",
      week: "2026-W52",
      date: "2026-12-21",
    },
  ]);
  expect(origin.planned).toEqual([]);
  expect(destination.planned.map(({ id }) => id)).toEqual([plannedId]);
  expect(origin.counts.unknown + destination.counts.unknown).toBe(1);
});

test("the weekly projection tracks substitutions through edits and removal", async () => {
  const { t, alice } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const { fridayId, danceId } = await seedWeek45(t, recordId);
  const summary = () => alice.query(api.weekly.get, { week, asOf });
  const initial = await summary();
  const { id, version, entryLabel, ...activity } = initial.activities.find(
    (item) => item.id === danceId,
  )!;
  const turn = { recordId, conversationId: "weekly", turnId: "link" };
  await startFixtureWork(alice, {
    ...turn,
    consentVersion: 1,
    sequence: 1,
  });
  const proposal = await alice.mutation(internal.proposals.offer, {
    ...turn,
    reason: "Alternative",
    change: {
      kind: "linkActivity",
      plannedId: fridayId,
      activityId: danceId,
      basis: "substitution",
    },
  });
  await alice.mutation(api.proposals.respond, {
    recordId,
    proposalId: proposal.id,
    decision: "accept",
  });
  const inputs = { recordId, activityId: id, expectedVersion: version };
  await alice.mutation(api.activities.correct, {
    ...inputs,
    activity: { ...activity, notes: "New note" },
  });
  await expect(summary()).resolves.toMatchObject({
    counts: { fulfilled: 2, partial: 1 },
    knownMinutes: 45,
  });
  await alice.mutation(api.activities.correct, {
    ...inputs,
    expectedVersion: version + 1,
    activity: { ...activity, minutes: 26 },
  });
  expect(
    (await summary()).planned.find((planned) => planned.id === fridayId)
      ?.outcome,
  ).toMatchObject({ status: "unknown", reason: "incompatible_link" });
  await alice.mutation(
    api.activities.remove,
    await reviewRemoval(alice, {
      recordId,
      activityId: id,
    }),
  );
  const after = await summary();
  expect(
    after.planned.find((planned) => planned.id === fridayId)?.outcome,
  ).toEqual({ status: "unknown", reason: "no_link" });
  expect(after).toMatchObject({ knownMinutes: 20, totalActivities: 2 });
});

test("an explicitly timed plan validates its local wall time", () => {
  const draft: PlannedDraft = {
    type: "Walk",
    pillar: "movement",
    goalIds: [],
    times: 1,
    criteria: { kind: "minutes", minutes: 10, intensity: "moderate" },
    date: null,
    schedule: "Before breakfast",
  };
  expect(validatePlannedDraft({ ...draft, localTime: "06:30" })).toMatchObject({
    localTime: "06:30",
  });
  expect(() => validatePlannedDraft({ ...draft, localTime: "24:00" })).toThrow(
    "INVALID_LOCAL_TIME",
  );
});

test("deleting a record purges private plan data", async () => {
  vi.useFakeTimers();
  try {
    const { t, alice } = await newPilot();
    const recordId = await startFixtureRecord(alice);
    const { mondayId } = await seedWeek45(t, recordId);
    await t.run(async ({ db }) => {
      const monday = (await db.get("plannedActivities", mondayId))!;
      await db.insert("planRevisions", {
        recordId,
        plannedId: mondayId,
        effective: monday.effective,
        effectiveWeek: week,
        state: "active",
        version: 2,
      });
    });
    const preview = await alice.query(api.records.previewDeletion, {
      recordId,
    });
    expect(preview.counts).toEqual({
      records: 1,
      activities: 3,
      weeklyPlans: 1,
      plannedActivities: 3,
    });
    await alice.mutation(api.records.confirmDeletion, {
      recordId,
      revision: preview.revision,
    });
    await expect(alice.query(api.weekly.get, { week, asOf })).rejects.toThrow(
      "ACTIVE_RECORD_REQUIRED",
    );
    await t.mutation(internal.records.purge, { recordId });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const ownedTables = [
      "weeklyPlans",
      "plannedActivities",
      "planRevisions",
      "activityLinks",
      "weekVersions",
    ] as const;
    await t.run(async ({ db }) => {
      for (const table of ownedTables)
        expect(await db.query(table).collect()).toEqual([]);
    });
  } finally {
    vi.useRealTimers();
  }
});

async function progressFixture() {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime(new Date("2026-12-21T04:00:00Z"));
  const { t, alice, bob } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const bobRecordId = await startFixtureRecord(bob);
  await seedWeek45(t, recordId);
  for (const [type, minutes] of [
    ["Walk", null],
    ["Stretch", 5],
  ] as const) {
    await alice.mutation(api.activities.log, {
      recordId,
      activity: { type, minutes, date: asOf },
      submissionId: `progress-${type}`,
    });
  }
  await bob.mutation(api.activities.log, {
    recordId: bobRecordId,
    activity: { type: "Dance", minutes: 30, date: "2026-12-17" },
    submissionId: "progress-bob",
  });
  const turn = { recordId, conversationId: "progress", turnId: "1" };
  const reserved = await alice.mutation(internal.coachTurns.reserve, {
    ...turn,
    consentVersion: 1,
    sequence: 1,
  });
  expect(reserved).toMatchObject({ today: asOf });
  const progress = (
    start: string,
    end: string,
    options: { includePlanAdherence?: boolean; asOf?: string } = {},
  ) =>
    alice.query(internal.coachTurns.progress, {
      ...turn,
      start,
      end,
      asOf,
      ...options,
    });
  return { alice, bob, turn, progress };
}

test("progress clips activity totals and labels adherence with the full week", async () => {
  const { progress } = await progressFixture();
  const totals = {
    start: "2026-12-16",
    end: "2026-12-20",
    open: true,
    completedCount: 4,
    undatedCount: 0,
    excludedUndatedCount: 0,
    totalActivities: 4,
    activeDays: 3,
    knownMinutes: 40,
    missingDurations: 1,
  };
  expect(
    await progress(totals.start, totals.end, { includePlanAdherence: true }),
  ).toStrictEqual({
    ...totals,
    weeks: [
      {
        ...totals,
        recorded: true,
        week,
        planAdherence: {
          start: "2026-12-14",
          end: "2026-12-20",
          counts: { fulfilled: 1, partial: 1, skipped: 0, unknown: 1 },
        },
      },
    ],
  });
  expect(await progress(totals.start, totals.end)).toStrictEqual({
    ...totals,
    weeks: [{ ...totals, recorded: true, week }],
  });
});

test("progress returns empty weeks and enforces the inclusive 84-day bound", async () => {
  const { progress } = await progressFixture();
  const result = await progress("2026-09-28", asOf);
  expect(result).toMatchObject({
    totalActivities: 5,
    activeDays: 4,
    knownMinutes: 50,
    missingDurations: 1,
  });
  expect(result.weeks.map((row) => row.week)).toEqual(
    Array.from({ length: 12 }, (_, index) => `2026-W${40 + index}`),
  );
  for (const row of result.weeks.slice(0, 11)) {
    expect(row).toMatchObject({
      open: false,
      totalActivities: 0,
      activeDays: 0,
      knownMinutes: 0,
      missingDurations: 0,
    });
  }
  await expect(progress("2026-09-27", asOf)).rejects.toThrow(
    "PROGRESS_RANGE_TOO_LONG",
  );
  await expect(progress(asOf, "2026-09-28")).rejects.toThrow(
    "INVALID_PROGRESS_RANGE",
  );
  await expect(progress("2026-02-30", asOf)).rejects.toThrow("INVALID_DATE");

  const rolling = await progress("2026-09-29", "2026-12-21");
  expect(rolling.weeks).toHaveLength(13);
  expect(rolling.weeks[0]).toMatchObject({
    week: "2026-W40",
    start: "2026-09-29",
    end: "2026-10-04",
  });
  expect(rolling.weeks.at(-1)).toMatchObject({
    week: "2026-W52",
    start: "2026-12-21",
    end: "2026-12-21",
    open: false,
  });
});

test("progress partitions dates across the ISO week year", async () => {
  const { progress } = await progressFixture();
  const result = await progress("2026-12-30", "2027-01-05", {
    asOf: "2027-01-05",
  });
  expect(result.open).toBe(true);
  expect(result.weeks).toMatchObject([
    { week: "2026-W53", start: "2026-12-30", end: "2027-01-03", open: false },
    { week: "2027-W01", start: "2027-01-04", end: "2027-01-05", open: true },
  ]);

  const last = "9999-12-31";
  expect(
    await progress(last, last, { asOf: last, includePlanAdherence: true }),
  ).toMatchObject({
    open: true,
    weeks: [
      {
        week: "9999-W52",
        start: last,
        end: last,
        open: true,
        planAdherence: {
          start: "9999-12-27",
          end: last,
          counts: { fulfilled: 0, partial: 0, skipped: 0, unknown: 0 },
        },
      },
    ],
  });
});

test("progress requires the active record and a running turn", async () => {
  const { alice, bob, turn, progress } = await progressFixture();
  await expect(
    bob.query(internal.coachTurns.progress, {
      ...turn,
      start: asOf,
      end: asOf,
      asOf,
    }),
  ).rejects.toThrow("ACTIVE_RECORD_REQUIRED");
  await alice.mutation(internal.coachTurns.finish, { ...turn, failed: false });
  await expect(progress(asOf, asOf)).rejects.toThrow("TURN_CLOSED");
});

test("one fulfilled occasion counts as partial for a two-occasion plan", async () => {
  const { alice, recordId, plannedId, details, summary } = await plannedWeek(
    null,
    { times: 2 },
  );
  await alice.mutation(api.activities.log, {
    recordId,
    plannedId,
    submissionId: "one",
    activity: { type: "Walk", date: asOf, minutes: 20 },
  });
  for (const view of [await details(), await summary()]) {
    expect(view.counts).toMatchObject({ partial: 1, fulfilled: 0 });
    expect(view.planned[0]).toMatchObject({
      times: 2,
      fulfilledCount: 1,
      outcome: { status: "partial" },
    });
  }
});

test("undated actions survive pagination without inventing active days", async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime(new Date("2026-12-20T18:00:00Z"));
  const { t, alice } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const ids = [];
  for (const activity of [
    {
      type: "Lunch",
      pillar: "nutrition",
      date: null,
      week,
      notes: "private lunch note",
      minutes: 25,
    },
    {
      type: "Squats",
      pillar: "movement",
      date: "2026-12-15",
      repsBySet: [10, 10] as number[],
    },
    { type: "Walk", date: "2026-12-16", minutes: 5 },
  ] as const) {
    const saved = await alice.mutation(api.activities.log, {
      recordId,
      submissionId: activity.type,
      activity,
    });
    ids.push(saved.activityId);
  }
  const full = await alice.query(api.weekly.overview, { recordId, week, asOf });
  const first = await alice.query(api.weekly.listActivities, {
    recordId,
    week,
    paginationOpts: { cursor: null, numItems: 1 },
  });
  expect(first.page[0]).toMatchObject({
    type: "Lunch",
    date: null,
    week,
    notes: "private lunch note",
  });
  expect(first.isDone).toBe(false);
  const rest = await alice.query(api.weekly.listActivities, {
    recordId,
    week,
    paginationOpts: { cursor: first.continueCursor, numItems: 3 },
  });
  expect(rest.isDone).toBe(true);
  expect([...first.page, ...rest.page].map((row) => row.id)).toEqual(ids);
  const [progress, interior, coachWeek] = await t.run((ctx) =>
    Promise.all([
      readCoachProgress(
        ctx,
        recordId,
        { start: "2026-12-07", end: asOf },
        asOf,
      ),
      readCoachProgress(
        ctx,
        recordId,
        { start: "2026-12-17", end: "2026-12-18" },
        asOf,
      ),
      readCoachWeek(ctx, recordId, week, asOf),
    ]),
  );
  expect(full).toMatchObject({
    recorded: true,
    completedCount: 3,
    undatedCount: 1,
    totalActivities: 2,
    activeDays: 2,
    knownMinutes: 5,
    missingDurations: 1,
  });
  expect(progress.weeks.map((w) => w.recorded)).toEqual([false, true]);
  expect(interior.completedCount).toBe(0);
  expect(interior.excludedUndatedCount).toBe(1);
  expect(interior.weeks[0].recorded).toBe(true);
  expect(JSON.stringify(coachWeek)).not.toContain("private lunch note");
});

test("an undated strength attempt can fulfill a plan without adding any active day or minutes", async () => {
  const { alice, recordId, plannedId, details, summary } = await plannedWeek(
    null,
    {
      type: "Squats",
      minutes: undefined,
      intensity: undefined,
      fallback: undefined,
      criteria: { kind: "strength", sets: 2, reps: 10 },
    },
  );
  const activity = {
    type: "Squats",
    pillar: "movement" as const,
    date: null,
    week,
    repsBySet: [10, 10],
  };
  const { activityId } = await alice.mutation(api.activities.log, {
    recordId,
    plannedId,
    requirePlannedMatch: true,
    submissionId: "squats",
    activity,
  });
  expect(await details()).toMatchObject({
    counts: { fulfilled: 1 },
    activeDays: 0,
    knownMinutes: 0,
    totalActivities: 1,
    missingDurations: 1,
    undatedCount: 1,
  });
  expect((await summary()).activities[0]).toMatchObject(activity);
  await alice.mutation(api.activities.correct, {
    recordId,
    activityId,
    expectedVersion: 1,
    activity: { ...activity, repsBySet: [10] },
  });
  expect(await summary()).toMatchObject({
    counts: { partial: 1 },
    activeDays: 0,
    knownMinutes: 0,
    totalActivities: 1,
    missingDurations: 1,
  });
});

test("recorded weeks include empty plans and moved assignments when plan progress is omitted", async () => {
  const { alice, recordId, revise } = await plannedWeek();
  await revise({ date: "2026-12-21" });
  await alice.mutation(async (ctx) => {
    await ctx.db.insert("weeklyPlans", { recordId, week: "2026-W50" });
  });
  const progress = await alice.query((ctx) =>
    readCoachProgress(
      ctx,
      recordId,
      { start: "2026-12-07", end: "2026-12-27" },
      asOf,
    ),
  );
  expect(progress.weeks.map((w) => w.recorded)).toEqual([true, true, true]);
  expect(progress.completedCount).toBe(0);
});

test("a timed strength session with unknown reps keeps the duration in Week, Coach and check-in", async () => {
  const { alice, recordId, plannedId, details, summary, checkIn } =
    await plannedWeek(asOf, {
      type: "Squats",
      minutes: undefined,
      intensity: undefined,
      fallback: undefined,
      criteria: { kind: "strength", sets: 2, reps: 10 },
    });
  await alice.mutation(api.activities.log, {
    recordId,
    plannedId,
    requirePlannedMatch: true,
    submissionId: "strength",
    activity: {
      type: "Squats",
      pillar: "movement",
      date: asOf,
      minutes: 20,
      repsBySet: [10, null],
    },
  });
  for (const read of [details, summary, checkIn]) {
    expect(await read()).toMatchObject({
      knownMinutes: 20,
      missingDurations: 0,
      planned: [{ outcome: { status: "unknown", reason: "missing_reps" } }],
    });
  }
});

test("readReview alone distinguishes two of three sleep actions from a lunch", async () => {
  const { alice, recordId, plannedId, accept, checkIn } = await plannedWeek(
    null,
    {
      type: "Phone away",
      pillar: "sleep",
      times: 3,
      minutes: undefined,
      intensity: undefined,
      criteria: { kind: "done" },
      fallback: undefined,
    },
  );
  await accept({
    kind: "addActivity",
    week,
    activity: {
      type: "Lunch",
      pillar: "nutrition",
      date: null,
      schedule: "",
      criteria: { kind: "done" },
    },
  });
  for (const submissionId of ["one", "two"])
    await alice.mutation(api.activities.log, {
      recordId,
      plannedId,
      submissionId,
      activity: { type: "Phone away", pillar: "sleep", date: asOf },
    });
  expect((await checkIn()).planned).toMatchObject([
    {
      pillar: "sleep",
      times: 3,
      fulfilledCount: 2,
      outcome: { status: "partial" },
    },
    {
      pillar: "nutrition",
      times: 1,
      fulfilledCount: 0,
      outcome: { status: "unknown" },
    },
  ]);
});

test("substitution follows timing changes but requires the approved action and measure", async () => {
  const { alice, recordId, plannedId, accept, revise, details } =
    await plannedWeek();
  const { activityId } = await alice.mutation(api.activities.log, {
    recordId,
    submissionId: "dance",
    activity: { type: "Dance", date: asOf, minutes: 20 },
  });
  await accept({
    kind: "linkActivity",
    basis: "substitution",
    plannedId,
    activityId,
  });
  await revise({ localTime: "10:00" });
  expect((await details()).planned[0].outcome.status).toBe("fulfilled");
  await revise({ minutes: 30 });
  expect((await details()).planned[0].outcome.reason).toBe("incompatible_link");
  await revise({
    pillar: "nutrition",
    type: "Lunch",
    criteria: { kind: "done" },
    fallback: null,
  });
  const after = await details();
  expect(after.planned[0].outcome.reason).toBe("incompatible_link");
  expect(after.activities).toMatchObject([{ id: activityId, type: "Dance" }]);
});
