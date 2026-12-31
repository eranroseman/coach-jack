import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { newPilot, startFixtureRecord, startFixtureWork } from "./test.setup";
import { schedule } from "./reminderSchedule";
import type { Pause, Goal } from "./goals";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-20T18:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

test("changing focus leaves every goal intact", async () => {
  const { alice, bob, t } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const list = () => alice.query(api.goals.list, { recordId });
  const create = async (words: string, pillar: "movement" | "sleep") =>
    alice.mutation(api.goals.create, {
      recordId,
      words,
      pillar,
      revision: (await list()).revision,
    });
  const walkId = await create("  Walk more often  ", "movement");
  const sleepId = await create("Wake up feeling rested", "sleep");
  const before = await list();
  expect(before.focusId).toBeNull();

  const focus = async (id: typeof walkId | null) =>
    alice.mutation(api.goals.focus, {
      recordId,
      id,
      revision: (await list()).revision,
    });
  await focus(walkId);
  await focus(sleepId);
  const state = await list();
  expect(state.focusId).toBe(sleepId);
  expect(state.goals).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: walkId,
        words: "  Walk more often  ",
        status: "active",
      }),
      expect.objectContaining({
        id: sleepId,
        words: "Wake up feeling rested",
        status: "active",
      }),
    ]),
  );
  expect(state.goals).toEqual(before.goals);
  await expect(bob.query(api.goals.list, { recordId })).rejects.toThrow(
    "ACTIVE_RECORD_REQUIRED",
  );
  expect(
    await t.run(({ db }) => db.query("plannedActivities").first()),
  ).toBeNull();
  await focus(null);
  expect(await list()).toMatchObject({ focusId: null, goals: before.goals });
});

test("goal writes reject blank wording, stale revisions and unavailable focus IDs", async () => {
  const { alice, bob, t } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const bobsRecordId = await startFixtureRecord(bob);
  const list = () => alice.query(api.goals.list, { recordId });
  const starting = await list();
  const createArgs = {
    recordId,
    words: "Take a quiet break",
    pillar: "stress",
    revision: starting.revision,
  } as const;
  await expect(
    alice.mutation(api.goals.create, { ...createArgs, words: " \t" }),
  ).rejects.toThrow("GOAL_WORDS_REQUIRED");
  const id = await alice.mutation(api.goals.create, createArgs);
  await expect(alice.mutation(api.goals.create, createArgs)).rejects.toThrow(
    "STALE_GOALS",
  );
  await expect(
    alice.mutation(api.goals.focus, {
      recordId,
      id,
      revision: starting.revision,
    }),
  ).rejects.toThrow("STALE_GOALS");

  const foreignId = await bob.mutation(api.goals.create, {
    ...createArgs,
    recordId: bobsRecordId,
    revision: (await bob.query(api.goals.list, { recordId: bobsRecordId }))
      .revision,
  });
  const before = await list();
  const focusArgs = { recordId, revision: before.revision };
  await expect(
    alice.mutation(api.goals.focus, { ...focusArgs, id: foreignId }),
  ).rejects.toThrow("GOAL_UNAVAILABLE");
  await expect(
    alice.mutation(api.goals.focus, { ...focusArgs, id: null }),
  ).resolves.toBeNull();
  expect(await list()).toEqual(before);
  await t.run(({ db }) => db.patch("goals", id, { status: "paused" }));
  await expect(
    alice.mutation(api.goals.focus, { ...focusArgs, id }),
  ).rejects.toThrow("GOAL_UNAVAILABLE");
});

