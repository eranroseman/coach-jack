import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { newPilot, startFixtureRecord } from "./test.setup";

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
