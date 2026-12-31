import { expect, test, vi, onTestFinished } from "vitest";
import { api, internal } from "./_generated/api";
import {
  reviewRemoval,
  newPilot,
  startFixtureRecord,
  startFixtureWork,
} from "./test.setup";
import { validateLocalDate, weekBounds, weekOf } from "./domain/calendar";
import type { Match } from "./actionMatches";
import { seedWeek45 } from "./weekFixtures";

const activity = {
  type: "Walk",
  date: "2026-12-20",
  minutes: null,
  notes: "Park",
};

test("retries reuse the receipt without merging separate outings", async () => {
  const { t, alice, bob, uninvited } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const input = { recordId, submissionId: "first", activity };
  const initialPreview = await alice.query(api.records.previewDeletion, {
    recordId,
  });
  await expect(t.mutation(api.activities.log, input)).rejects.toThrow(
    "SIGN_IN_REQUIRED",
  );
  await expect(uninvited.mutation(api.activities.log, input)).rejects.toThrow(
    "INVITATION_REQUIRED",
  );
  await expect(bob.mutation(api.activities.log, input)).rejects.toThrow(
    "STALE_RECORD",
  );
  await expect(
    alice.mutation(api.activities.log, {
      ...input,
      activity: { ...activity, date: "2026-02-30" },
    }),
  ).rejects.toThrow("INVALID_DATE");

  const firstReceipt = await alice.mutation(api.activities.log, input);
  expect(firstReceipt.status).toBe("saved");
  await expect(
    alice.mutation(api.records.confirmDeletion, {
      recordId,
      revision: initialPreview.revision,
    }),
  ).resolves.toBe("stale");
  const retryReceipt = await alice.mutation(api.activities.log, {
    ...input,
    activity: { ...activity, type: " Walk ", notes: " Park " },
  });
  expect(retryReceipt).toEqual(firstReceipt);
  await expect(
    alice.mutation(api.activities.log, {
      ...input,
      activity: { ...activity, minutes: 20 },
    }),
  ).rejects.toThrow("SUBMISSION_MISMATCH");

  const secondReceipt = await alice.mutation(api.activities.log, {
    ...input,
    submissionId: "second",
  });
  expect(secondReceipt.activityId).not.toBe(firstReceipt.activityId);
  await expect(
    t.run((ctx) => ctx.db.get("activities", firstReceipt.activityId)),
  ).resolves.toMatchObject({ minutes: null });

  const correction = {
    recordId,
    activityId: firstReceipt.activityId,
    expectedVersion: 1,
    activity: { ...activity, date: "2026-12-21", minutes: 20 },
  };
  const bobsRecordId = await startFixtureRecord(bob);
  await expect(
    bob.mutation(api.activities.correct, {
      ...correction,
      recordId: bobsRecordId,
    }),
  ).rejects.toThrow("STALE_ACTIVITY");
  await expect(
    alice.mutation(api.activities.correct, correction),
  ).resolves.toEqual({
    activityId: firstReceipt.activityId,
    version: 2,
  });
  await expect(
    t.run((ctx) => ctx.db.get("activities", firstReceipt.activityId)),
  ).resolves.toMatchObject({ date: "2026-12-21", version: 2 });
  await expect(
    alice.mutation(api.activities.correct, {
      ...correction,
      expectedVersion: 2,
    }),
  ).resolves.toEqual({ activityId: firstReceipt.activityId, version: 2 });
  await expect(
    alice.mutation(api.activities.correct, correction),
  ).rejects.toThrow("STALE_ACTIVITY");
  await expect(alice.mutation(api.activities.log, input)).resolves.toEqual(
    firstReceipt,
  );

  const removal = await reviewRemoval(alice, {
    recordId,
    activityId: firstReceipt.activityId,
  });
  await expect(
    alice.mutation(api.activities.remove, { ...removal, expectedVersion: 1 }),
  ).rejects.toThrow("STALE_ACTIVITY");
  const removedReceipt = {
    activityId: firstReceipt.activityId,
    status: "removed",
  };
  await expect(alice.mutation(api.activities.remove, removal)).resolves.toEqual(
    removedReceipt,
  );
  await expect(
    alice.mutation(api.activities.log, {
      ...input,
      activity: correction.activity,
    }),
  ).resolves.toEqual(removedReceipt);
  await expect(
    t.run((ctx) => ctx.db.get("activities", firstReceipt.activityId)),
  ).resolves.toBeNull();
  const receipt = await t.run((ctx) =>
    ctx.db
      .query("activityReceipts")
      .withIndex("by_record_submission", (q) =>
        q.eq("recordId", recordId).eq("submissionId", "first"),
      )
      .unique(),
  );
  expect(receipt).not.toHaveProperty("digest");
  const preview = await alice.query(api.records.previewDeletion, { recordId });
  expect(preview).toMatchObject({
    revision: 4,
    counts: { records: 1, activities: 1 },
  });
});

