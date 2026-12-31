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
