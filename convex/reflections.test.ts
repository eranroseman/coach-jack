import { expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import {
  reviewRemoval,
  newPilot,
  startFixtureRecord,
  startFixtureWork,
} from "./test.setup";

async function fixture({ pending = false } = {}) {
  const pilot = await newPilot({ initialPrompt: null });
  const { t, alice } = pilot;
  const recordId = await startFixtureRecord(alice);
  const turn = { recordId, conversationId: "tab", turnId: "first" };
  const date = "2026-12-16";
  const { activityId } = await alice.mutation(api.activities.log, {
    recordId,
    submissionId: "walk",
    activity: { date, type: "Walk", minutes: 20 },
  });
  await startFixtureWork(alice, {
    ...turn,
    consentVersion: 1,
    sequence: 1,
  });
  const draft = { ...turn, date, text: "Felt good", activityId };
  const save = () =>
    alice.mutation(internal.coachingFacts.saveReflection, draft);
  const finish = () =>
    alice.mutation(internal.coachTurns.finish, { ...turn, failed: false });
  await save();
  const saved = await t.run(({ db }) => db.query("reflections").unique());
  if (!saved) throw new Error("Fixture self-reflection was not saved");
  if (!pending) await finish();

  const week = "2026-W51";
  const input = { recordId, reflectionId: saved._id, expectedVersion: 1 };
  const list = (cursor: string | null = null) =>
    alice.query(api.reflections.listWeek, {
      recordId,
      week,
      paginationOpts: { numItems: 20, cursor },
    });
  const correct = (text: string, expectedVersion = 1) =>
    alice.mutation(api.reflections.correct, {
      ...input,
      text,
      expectedVersion,
    });
  const remove = () => alice.mutation(api.reflections.remove, input);
  const preview = () => alice.query(api.records.previewDeletion, { recordId });
  return {
    ...pilot,
    activityId,
    recordId,
    saved,
    input,
    list,
    correct,
    remove,
    preview,
    save,
    finish,
  };
}

test("a legacy self-reflection can be corrected while consent to continue coaching chat is pending", async () => {
  const { t, alice, saved, list, correct, preview } = await fixture();
  expect(saved.version).toBe(1);
  await t.run(({ db }) =>
    db.patch("reflections", saved._id, { version: undefined }),
  );
  vi.stubEnv("COACH_MODEL", "renewed-model");
  expect((await alice.query(api.records.current)).consentVersion).toBeNull();

  expect((await list()).page).toEqual([
    {
      id: saved._id,
      date: "2026-12-16",
      version: 1,
      text: "Felt good",
      editable: true,
      activityLabel: expect.stringMatching(/^Entry #\d+$/),
    },
  ]);
  const before = await preview();
  for (const empty of ["", " \t\n"]) {
    await expect(correct(empty)).rejects.toThrow("EMPTY_REFLECTION");
  }
  await expect(correct("Felt good")).resolves.toEqual({
    reflectionId: saved._id,
    version: 1,
  });
  expect(await preview()).toEqual(before);

  const text = "  Felt better with company.\n";
  await expect(correct(text)).resolves.toEqual({
    reflectionId: saved._id,
    version: 2,
  });
  expect(await t.run(({ db }) => db.get("reflections", saved._id))).toEqual({
    ...saved,
    text,
    version: 2,
  });
  expect(await preview()).toEqual({ ...before, revision: before.revision + 1 });
});

test("a running source turn protects its write from edit and removal", async () => {
  const { list, correct, remove, save, finish, saved } = await fixture({
    pending: true,
  });
  expect((await list()).page[0]?.editable).toBe(false);
  await expect(correct("Different")).rejects.toThrow("REFLECTION_PENDING");
  await expect(remove()).rejects.toThrow("REFLECTION_PENDING");
  await expect(save()).resolves.toBe("saved");
  expect((await list()).page).toEqual([
    expect.objectContaining({ id: saved._id, text: "Felt good", version: 1 }),
  ]);

  await finish();
  expect((await list()).page[0]?.editable).toBe(true);
  await expect(correct("Different")).resolves.toEqual({
    reflectionId: saved._id,
    version: 2,
  });
});

test("old confirmations cannot overwrite newer self-reflection text", async () => {
  const { t, aliceId, alice, recordId, list, input, correct, preview } =
    await fixture();
  const secondTab = t.withIdentity({ subject: aliceId });
  const oldPreview = await preview();
  await correct("Felt better");
  await expect(
    secondTab.mutation(api.reflections.remove, input),
  ).rejects.toThrow("STALE_REFLECTION");
  await expect(
    secondTab.mutation(api.reflections.correct, { ...input, text: "Old edit" }),
  ).rejects.toThrow("STALE_REFLECTION");
  await expect(
    alice.mutation(api.records.confirmDeletion, {
      recordId,
      revision: oldPreview.revision,
    }),
  ).resolves.toBe("stale");
  expect((await list()).page[0]).toMatchObject({
    text: "Felt better",
    version: 2,
  });
});

test("self-reflection reads and writes are confined to the active coaching record", async () => {
  const { bob, input, recordId } = await fixture();
  const bobsRecordId = await startFixtureRecord(bob);
  await expect(
    bob.query(api.reflections.listWeek, {
      recordId,
      week: "2026-W51",
      paginationOpts: { cursor: null, numItems: 20 },
    }),
  ).rejects.toThrow("ACTIVE_RECORD_REQUIRED");
  await expect(
    bob.mutation(api.reflections.correct, { ...input, text: "Different" }),
  ).rejects.toThrow("STALE_RECORD");
  await expect(bob.mutation(api.reflections.remove, input)).rejects.toThrow(
    "STALE_RECORD",
  );
  const crossed = { ...input, recordId: bobsRecordId };
  await expect(
    bob.mutation(api.reflections.correct, { ...crossed, text: "Different" }),
  ).rejects.toThrow("STALE_REFLECTION");
  await expect(bob.mutation(api.reflections.remove, crossed)).rejects.toThrow(
    "STALE_REFLECTION",
  );
});

test("a removal decrements the count once and preserves other facts", async () => {
  const { t, alice, recordId, saved, activityId, list, preview, remove } =
    await fixture();
  const next = { recordId, conversationId: "tab", turnId: "second" };
  await startFixtureWork(alice, {
    ...next,
    consentVersion: 1,
    sequence: 2,
  });
  await alice.mutation(internal.coachingFacts.saveReflection, {
    ...next,
    date: saved.date,
    text: "Another reflection",
    activityId,
  });
  await alice.mutation(internal.coachTurns.finish, { ...next, failed: false });
  const before = await preview();
  expect(before.counts.coachingFacts).toBe(2);
  await expect(remove()).resolves.toEqual({
    reflectionId: saved._id,
    status: "removed",
  });
  const after = await preview();
  expect(after.counts.coachingFacts).toBe(1);
  expect(after.revision).toBe(before.revision + 1);
  expect((await list()).page).toEqual([
    expect.objectContaining({ text: "Another reflection" }),
  ]);
  expect(
    await t.run(({ db }) => db.get("activities", activityId)),
  ).toMatchObject({ _id: activityId });
  await expect(remove()).rejects.toThrow("STALE_REFLECTION");
  expect(await preview()).toEqual(after);
});

test("week pagination reaches an older reflection with a removed activity", async () => {
  const { alice, recordId, activityId, saved, list, correct, remove, preview } =
    await fixture();
  await alice.mutation(
    api.activities.remove,
    await reviewRemoval(alice, {
      recordId,
      activityId,
    }),
  );
  const nextTurn = { recordId, conversationId: "tab", turnId: "second" };
  await startFixtureWork(alice, {
    ...nextTurn,
    consentVersion: 1,
    sequence: 2,
  });
  for (let i = 0; i < 20; i++) {
    await alice.mutation(internal.coachingFacts.saveReflection, {
      ...nextTurn,
      date: "2026-12-17",
      text: `Reflection ${i}`,
    });
  }
  for (const date of ["2026-12-13", "2026-12-21"]) {
    await alice.mutation(internal.coachingFacts.saveReflection, {
      ...nextTurn,
      date,
      text: "Other week",
    });
  }
  await alice.mutation(internal.coachTurns.finish, {
    ...nextTurn,
    failed: false,
  });

  const first = await list();
  expect(first.page).toHaveLength(20);
  expect(first.page.every(({ date }) => date === "2026-12-17")).toBe(true);
  expect(first.isDone).toBe(false);
  const next = await list(first.continueCursor);
  expect(next.isDone).toBe(true);
  expect(next.page).toHaveLength(1);
  expect(next.page).toContainEqual(
    expect.objectContaining({ id: saved._id, editable: true }),
  );
  expect(next.page[0]?.activityLabel).toBeUndefined();
  await expect(correct("Updated after activity removal")).resolves.toEqual({
    reflectionId: saved._id,
    version: 2,
  });
  const before = await preview();
  await expect(remove()).rejects.toThrow("STALE_REFLECTION");
  expect(await preview()).toEqual(before);
  await expect(
    alice.mutation(api.reflections.remove, {
      recordId,
      reflectionId: saved._id,
      expectedVersion: 2,
    }),
  ).resolves.toEqual({ reflectionId: saved._id, status: "removed" });
});