async function pauseFixture() {
  const { t, alice, bob, aliceId } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const list = () => alice.query(api.goals.list, { recordId });
  const id = await alice.mutation(api.goals.create, {
    recordId,
    revision: 0,
    pillar: "movement",
    words: "Walk",
  });
  const other = await alice.mutation(api.goals.create, {
    recordId,
    revision: 1,
    pillar: "connection",
    words: "Meet friends",
  });
  await alice.mutation(api.goals.focus, { recordId, id, revision: 2 });
  const walk = {
    type: "Walk",
    goalIds: [id],
    date: "2026-12-13",
    schedule: "",
    minutes: 15,
    localTime: "13:00",
  };
  await alice.mutation(api.planChanges.apply, {
    recordId,
    revision: 0,
    change: { kind: "createWeek", week: "2026-W50", activities: [walk] },
  });
  await alice.mutation(api.planChanges.apply, {
    recordId,
    revision: 0,
    change: {
      kind: "createWeek",
      week: "2026-W51",
      activities: [
        {
          ...walk,
          date: "2026-12-20",
          repeat: { kind: "routine", ongoing: true },
        },
        { ...walk, date: "2026-12-18", goalIds: [id, other] },
      ],
    },
  });
  const [solo, today, friday] = await t.run(({ db }) =>
    db.query("plannedActivities").collect(),
  );
  await alice.mutation(api.reminders.update, {
    recordId,
    daily: { enabled: true },
    weekly: { enabled: true },
  });
  const postponed = `daily:${solo._id}:2026-12-13`;
  const shared = `daily:${friday._id}:2026-12-18`;
  // Seed earlier postponements whose source dates have already passed.
  await t.run(async ({ db }) => {
    for (const [row, occurrenceId] of [
      [solo, postponed],
      [friday, shared],
    ] as const)
      await db.insert("reminderSlots", {
        recordId,
        plannedId: row._id,
        date: row.effective.date!,
        occurrenceId,
        until: "2026-12-20T14:00",
        postponedEnd: "2026-12-20",
      });
  });
  const preview = () => alice.query(api.goals.previewPause, { recordId, id });
  const change = async (status: Goal["status"], selected?: Pause) =>
    alice.mutation(api.goals.change, {
      recordId,
      id,
      status,
      revision: selected?.revision ?? (await list()).revision,
      selected,
    });
  const snapshot = () =>
    t.run(async ({ db }) => ({
      record: await db.get("records", recordId),
      goals: await db.query("goals").collect(),
      plan: await db.query("plannedActivities").collect(),
      slots: await db.query("reminderSlots").collect(),
      routines: await db.query("routines").collect(),
      weeks: await db.query("weekVersions").collect(),
      history: await db.query("planRevisions").collect(),
    }));
  const remaining = () =>
    t.run(async (ctx) =>
      (
        await schedule(
          ctx,
          (await ctx.db.get("records", recordId))!,
          Date.now(),
        )
      ).slots
        .map((s) => s.occurrenceId)
        .sort(),
    );
  return {
    recordId,
    id,
    other,
    solo,
    today,
    shared,
    postponed,
    preview,
    change,
    snapshot,
    remaining,
    list,
    bob,
    second: t.withIdentity({ subject: aliceId }),
  };
}

test("a new supporting goal invalidates the whole pause", async () => {
  const f = await pauseFixture();
  const { labels, ...selected } = await f.preview();
  expect(selected.actions).toEqual([f.today._id]);
  expect(selected.routines).toEqual([f.today.routineId]);
  expect(selected.reminders).toContain(f.postponed);
  expect(selected.reminders).not.toContain(f.shared);
  expect(labels[f.postponed]).toContain("14:00");
  expect(labels[f.postponed]).toContain("2026-12-13");
  await f.second.mutation(api.planChanges.apply, {
    recordId: f.recordId,
    revision: 1,
    change: {
      kind: "reviseActivity",
      plannedId: f.solo._id,
      patch: { goalIds: [f.id, f.other] },
    },
  });
  const before = await f.snapshot();
  await expect(f.change("paused", selected)).rejects.toThrow("STALE_PREVIEW");
  await expect(
    f.change("paused", { ...selected, revision: before.record!.revision }),
  ).rejects.toThrow("STALE_PREVIEW");
  expect(await f.snapshot()).toEqual(before);
});

test("exact local due times invalidate the decision without a record edit", async () => {
  const f = await pauseFixture();
  const { revision, actions, routines } = await f.preview();
  const before = await f.snapshot();
  vi.setSystemTime(new Date("2026-12-20T19:00Z"));
  await expect(
    f.change("paused", { revision, actions, routines, reminders: [] }),
  ).rejects.toThrow("STALE_PREVIEW");
  vi.setSystemTime(new Date("2026-12-20T20:00Z"));
  await expect(
    f.change("paused", {
      revision,
      actions: [],
      routines,
      reminders: [f.postponed],
    }),
  ).rejects.toThrow("STALE_PREVIEW");
  expect(await f.snapshot()).toEqual(before);
});