test("an invalid link on the second activity rolls back the batch and preserves the deletion preview", async () => {
  const { t, alice, bob } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const { fridayId } = await seedWeek45(t, await startFixtureRecord(bob));
  const turn = { recordId, conversationId: "tab", turnId: "first" };
  await startFixtureWork(alice, {
    ...turn,
    consentVersion: 1,
    sequence: 1,
  });
  await alice.mutation(internal.coachTurns.finish, {
    ...turn,
    failed: false,
    draftOffered: true,
  });
  const before = await alice.query(api.records.previewDeletion, { recordId });
  // Both entries pass normalization. The second link is checked during the save.
  await expect(
    alice.mutation(api.coachTurns.confirmActivities, {
      ...turn,
      activities: [
        activity,
        { ...activity, match: { plannedId: fridayId, version: 1 } },
      ],
    }),
  ).rejects.toMatchObject({ data: { code: "MATCH_CHANGED", index: 1 } });
  expect(await alice.query(api.records.previewDeletion, { recordId })).toEqual(
    before,
  );
  expect(await alice.query(api.coachTurns.receipt, turn)).toEqual({
    state: "complete",
    receipts: [],
  });
  const summary = await alice.query(api.weekly.get, {
    week: weekOf(activity.date),
    asOf: activity.date,
  });
  expect(summary.activities).toEqual([]);
});

