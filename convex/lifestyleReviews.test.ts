import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { newPilot, startFixtureRecord, startFixtureWork } from "./test.setup";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

test("only sleep is rated and weekly check-ins never reset the offer", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-20T18:00:00Z"));
  const { alice, t } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const history = (asOf: string) =>
    alice.query(api.lifestyleReviews.history, { recordId, asOf });
  const submit = (revision: number, values: { sleep?: number }) =>
    alice.mutation(api.lifestyleReviews.submit, { recordId, revision, values });
  expect((await history("2026-12-20")).due).toBe(true);
  for (const value of [0, 11, 2.5])
    await expect(submit(0, { sleep: value })).rejects.toThrow();
  await submit(0, { sleep: 3 });
  for (const table of [
    "reviews",
    "profiles",
    "reflections",
    "coachTurns",
  ] as const) {
    expect(await t.run((ctx) => ctx.db.query(table).first())).toBeNull();
  }
  const turn = { recordId, turnId: "check-in", conversationId: "fixture" };
  await startFixtureWork(alice, { ...turn, sequence: 1, consentVersion: 1 });
  await alice.mutation(internal.coachingFacts.saveReview, {
    ...turn,
    week: "2026-W51",
    answers: { helped: "A walk" },
    complete: true,
    expectedVersion: 0,
  });
  vi.stubEnv("COACH_MODEL", "paused-fixture");
  expect((await alice.query(api.records.current)).consentVersion).toBeNull();
  vi.setSystemTime(new Date("2027-01-17T05:59:59Z"));
  expect((await history("2027-01-16")).due).toBe(false);
  await expect(submit(1, {})).rejects.toThrow();
  vi.setSystemTime(new Date("2027-01-17T06:00:00Z"));
  expect((await history("2027-01-17")).due).toBe(true);
  await expect(submit(0, {})).rejects.toThrow();
  await submit(1, { sleep: 7 });
  const reviews = (await history("2027-01-17")).reviews;
  expect(reviews.map((r) => r.ratings.map((x) => x.value))).toEqual([[3], [7]]);
  const { id, version } = reviews[0].ratings[0];
  const edit = (version: number, value: number | null) =>
    alice.mutation(api.lifestyleReviews.edit, { recordId, id, version, value });
  for (const value of [0, 11, 2.5])
    await expect(edit(version, value)).rejects.toThrow();
  await edit(version, 4);
  expect((await history("2027-01-17")).reviews[0].ratings[0].value).toBe(4);
  await expect(edit(version, null)).rejects.toThrow();
  await edit(version + 1, null);
  expect((await history("2027-01-17")).reviews[0].ratings).toEqual([]);
  vi.setSystemTime(new Date("2027-02-14T06:00:00Z"));
  await submit(2, {});
  expect(
    await t.run(async (ctx) =>
      (await ctx.db.query("reviews").collect()).map((row) => row.answers),
    ),
  ).toEqual([{ helped: "A walk" }]);
  expect(await history("2027-02-14")).toMatchObject({
    due: false,
    reviews: [{ ratings: [] }, { ratings: [{ value: 7 }] }, { ratings: [] }],
  });
});

test("four local weeks across spring DST use midnight in the record time zone", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-02-21T06:00:00Z"));
  const { alice } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  await alice.mutation(api.lifestyleReviews.submit, {
    recordId,
    revision: 0,
    values: {},
  });
  vi.setSystemTime(new Date("2027-03-21T04:59:59Z"));
  const history = () =>
    alice.query(api.lifestyleReviews.history, { recordId, asOf: "2027-03-21" });
  expect((await history()).due).toBe(false);
  vi.setSystemTime(new Date("2027-03-21T05:00:00Z"));
  expect((await history()).due).toBe(true);
});

test("temporary and remembered permissions cover only the selected rating", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-20T18:00:00Z"));
  const { alice, bob, t } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const other = await startFixtureRecord(bob);
  const goals = () => alice.query(api.goals.list, { recordId });
  const connection = await alice.mutation(api.goals.create, {
    recordId,
    words: "Call a friend",
    pillar: "connection",
    revision: (await goals()).revision,
  });
  await alice.mutation(api.goals.focus, {
    recordId,
    id: connection,
    revision: (await goals()).revision,
  });
  const before = await goals();
  const history = () =>
    alice.query(api.lifestyleReviews.history, { recordId, asOf: "2026-12-20" });
  await alice.mutation(api.lifestyleReviews.submit, {
    recordId,
    values: { sleep: 3 },
    revision: 0,
  });
  const first = (await history()).reviews[0].ratings[0];
  expect(first.sharing.kind).toBe("private");
  const now = { kind: "now" as const, conversationId: "A", consentVersion: 1 };
  const args = { recordId, id: first.id, version: 1, sharing: now };
  await expect(
    bob.mutation(api.lifestyleReviews.share, { ...args, recordId: other }),
  ).rejects.toThrow();
  await alice.mutation(api.lifestyleReviews.share, args);
  await expect(
    alice.mutation(api.lifestyleReviews.share, args),
  ).rejects.toThrow();
  const read = async (
    conversationId: string,
    sequence: number,
    contextVersion: number,
    consentVersion = 1,
  ) => {
    const turn = { recordId, conversationId, turnId: String(sequence) };
    await alice.mutation(internal.coachTurns.reserve, {
      ...turn,
      sequence,
      contextVersion,
      consentVersion,
    });
    return (await alice.query(internal.coachTurns.checkAccess, turn)).ratings;
  };
  const sleep = [{ pillar: "sleep", value: 3 }];
  expect(await read("A", 1, 1)).toEqual(sleep);
  expect(await read("B", 1, 1)).toEqual([]);
  vi.stubEnv("COACH_MODEL", "new-model");
  await alice.mutation(api.records.renewConsent, {
    recordId,
    selection: (await alice.query(api.records.current)).selection,
  });
  expect(await read("A", 2, 1, 2)).toEqual([]);
  await expect(
    alice.mutation(api.lifestyleReviews.share, { ...args, version: 2 }),
  ).rejects.toThrow();
  await alice.mutation(api.lifestyleReviews.share, {
    ...args,
    version: 2,
    sharing: { kind: "remember" },
  });
  vi.setSystemTime(new Date("2027-01-17T18:00:00Z"));
  await alice.mutation(api.lifestyleReviews.submit, {
    recordId,
    values: { sleep: 7 },
    revision: 1,
  });
  expect(await read("B", 2, 2, 2)).toEqual(sleep);
  await alice.mutation(api.lifestyleReviews.edit, {
    recordId,
    id: first.id,
    version: 3,
    value: 4,
  });
  expect(await read("B", 3, 3, 2)).toEqual([]);
  expect((await history()).reviews[0].ratings[0].sharing.kind).toBe("private");
  expect(await goals()).toMatchObject({
    focusId: connection,
    goals: before.goals,
  });
  for (const table of [
    "profiles",
    "plannedActivities",
    "weeklyPlans",
    "proposals",
  ] as const)
    expect(await t.run(({ db }) => db.query(table).first())).toBeNull();
});