test("a selected action and postponed invitation leave history, shared slots and future weeks intact", async () => {
  const f = await pauseFixture();
  const { revision, actions } = await f.preview();
  await expect(
    f.bob.query(api.goals.previewPause, { recordId: f.recordId, id: f.id }),
  ).rejects.toThrow("ACTIVE_RECORD_REQUIRED");
  await expect(
    f.change("paused", {
      revision,
      actions,
      routines: [],
      reminders: [f.shared],
    }),
  ).rejects.toThrow("STALE_PREVIEW");
  await f.change("paused", {
    revision,
    actions,
    routines: [],
    reminders: [f.postponed],
  });
  expect(await f.remaining()).toEqual([f.shared, "weekly:2026-W51"].sort());
  const after = await f.snapshot();
  expect(after.plan[0]).toEqual(f.solo);
  expect(after.plan[1].state).toBe("paused");
  expect(after.routines[0].paused).toBe(false);
  expect((await f.list()).focusId).toBeNull();
});

test("changing status alone never restarts a paused template or changes planned actions", async () => {
  const f = await pauseFixture();
  const { revision, routines } = await f.preview();
  const before = await f.snapshot();
  await f.change("paused", { revision, routines, actions: [], reminders: [] });
  for (const status of [
    "active",
    "paused",
    "active",
    "achieved",
    "retired",
  ] as const) {
    await f.change(status);
    expect((await f.list()).goals[0].status).toBe(status);
  }
  const after = await f.snapshot();
  expect(after.plan).toEqual(before.plan);
  expect(after.routines[0].paused).toBe(true);
});

test("pausing only an invitation keeps the action active without a new skip", async () => {
  const f = await pauseFixture();
  const { revision } = await f.preview();
  const before = await f.snapshot();
  await f.change("paused", {
    revision,
    routines: [],
    actions: [],
    reminders: [`daily:${f.today._id}:2026-12-20`],
  });
  const after = await f.snapshot();
  expect(after.plan).toEqual(before.plan);
  expect(after.history).toEqual(before.history);
  expect(after.routines).toEqual(before.routines);
  expect(after.record?.revision).toBe(revision + 1);
  expect(await f.remaining()).toEqual(
    [f.postponed, f.shared, "weekly:2026-W51"].sort(),
  );
});

test("pausing a flexible remainder retains its match and excludes decided actions", async () => {
  const { alice } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const id = await alice.mutation(api.goals.create, {
    recordId,
    words: "Walk",
    pillar: "movement",
    revision: 0,
  });
  const week = "2026-W51",
    asOf = "2026-12-20";
  const walk = {
    type: "Walk",
    date: null,
    minutes: 15,
    schedule: "",
    goalIds: [id],
  };
  await alice.mutation(api.planChanges.apply, {
    recordId,
    revision: 0,
    change: {
      kind: "createWeek",
      week,
      activities: [{ ...walk, times: 3 }, { ...walk, times: 2 }, walk],
    },
  });
  const summary = () =>
    alice.query(api.weekly.overview, { recordId, week, asOf });
  const [partial, full, attempt] = (await summary()).planned;
  for (const [i, item] of [partial, full, full, attempt].entries()) {
    await alice.mutation(api.activities.log, {
      recordId,
      plannedId: item.id,
      requirePlannedMatch: true,
      submissionId: String(i),
      activity: {
        type: "Walk",
        date: asOf,
        minutes: item === attempt ? 5 : 15,
      },
    });
  }
  const before = await summary();
  const { labels, ...selected } = await alice.query(api.goals.previewPause, {
    recordId,
    id,
  });
  expect(selected.actions).toEqual([partial.id]);
  expect(labels[partial.id]).toContain("2 remaining");
  await alice.mutation(api.goals.change, {
    recordId,
    id,
    revision: selected.revision,
    status: "paused",
    selected,
  });
  const after = await summary();
  expect(after.counts).toEqual({
    fulfilled: 1,
    partial: 2,
    unknown: 0,
    skipped: 0,
  });
  expect(after.planned[0]).toEqual({ ...before.planned[0], paused: true });
  expect(after.planned[0]).toMatchObject({
    fulfilledCount: 1,
    outcome: { status: "partial", activityId: expect.any(String) },
  });
  expect(after.planned.slice(1)).toEqual(before.planned.slice(1));
});