test("batch entry numbers survive a note edit that invalidates deletion and preserves a proposal", async () => {
  const { alice } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const turn = { recordId, conversationId: "tab", turnId: "first" };
  await startFixtureWork(alice, {
    ...turn,
    consentVersion: 1,
    sequence: 1,
  });
  const week = weekOf(activity.date);
  await alice.mutation(internal.coachTurns.finish, {
    ...turn,
    failed: false,
    draftOffered: true,
  });
  const batch = { ...turn, activities: [activity, activity] };
  const receipts = await alice.mutation(
    api.coachTurns.confirmActivities,
    batch,
  );
  expect(new Set(receipts.map(({ activityId }) => activityId)).size).toBe(2);
  const preview = () => alice.query(api.records.previewDeletion, { recordId });
  const saved = await preview();
  expect(saved.counts.activities).toBe(2);
  expect(await alice.mutation(api.coachTurns.confirmActivities, batch)).toEqual(
    receipts,
  );
  expect(await preview()).toEqual(saved);
  async function labels() {
    const summary = await alice.query(api.weekly.get, {
      week,
      asOf: activity.date,
    });
    return new Map(
      summary.activities.map(({ id, entryLabel }) => [id, entryLabel]),
    );
  }
  const original = await labels();
  expect(new Set(original.values()).size).toBe(2);
  for (const receipt of receipts)
    expect(original.get(receipt.activityId)).toMatch(/^Entry #\d+$/);

  const plan = {
    type: "Walk",
    date: null,
    intensity: "easy",
    minutes: 20,
    schedule: "Morning",
  };
  const second = { ...turn, turnId: "second" };
  await startFixtureWork(alice, {
    ...second,
    sequence: 2,
    consentVersion: 1,
  });
  const proposal = await alice.mutation(internal.proposals.offer, {
    ...second,
    reason: "Plan ahead",
    change: { kind: "createWeek", week, activities: [plan] },
  });
  const beforeEdit = await preview();
  await alice.mutation(api.activities.correct, {
    recordId,
    activityId: receipts[0].activityId,
    expectedVersion: 1,
    activity: { ...activity, notes: "Edited" },
  });
  expect(await labels()).toEqual(original);
  expect((await preview()).counts).toEqual(beforeEdit.counts);
  await expect(
    alice.mutation(api.records.confirmDeletion, {
      recordId,
      revision: beforeEdit.revision,
    }),
  ).resolves.toBe("stale");
  await expect(
    alice.mutation(api.proposals.respond, {
      recordId,
      proposalId: proposal.id,
      decision: "accept",
    }),
  ).resolves.toMatchObject({ state: "applied" });
});

test("an obsolete record cannot replay a submission", async () => {
  vi.useFakeTimers();
  try {
    const { t, alice } = await newPilot();
    const recordId = await startFixtureRecord(alice);
    const input = { recordId, submissionId: "first", activity };
    await alice.mutation(api.activities.log, input);
    await t.run(async (ctx) => {
      // Together these documents exceed a Convex transaction's 16 MiB read limit.
      const notes = "x".repeat(900 * 1024);
      for (let index = 0; index < 20; index++) {
        const activityId = await ctx.db.insert("activities", {
          ...activity,
          pillar: "movement",
          week: weekOf(activity.date),
          recordId,
          version: 1,
          notes,
        });
        await ctx.db.insert("activityReceipts", {
          recordId,
          activityId,
          submissionId: `fixture-${index}`,
          status: "saved",
          digest: "fixture",
        });
      }
      await ctx.db.patch("records", recordId, { completedActivityCount: 21 });
    });
    const { revision, counts } = await alice.query(
      api.records.previewDeletion,
      { recordId },
    );
    expect(counts).toEqual({ records: 1, activities: 21 });
    await alice.mutation(api.records.confirmDeletion, { recordId, revision });
    await expect(alice.mutation(api.activities.log, input)).rejects.toThrow(
      "STALE_RECORD",
    );
    await t.mutation(internal.records.purge, { recordId });
    const remainingActivities = await t.run(
      async (ctx) =>
        (
          await ctx.db
            .query("activities")
            .withIndex("by_record_week_date", (q) => q.eq("recordId", recordId))
            .collect()
        ).length,
    );
    expect(remainingActivities).toBe(17);
    const remainingReceipts = await t.run(
      async (ctx) =>
        (
          await ctx.db
            .query("activityReceipts")
            .withIndex("by_record_submission", (q) =>
              q.eq("recordId", recordId),
            )
            .collect()
        ).length,
    );
    expect(remainingReceipts).toBe(21);
    const replacementId = await startFixtureRecord(alice);
    const replacement = await alice.mutation(api.activities.log, {
      ...input,
      recordId: replacementId,
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    await expect(alice.mutation(api.activities.log, input)).rejects.toThrow(
      "STALE_RECORD",
    );
    await expect(
      t.run(async (ctx) => ({
        activities: (await ctx.db.query("activities").collect()).map(
          (row) => row._id,
        ),
        receipts: (await ctx.db.query("activityReceipts").collect()).map(
          (row) => row.recordId,
        ),
      })),
    ).resolves.toEqual({
      activities: [replacement.activityId],
      receipts: [replacementId],
    });
    await t.mutation(internal.pilot.setInvite, {
      email: "alice@example.test",
      enabled: false,
    });
    await expect(alice.mutation(api.activities.log, input)).rejects.toThrow(
      "INVITATION_REQUIRED",
    );
  } finally {
    vi.useRealTimers();
  }
});

test("uses Monday through Sunday across ISO week years", () => {
  expect(weekOf("2027-01-01")).toBe("2026-W53");
  expect(weekBounds("2026-W53")).toEqual({
    start: "2026-12-28",
    end: "2027-01-03",
  });
  expect(() => weekOf("2026-02-30")).toThrow("INVALID_DATE");
  expect(() => weekBounds("2025-W53")).toThrow("INVALID_WEEK");
});

test("keeps ISO weeks within the supported local-date shape", () => {
  expect(() => validateLocalDate("0000-01-02")).toThrow("INVALID_DATE");
  expect(weekOf("0000-01-03")).toBe("0000-W01");
  expect(weekBounds("0000-W01")).toEqual({
    start: "0000-01-03",
    end: "0000-01-09",
  });
  expect(() => weekBounds("0000-W00")).toThrow("INVALID_WEEK");
  expect(weekOf("9999-12-31")).toBe("9999-W52");
  expect(weekBounds("9999-W52")).toEqual({
    start: "9999-12-27",
    end: "9999-12-31",
  });
});

test("completed activity dates cannot be later than today in the record time zone", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-21T01:30:00Z"));
  try {
    const { t, alice } = await newPilot();
    const recordId = await startFixtureRecord(alice, "America/Chicago");
    const base = {
      recordId,
      submissionId: "today",
      activity: { type: "Walk", date: "2026-12-20", minutes: 20 },
    };
    await expect(
      alice.mutation(api.activities.log, {
        ...base,
        activity: { ...base.activity, date: "2026-12-21" },
      }),
    ).rejects.toThrow("FUTURE_ACTIVITY_DATE");
    const receipt = await alice.mutation(api.activities.log, base);
    await expect(
      alice.mutation(api.activities.correct, {
        recordId,
        activityId: receipt.activityId,
        expectedVersion: 1,
        activity: { ...base.activity, date: "2026-12-21" },
      }),
    ).rejects.toThrow("FUTURE_ACTIVITY_DATE");
    expect(
      await t.run((ctx) => ctx.db.get("activities", receipt.activityId)),
    ).toMatchObject({ date: "2026-12-20" });
  } finally {
    vi.useRealTimers();
  }
});

test("oversized activity text is rejected on save and correction", async () => {
  const { t, alice } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const base = {
    recordId,
    submissionId: "small",
    activity: { type: "Walk", date: "2026-12-20", minutes: 20 },
  };
  const oversized = "é".repeat(5000);
  for (const field of ["type", "start", "intensity", "notes"] as const) {
    await expect(
      alice.mutation(api.activities.log, {
        ...base,
        activity: { ...base.activity, [field]: oversized },
      }),
    ).rejects.toThrow("ACTIVITY_TEXT_TOO_LONG");
  }
  const receipt = await alice.mutation(api.activities.log, base);
  await expect(
    alice.mutation(api.activities.correct, {
      recordId,
      activityId: receipt.activityId,
      expectedVersion: 1,
      activity: { ...base.activity, notes: oversized },
    }),
  ).rejects.toThrow("ACTIVITY_TEXT_TOO_LONG");
  expect(
    await t.run((ctx) => ctx.db.get("activities", receipt.activityId)),
  ).not.toHaveProperty("notes");
});

test("reviewed batch conflicts roll back and retries recover removed entries", async () => {
  const { t, alice, bob } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const { fridayId } = await seedWeek45(t, recordId);
  const turn = { recordId, conversationId: "tab", turnId: "one" };
  await startFixtureWork(alice, {
    ...turn,
    consentVersion: 1,
    sequence: 1,
  });
  const batch = { ...turn, activities: [activity, activity] };
  const save = api.coachTurns.confirmActivities;
  await expect(alice.mutation(save, batch)).rejects.toThrow("TURN_CLOSED");
  await alice.mutation(internal.coachTurns.finish, {
    ...turn,
    failed: false,
    draftOffered: true,
  });
  await expect(bob.mutation(save, batch)).rejects.toThrow("STALE_RECORD");
  const preview = () => alice.query(api.records.previewDeletion, { recordId });
  const before = await preview();
  const match = { plannedId: fridayId, version: 1 };
  for (const item of [
    { ...activity, match: { ...match, version: 2 } },
    { ...activity, type: "Indoor walk", match },
    { ...activity, type: "Dance", match },
    { ...activity, date: "2026-12-13", match },
  ]) {
    await expect(
      alice.mutation(save, { ...turn, activities: [activity, item] }),
    ).rejects.toMatchObject({ data: { code: "MATCH_CHANGED", index: 1 } });
    expect(await preview()).toEqual(before);
    expect((await alice.query(api.coachTurns.receipt, turn))?.receipts).toEqual(
      [],
    );
  }
  await expect(
    alice.mutation(save, {
      ...turn,
      activities: [
        { ...activity, match },
        { ...activity, match },
      ],
    }),
  ).rejects.toMatchObject({ data: { code: "MATCH_CHANGED", index: 1 } });
  expect(await preview()).toEqual(before);
  const saved = await alice.mutation(save, batch);
  expect(new Set(saved.map((r) => r.activityId)).size).toBe(2);
  expect(await alice.mutation(save, batch)).toEqual(saved);
  await startFixtureWork(alice, {
    ...turn,
    turnId: "two",
    consentVersion: 1,
    sequence: 2,
  });
  expect(await alice.mutation(save, batch)).toEqual(saved);
  for (const activities of [
    [activity],
    [activity, { ...activity, minutes: 10 }],
  ]) {
    await expect(alice.mutation(save, { ...turn, activities })).rejects.toThrow(
      "SUBMISSION_MISMATCH",
    );
  }
  await alice.mutation(
    api.activities.remove,
    await reviewRemoval(alice, {
      recordId,
      activityId: saved[0].activityId,
    }),
  );
  const after = await preview();
  expect(await alice.mutation(save, batch)).toEqual([
    { ...saved[0], status: "removed" },
    saved[1],
  ]);
  expect(await preview()).toEqual(after);
});

test("reviewed replay checks surviving matches and terminal item keys", async () => {
  const { t, alice } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const { fridayId } = await seedWeek45(t, recordId);
  const turn = { recordId, conversationId: "tab", turnId: "linked" };
  await startFixtureWork(alice, {
    ...turn,
    consentVersion: 1,
    sequence: 1,
  });
  await alice.mutation(internal.coachTurns.finish, {
    ...turn,
    failed: false,
    draftOffered: true,
  });
  const row = await t.run(({ db }) =>
    db
      .query("coachTurns")
      .withIndex("by_turn", (q) =>
        q
          .eq("recordId", recordId)
          .eq("conversationId", turn.conversationId)
          .eq("turnId", turn.turnId),
      )
      .unique(),
  );
  if (!row) throw new Error("Missing fixture turn");
  await expect(
    alice.mutation(api.activities.log, {
      recordId,
      submissionId: `review:${row._id}:0`,
      activity,
    }),
  ).rejects.toThrow("INVALID_SUBMISSION_ID");

  const linked = {
    ...activity,
    type: " walk ",
    minutes: 10,
    match: { plannedId: fridayId, version: 1 },
  };
  const batch = { ...turn, activities: [activity, linked] };
  const save = api.coachTurns.confirmActivities;
  const [first, second] = await alice.mutation(save, batch);
  const removed = await alice.mutation(
    api.activities.remove,
    await reviewRemoval(alice, {
      recordId,
      activityId: first.activityId,
    }),
  );
  const { receipt, link } = await t.run(async ({ db }) => {
    const receipt = await db
      .query("activityReceipts")
      .withIndex("by_record_activity", (q) =>
        q.eq("recordId", recordId).eq("activityId", first.activityId),
      )
      .unique();
    const link = await db
      .query("activityLinks")
      .withIndex("by_record_planned", (q) =>
        q.eq("recordId", recordId).eq("plannedId", fridayId),
      )
      .unique();
    return { receipt, link };
  });
  expect(link).toMatchObject({
    activityId: second.activityId,
    decision: { basis: "attempt" },
  });
  if (!receipt) throw new Error("Missing removed receipt");
  expect(receipt.digest).toBeUndefined();
  await t.run(({ db }) =>
    db.patch("plannedActivities", fridayId, { version: 2 }),
  );
  expect(
    await alice.mutation(save, {
      ...batch,
      activities: [{ ...activity, notes: "Edited" }, linked],
    }),
  ).toEqual([removed, second]);
  await expect(
    alice.mutation(save, {
      ...batch,
      activities: [
        activity,
        { ...linked, match: { ...linked.match, version: 2 } },
      ],
    }),
  ).rejects.toThrow("SUBMISSION_MISMATCH");

  await t.run(({ db }) =>
    db.patch("coachTurns", row._id, {
      activityIds: [second.activityId, first.activityId],
    }),
  );
  await expect(alice.mutation(save, batch)).rejects.toThrow(
    "SUBMISSION_MISMATCH",
  );
  await t.run(async ({ db }) => {
    await db.patch("coachTurns", row._id, {
      activityIds: [first.activityId, second.activityId],
    });
    await db.delete("activityReceipts", receipt._id);
  });
  await expect(alice.mutation(save, batch)).rejects.toThrow("MISSING_RECEIPT");
});

test("weekly entries require a valid past or current week and pillar, with exercise fields reserved for movement", async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-12-20T18:00:00Z"));
    const { alice } = await newPilot();
    const recordId = await startFixtureRecord(alice);
    const lunch = {
      type: "Lunch",
      date: null,
      week: "2026-W51",
      pillar: "nutrition" as const,
    };
    for (const invalid of [
      { ...lunch, week: undefined },
      { ...lunch, pillar: undefined },
      { ...lunch, week: "2026-W54" },
      { ...lunch, week: "2026-W52" },
      { ...lunch, date: "2026-12-13" },
      { ...lunch, repsBySet: [2] },
      { ...lunch, intensity: "light" },
      { ...activity, repsBySet: [-1] },
      { ...activity, repsBySet: [1.5] },
    ]) {
      await expect(
        alice.mutation(api.activities.log, {
          recordId,
          submissionId: "invalid",
          activity: invalid,
        }),
      ).rejects.toThrow();
    }
    const { activityId } = await alice.mutation(api.activities.log, {
      recordId,
      submissionId: "valid",
      activity: lunch,
    });
    await alice.mutation(api.activities.correct, {
      recordId,
      activityId,
      expectedVersion: 1,
      activity: { ...lunch, week: "2026-W50" },
    });
    const read = (week: string) =>
      alice.query(api.weekly.get, { week, asOf: "2026-12-20" });
    expect(await read("2026-W51")).toMatchObject({
      recorded: false,
      completedCount: 0,
      revision: 2,
    });
    expect(await read("2026-W50")).toMatchObject({
      recorded: true,
      completedCount: 1,
      revision: 1,
    });
    await alice.mutation(
      api.activities.remove,
      await reviewRemoval(alice, {
        recordId,
        activityId,
      }),
    );
    expect(await read("2026-W50")).toMatchObject({
      recorded: false,
      completedCount: 0,
      revision: 2,
    });
  } finally {
    vi.useRealTimers();
  }
});

