import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { weekOf } from "./domain/calendar";
import { newPilot, startFixtureRecord, startFixtureWork } from "./test.setup";
import { schedule } from "./reminderSchedule";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});
const week = "2026-W53";
const walk = {
  type: "Walk",
  pillar: "movement",
  criteria: { kind: "done" },
  date: "2026-12-28",
  schedule: "",
  repeat: { kind: "routine", cue: "After breakfast", ongoing: true },
} as const;
const bedtime = {
  type: "Phone away",
  pillar: "sleep",
  criteria: { kind: "done" },
  times: 3,
  date: null,
  schedule: "",
  repeat: {
    kind: "experiment",
    through: "2027-01-03",
    notice: "Morning energy",
  },
} as const;

async function fixture() {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-01-04T05:59:59Z"));
  const { alice, t } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const overview = (asOf = "2027-01-03") =>
    alice.query(api.weekly.overview, { recordId, week: weekOf(asOf), asOf });
  const rollover = () =>
    t.mutation(internal.routines.rollover, { now: Date.now() });
  return { alice, t, recordId, overview, rollover };
}

test("Monday rollover survives duplicate workers with mail disabled", async () => {
  const slots = [];
  for (const enabled of [false, true]) {
    const { t, alice, recordId, overview, rollover } = await fixture();
    const sleep = await alice.mutation(api.goals.create, {
      recordId,
      revision: (await alice.query(api.goals.list, { recordId })).revision,
      words: "Rest",
      pillar: "sleep",
    });
    await alice.mutation(api.planChanges.apply, {
      recordId,
      revision: 0,
      change: {
        kind: "createWeek",
        week,
        activities: [
          { ...walk, localTime: enabled ? "00:00" : undefined },
          bedtime,
        ],
      },
    });
    await alice.mutation(api.goals.focus, {
      recordId,
      id: sleep,
      revision: (await alice.query(api.goals.list, { recordId })).revision,
    });
    if (enabled)
      await alice.mutation(api.reminders.update, {
        recordId,
        daily: { enabled },
      });
    const plannedId = (await overview()).planned.find(
      (p) => p.type === bedtime.type,
    )!.id;
    for (const submissionId of ["one", "two"])
      await alice.mutation(api.activities.log, {
        recordId,
        submissionId,
        activity: { date: null, week, type: bedtime.type, pillar: "sleep" },
        plannedId,
        requirePlannedMatch: true,
      });
    const turn = { recordId, turnId: "1", conversationId: "tab" };
    await startFixtureWork(alice, { ...turn, sequence: 1, consentVersion: 1 });
    await alice.mutation(internal.coachingFacts.saveReflection, {
      ...turn,
      date: "2027-01-03",
      text: "Woke up tired",
    });
    const original = await overview();
    const { summary } = await alice.query(internal.coachingFacts.readReview, {
      ...turn,
      week,
      asOf: "2027-01-03",
    });
    expect(
      summary.planned.find((p) => p.type === bedtime.type)?.repeat,
    ).toEqual(bedtime.repeat);
    expect(original.planned.find((p) => p.id === plannedId)).toMatchObject({
      fulfilledCount: 2,
      times: 3,
      outcome: { status: "partial" },
      repeat: bedtime.repeat,
    });
    expect(weekOf("2027-01-04")).toBe("2027-W01");
    expect(await rollover()).toBe(0);
    vi.setSystemTime(new Date("2027-01-04T06:00Z"));
    expect(
      (await Promise.all([rollover(), rollover()])).reduce((a, b) => a + b),
    ).toBe(1);
    const next = await overview("2027-01-04");
    expect(next.planned.map((p) => p.type)).toEqual(["Walk"]);
    expect(next.planned[0].date).toBe("2027-01-04");
    await Promise.all(
      [1, 2].map(() =>
        alice.mutation(api.routines.ensureCurrent, { recordId }),
      ),
    );
    expect(await rollover()).toBe(0);
    expect(await overview("2027-01-04")).toEqual(next);
    expect(await overview()).toEqual(original);
    slots.push(
      await t.run(
        async (ctx) =>
          (
            await schedule(
              ctx,
              (await ctx.db.get("records", recordId))!,
              Date.now(),
            )
          ).slots.length,
      ),
    );
  }
  expect(slots).toEqual([0, 1]);
});