test("pause labels distinguish same-time routines and reminders by source and criteria", async () => {
  const { alice } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const id = await alice.mutation(api.goals.create, {
    recordId,
    words: "Walk",
    pillar: "movement",
    revision: 0,
  });
  const walk = {
    type: "Walk",
    date: "2026-12-21",
    localTime: "13:00",
    minutes: 15,
    schedule: "",
    goalIds: [id],
    repeat: { kind: "routine" as const, ongoing: true },
  };
  await alice.mutation(api.planChanges.apply, {
    recordId,
    revision: 0,
    change: {
      kind: "createWeek",
      week: "2026-W52",
      activities: [
        walk,
        { ...walk, date: "2026-12-25" },
        { ...walk, minutes: 30 },
      ],
    },
  });
  await alice.mutation(api.reminders.update, {
    recordId,
    daily: { enabled: true },
  });
  const { actions, reminders, routines, labels } = await alice.query(
    api.goals.previewPause,
    { recordId, id },
  );
  for (const group of [actions, reminders, routines]) {
    const choices = group.map((key) => labels[key]);
    expect(new Set(choices).size).toBe(3);
    expect(choices).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/Monday.*15 min/),
        expect.stringMatching(/Friday.*15 min/),
        expect.stringMatching(/Monday.*30 min/),
      ]),
    );
  }
});

test("a same-time walk can be paused by pillar and fallback independently", async () => {
  const { alice } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const id = await alice.mutation(api.goals.create, {
    recordId,
    words: "Walk",
    pillar: "movement",
    revision: 0,
  });
  const week = "2026-W52";
  const walk = {
    type: "Walk",
    date: "2026-12-21",
    localTime: "13:00",
    minutes: 15,
    schedule: "",
    goalIds: [id],
    repeat: { kind: "routine" as const, ongoing: true },
  };
  await alice.mutation(api.planChanges.apply, {
    recordId,
    revision: 0,
    change: {
      kind: "createWeek",
      week,
      activities: [
        walk,
        { ...walk, pillar: "connection" },
        {
          ...walk,
          fallback: { condition: "rain", type: "Indoor walk", minutes: 5 },
        },
      ],
    },
  });
  await alice.mutation(api.reminders.update, {
    recordId,
    daily: { enabled: true },
  });
  const { actions, reminders, routines, labels, revision } = await alice.query(
    api.goals.previewPause,
    { recordId, id },
  );
  for (const group of [actions, reminders, routines]) {
    const descriptions = group.map((key) => labels[key]);
    expect(new Set(descriptions).size).toBe(3);
    expect(descriptions).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Positive social connection"),
        expect.stringMatching(/Physical activity.*rain.*Indoor walk.*5 min/),
      ]),
    );
  }
  const chosen = actions.find((key) => labels[key].includes("Indoor walk"))!;
  await alice.mutation(api.goals.change, {
    recordId,
    id,
    revision,
    status: "paused",
    selected: { revision, actions: [chosen], reminders: [], routines: [] },
  });
  const overview = await alice.query(api.weekly.overview, {
    recordId,
    week,
    asOf: "2026-12-20",
  });
  expect(overview.planned.filter((item) => item.paused)).toMatchObject([
    { id: chosen, fallback: { type: "Indoor walk" } },
  ]);
  expect(overview.planned.filter((item) => !item.paused)).toHaveLength(2);
});