test("another agreement invalidates an open removal preview", async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-12-20T18:00:00Z"));
    const { alice, bob } = await newPilot();
    const recordId = await startFixtureRecord(alice);
    const week = "2026-W51";
    const summary = () =>
      alice.query(api.weekly.get, { week, asOf: activity.date });
    await alice.mutation(api.planChanges.apply, {
      recordId,
      revision: 0,
      change: {
        kind: "createWeek",
        week,
        activities: [
          { type: "Walk", date: null, schedule: "After lunch", minutes: 30 },
          {
            type: "Time together",
            date: null,
            pillar: "connection",
            schedule: "Weekend",
            criteria: { kind: "done" },
          },
        ],
      },
    });
    const [{ id: walkId }, { id: connectionId }] = (await summary()).planned;
    const { activityId } = await alice.mutation(api.activities.log, {
      recordId,
      submissionId: "walk",
      activity: { ...activity, minutes: 30 },
      plannedId: walkId,
    });
    const target = { recordId, activityId };
    const turn = { recordId, conversationId: "tab", turnId: "together" };
    await startFixtureWork(alice, { ...turn, sequence: 1, consentVersion: 1 });
    const proposal = await alice.mutation(internal.proposals.offer, {
      ...turn,
      reason: "Walk with a friend",
      change: {
        kind: "linkActivity",
        basis: "shared",
        plannedId: connectionId,
        activityId,
      },
    });
    const preview = () => alice.query(api.activities.previewRemoval, target);
    const old = await preview();
    expect(old.affected).toEqual([
      {
        id: walkId,
        type: "Walk",
        label: expect.stringMatching(/Walk.*2026-W51.*30 min/),
      },
    ]);
    await expect(
      bob.query(api.activities.previewRemoval, {
        ...target,
        recordId: await startFixtureRecord(bob),
      }),
    ).rejects.toThrow("STALE_ACTIVITY");
    await alice.mutation(api.proposals.respond, {
      recordId,
      proposalId: proposal.id,
      decision: "accept",
    });
    await expect(
      alice.mutation(api.activities.remove, {
        ...target,
        revision: old.revision,
        expectedVersion: old.expectedVersion,
      }),
    ).rejects.toThrow("STALE_PREVIEW");
    await alice.mutation(api.activities.correct, {
      ...target,
      expectedVersion: 1,
      activity: { ...activity, minutes: 10 },
    });
    const after = await summary();
    expect(after).toMatchObject({
      completedCount: 1,
      knownMinutes: 10,
      counts: { partial: 1, fulfilled: 1 },
    });
    const { affected, ...approval } = await preview();
    expect(affected.map((x) => x.id).sort()).toEqual(
      [walkId, connectionId].sort(),
    );
    expect(await summary()).toEqual(after);
    await alice.mutation(api.activities.remove, { ...target, ...approval });
    expect((await summary()).counts.unknown).toBe(2);
  } finally {
    vi.useRealTimers();
  }
});