test("a moved occurrence keeps its key and a pause preserves both weeks", async () => {
  const { alice, recordId, overview, rollover } = await fixture();
  await alice.mutation(api.planChanges.apply, {
    recordId,
    revision: 0,
    change: { kind: "createWeek", week, activities: [walk] },
  });
  const original = await overview();
  const plannedId = original.planned[0].id;
  await alice.mutation(api.planChanges.apply, {
    recordId,
    revision: original.revision,
    change: {
      kind: "reviseActivity",
      plannedId,
      patch: { date: "2027-01-05" },
    },
  });
  vi.setSystemTime(new Date("2027-01-04T06:00Z"));
  await rollover();
  const next = await overview("2027-01-05");
  expect(next.planned).toHaveLength(2);
  expect(next.planned.find((p) => p.id === plannedId)?.date).toBe("2027-01-05");
  const [routine] = await alice.query(api.routines.list, { recordId });
  const pause = {
    recordId,
    id: routine.id,
    revision: routine.revision,
    plan: null,
  };
  await alice.mutation(api.routines.update, pause);
  await expect(alice.mutation(api.routines.update, pause)).rejects.toThrow(
    "STALE_ROUTINE",
  );
  vi.setSystemTime(new Date("2027-01-11T06:00Z"));
  expect(await rollover()).toBe(0);
  expect(await overview("2027-01-05")).toEqual(next);
});

test("a backlog continues in bounded batches and flexible experiments stop on their last week", async () => {
  const { alice, t, recordId, overview, rollover } = await fixture();
  await alice.mutation(api.planChanges.apply, {
    recordId,
    revision: 0,
    change: {
      kind: "createWeek",
      week,
      activities: [
        walk,
        { ...bedtime, repeat: { ...bedtime.repeat, through: "2027-01-13" } },
      ],
    },
  });
  vi.setSystemTime(new Date("2028-01-04T06:00Z"));
  expect(await rollover()).toBeLessThan(50);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect((await overview("2027-01-11")).planned).toHaveLength(2);
  expect((await overview("2027-01-18")).planned).toHaveLength(1);
  expect((await overview("2028-01-03")).planned).toHaveLength(1);
  expect(await rollover()).toBe(0);
});

test("only designated routines continue and saving identical future weeks leaves the record unchanged", async () => {
  const { alice, recordId, overview } = await fixture();
  const create = (cue: string) =>
    alice.mutation(api.planChanges.apply, {
      recordId,
      revision: 0,
      change: {
        kind: "createWeek",
        week,
        activities: [
          { ...walk, date: null, repeat: { ...walk.repeat, cue } },
          { ...walk, repeat: { ...walk.repeat, ongoing: false } },
        ],
      },
    });
  await expect(create("  ")).rejects.toThrow("ROUTINE_CUE_OR_TIME_REQUIRED");
  await create("Lunch");
  const [routine] = await alice.query(api.routines.list, { recordId });
  const preview = () => alice.query(api.records.previewDeletion, { recordId });
  const before = await preview();
  const update = { recordId, id: routine.id, revision: routine.revision };
  await alice.mutation(api.routines.update, { ...update, plan: routine.plan });
  expect(await preview()).toEqual(before);
  await alice.mutation(api.routines.update, {
    ...update,
    plan: { ...routine.plan, type: "Stroll" },
  });
  vi.setSystemTime(new Date("2027-01-04T06:00Z"));
  await alice.mutation(api.routines.ensureCurrent, { recordId });
  expect(
    (await overview("2027-01-04")).planned.map((p) => [p.type, p.date]),
  ).toEqual([["Stroll", null]]);
  expect((await overview()).planned.map((p) => p.type)).toEqual([
    "Walk",
    "Walk",
  ]);
});