test("Coach and Week retain inactive support across moves and reactivation", async () => {
  const f = await pauseFixture();
  const { second: alice, recordId, id, today } = f;
  await f.change("paused");
  const week = "2026-W51";
  const overview = () =>
    alice.query(api.weekly.overview, { recordId, week, asOf: "2026-12-20" });
  const revise = async (goalIds: (typeof id)[]) =>
    alice.mutation(api.planChanges.apply, {
      recordId,
      revision: (await overview()).revision,
      change: {
        kind: "reviseActivity",
        plannedId: today._id,
        patch: { localTime: "14:00", goalIds },
      },
    });
  await revise([id]);
  const turn = { recordId, conversationId: "timing", turnId: "one" };
  await startFixtureWork(alice, { ...turn, sequence: 1, consentVersion: 1 });
  const proposal = await alice.mutation(internal.proposals.offer, {
    ...turn,
    reason: "Later",
    change: {
      kind: "reviseActivity",
      plannedId: today._id,
      patch: { localTime: "15:00" },
    },
  });
  expect(
    await alice.mutation(api.proposals.respond, {
      recordId,
      proposalId: proposal.id,
      decision: "accept",
    }),
  ).toMatchObject({ state: "applied" });
  await f.change("active");
  expect((await f.preview()).actions).toContain(today._id);
  await f.change("paused");
  await revise([]);
  await expect(revise([id])).rejects.toThrow("GOAL_UNAVAILABLE");
});

test("routine edits retain inactive support but cannot add it back", async () => {
  const f = await pauseFixture();
  const { second: alice, recordId, id } = f;
  await f.change("retired");
  const list = () => alice.query(api.routines.list, { recordId });
  const edit = async (goalIds: (typeof id)[]) => {
    const [routine] = await list();
    return alice.mutation(api.routines.update, {
      recordId,
      id: routine.id,
      revision: routine.revision,
      plan: { ...routine.plan, localTime: "15:00", goalIds },
    });
  };
  await edit([id]);
  expect((await list())[0].plan.goalIds).toEqual([id]);
  await edit([]);
  await expect(edit([id])).rejects.toThrow("GOAL_UNAVAILABLE");
});

test("pause offers incompatible matches and flexible work after incomplete reps", async () => {
  const { alice } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const id = await alice.mutation(api.goals.create, {
    recordId,
    words: "Strength",
    pillar: "movement",
    revision: 0,
  });
  const week = "2026-W51",
    asOf = "2026-12-20";
  const plan = {
    type: "Squat",
    date: null,
    goalIds: [id],
    criteria: { kind: "strength", sets: 2, reps: 10 } as const,
    schedule: "",
  };
  await alice.mutation(api.planChanges.apply, {
    recordId,
    revision: 0,
    change: {
      kind: "createWeek",
      week,
      activities: [
        plan,
        { ...plan, times: 3 },
        plan,
        { ...plan, date: "2026-12-19" },
      ],
    },
  });
  const overview = () =>
    alice.query(api.weekly.overview, { recordId, week, asOf });
  const [changed, multiple, single, past] = (await overview()).planned;
  for (const item of [changed, multiple, single, past]) {
    const activity = { type: "Squat", date: asOf, repsBySet: [10, 10] };
    const { activityId } = await alice.mutation(api.activities.log, {
      recordId,
      plannedId: item.id,
      submissionId: item.id,
      activity,
    });
    await alice.mutation(api.activities.correct, {
      recordId,
      activityId,
      expectedVersion: 1,
      activity:
        item === changed || item === past
          ? { ...activity, type: "Press" }
          : { ...activity, repsBySet: [10, null] },
    });
  }
  const before = await overview();
  expect(before.planned.map((p) => p.outcome.reason)).toEqual([
    "incompatible_link",
    "missing_reps",
    "missing_reps",
    "incompatible_link",
  ]);
  const { labels, ...selected } = await alice.query(api.goals.previewPause, {
    recordId,
    id,
  });
  expect(selected.actions).toEqual([changed.id, multiple.id]);
  expect(labels[multiple.id]).toContain("3 remaining");
  await alice.mutation(api.goals.change, {
    recordId,
    id,
    status: "paused",
    revision: selected.revision,
    selected,
  });
  expect((await overview()).planned).toEqual(
    before.planned.map((p) =>
      selected.actions.includes(p.id) ? { ...p, paused: true } : p,
    ),
  );
});