test("declined invitations fulfill repeated invitations but never an unagreed meetup", async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime(new Date("2026-12-20T18:00:00Z"));
  const { alice } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const week = "2026-W51";
  const summary = async () =>
    (await alice.query(api.weekly.get, { week, asOf: activity.date })).planned;
  const invitation = {
    type: "Invite",
    date: null,
    pillar: "connection",
    schedule: "Weekend",
    criteria: { kind: "done" },
  } as const;
  await alice.mutation(api.planChanges.apply, {
    recordId,
    revision: 0,
    change: {
      kind: "createWeek",
      week,
      activities: [
        { ...invitation, times: 2 },
        { ...invitation, type: "Meet up" },
      ],
    },
  });
  const plannedId = (await summary())[0].id;
  for (const submissionId of ["one", "two"]) {
    await alice.mutation(api.activities.log, {
      recordId,
      submissionId,
      activity: {
        date: null,
        week,
        type: "Invite",
        pillar: "connection",
        notes: "Declined",
      },
      plannedId,
      requirePlannedMatch: true,
    });
    if (submissionId === "one")
      expect((await summary())[0]).toMatchObject({
        fulfilledCount: 1,
        outcome: { status: "partial" },
      });
  }
  expect(
    (await summary()).map((p) => [p.fulfilledCount, p.outcome.status]),
  ).toEqual([
    [2, "fulfilled"],
    [0, "unknown"],
  ]);
});

test("weekly totals recheck the week before saving", async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime(new Date("2026-12-20T18:00:00Z"));
  const week = "2026-W51";
  const lunch = { type: "Lunch", pillar: "nutrition" as const, week };
  for (const mode of ["total", "additional", "stale"] as const) {
    const { alice, bob } = await newPilot();
    const recordId = await startFixtureRecord(alice);
    const monday = { ...lunch, date: "2026-12-14" };
    await alice.mutation(api.activities.log, {
      recordId,
      submissionId: "monday",
      activity: monday,
    });
    const read = () =>
      alice.query(api.weekly.get, { week, asOf: activity.date });
    const report = {
      ...lunch,
      type: " lunch ",
      count: 2,
      mode: mode === "stale" ? ("total" as const) : mode,
    };
    const review = () =>
      alice.query(api.activities.reviewCount, { recordId, report });
    const { items, basis, known } = await review();
    expect(known).toBe(1);
    const args = { recordId, key: "lunch", items, basis };
    const save = () => alice.mutation(api.activities.logBatch, args);
    await expect(bob.mutation(api.activities.logBatch, args)).rejects.toThrow(
      "STALE_RECORD",
    );
    if (mode === "stale") {
      await alice.mutation(api.activities.log, {
        recordId,
        submissionId: "tab-B",
        activity: { ...lunch, date: null },
      });
      const before = await read();
      await expect(save()).rejects.toThrow("COUNT_CHANGED");
      expect(await read()).toEqual(before);
      expect(await review()).toMatchObject({ known: 2, items: [] });
      continue;
    }
    const receipts = await save();
    expect(await save()).toEqual(receipts);
    const summary = await read();
    expect(summary.completedCount).toBe(mode === "total" ? 2 : 3);
    expect(summary.activities.filter((a) => a.date !== null)).toHaveLength(1);
    expect((await review()).known).toBe(summary.completedCount);
    const removed = await alice.mutation(
      api.activities.remove,
      await reviewRemoval(alice, {
        recordId,
        activityId: receipts[0].activityId,
      }),
    );
    expect(await save()).toEqual([removed, ...receipts.slice(1)]);
    await expect(
      alice.mutation(api.activities.logBatch, { ...args, basis: undefined }),
    ).rejects.toThrow("SUBMISSION_MISMATCH");
    await expect(
      alice.mutation(api.activities.logBatch, {
        ...args,
        items: [{ ...items[0], notes: "changed" }, ...items.slice(1)],
      }),
    ).rejects.toThrow("SUBMISSION_MISMATCH");
  }
});

test("batch matches are checked per pair before saving any row", async () => {
  const { alice, t } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const { fridayId } = await seedWeek45(t, recordId);
  const match = {
    plannedId: fridayId,
    version: 1,
    decision: { basis: "attempt" as const },
  };
  const row = { ...activity, pillar: "movement" as const, matches: [match] };
  const save = (matches: typeof row.matches, key = "batch") =>
    alice.mutation(api.activities.logBatch, {
      recordId,
      key,
      items: [row, { ...row, matches, minutes: 20 }],
    });
  const before = await alice.query(api.records.previewDeletion, { recordId });
  await expect(save([match, match])).rejects.toMatchObject({
    data: { code: "MATCH_CHANGED", index: 1 },
  });
  await expect(save([{ ...match, version: 2 }])).rejects.toMatchObject({
    data: { code: "MATCH_CHANGED", index: 1 },
  });
  await expect(save([match], "review:private")).rejects.toThrow(
    "INVALID_SUBMISSION_ID",
  );
  expect(await alice.query(api.records.previewDeletion, { recordId })).toEqual(
    before,
  );
  const saved = await save([match]);
  expect(saved).toHaveLength(2);
  const plan = () => t.run(({ db }) => db.get("plannedActivities", fridayId));
  expect((await plan())?.version).toBe(2);
  expect(await save([match])).toEqual(saved);
  expect((await plan())?.version).toBe(2);
  const edit = {
    recordId,
    activityId: saved[0].activityId,
    expectedVersion: 1,
  };
  await alice.mutation(api.activities.correct, {
    ...edit,
    activity: { ...activity, notes: "Private" },
  });
  expect((await plan())?.version).toBe(2);
  await alice.mutation(api.activities.correct, {
    ...edit,
    expectedVersion: 2,
    activity: { ...activity, minutes: 10 },
  });
  expect((await plan())?.version).toBe(3);
  await expect(save([])).rejects.toThrow("SUBMISSION_MISMATCH");
  const removed = await alice.mutation(
    api.activities.remove,
    await reviewRemoval(alice, { recordId, activityId: saved[1].activityId }),
  );
  expect((await plan())?.version).toBe(4);
  expect(await save([match])).toEqual([saved[0], removed]);
  await expect(
    alice.mutation(api.activities.logBatch, {
      recordId,
      key: "batch",
      items: [{ ...row, minutes: 20 }, row],
    }),
  ).rejects.toThrow("SUBMISSION_MISMATCH");
});

test("one reviewed row credits two selected commitments and rejects forged shared or substitution decisions", async () => {
  const { t, alice } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const { mondayId, fridayId } = await seedWeek45(t, recordId);
  const week = "2026-W51";
  const effective = {
    pillar: "connection" as const,
    type: "Visit",
    date: null,
    criteria: { kind: "done" as const },
    times: 1,
    goalIds: [],
    schedule: "",
  };
  await t.run(({ db }) =>
    db.patch("plannedActivities", mondayId, { effective }),
  );
  const decision = {
    basis: "shared" as const,
    targetPillar: effective.pillar,
    targetType: effective.type,
    pillar: "movement" as const,
    type: "Walk",
    week,
  };
  const save = (selected: Match["decision"]) =>
    alice.mutation(api.activities.logBatch, {
      recordId,
      key: "both",
      items: [
        {
          ...activity,
          pillar: "movement",
          minutes: 30,
          matches: [
            { plannedId: fridayId, version: 1, decision: { basis: "attempt" } },
            { plannedId: mondayId, version: 1, decision: selected },
          ],
        },
      ],
    });
  for (const forged of [
    { ...decision, targetType: "Something else" },
    { ...decision, type: "Dance" },
    { basis: "fallback" as const, condition: "rain" },
    { basis: "substitution" as const, fingerprint: "fake" },
  ])
    await expect(save(forged)).rejects.toMatchObject({
      data: { code: "MATCH_CHANGED", index: 0 },
    });
  const receipts = await save(decision);
  expect(receipts).toHaveLength(1);
  const summary = await alice.query(api.weekly.get, {
    week,
    asOf: activity.date,
  });
  expect(summary.completedCount).toBe(4);
  expect(
    summary.planned
      .filter((p) => p.id === mondayId || p.id === fridayId)
      .map((p) => p.fulfilledCount),
  ).toEqual([1, 1]);
});
