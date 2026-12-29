import { expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { newPilot, startFixtureRecord } from "./test.setup";
import { validateLocalDate, weekBounds, weekOf } from "./domain/calendar";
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

  const removal = {
    recordId,
    activityId: firstReceipt.activityId,
    expectedVersion: 2,
  };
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
  await alice.mutation(internal.coachTurns.reserve, {
    ...turn,
    consentVersion: 1,
    sequence: 1,
  });
  const before = await alice.query(api.records.previewDeletion, { recordId });
  // Both entries pass normalization. The second link is checked during the save.
  await expect(
    alice.mutation(internal.coachTurns.saveActivities, {
      ...turn,
      activities: [activity, { ...activity, plannedId: fridayId }],
    }),
  ).rejects.toThrow("INVALID_PLANNED_ACTIVITY");
  expect(await alice.query(api.records.previewDeletion, { recordId })).toEqual(
    before,
  );
  expect(await alice.query(api.coachTurns.receipt, turn)).toEqual({
    state: "running",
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
  await alice.mutation(internal.coachTurns.reserve, {
    ...turn,
    consentVersion: 1,
    sequence: 1,
  });
  const week = weekOf(activity.date);
  const batch = { ...turn, activities: [activity, activity] };
  const receipts = await alice.mutation(
    internal.coachTurns.saveActivities,
    batch,
  );
  expect(new Set(receipts.map(({ activityId }) => activityId)).size).toBe(2);
  const preview = () => alice.query(api.records.previewDeletion, { recordId });
  const saved = await preview();
  expect(saved.counts.activities).toBe(2);
  expect(
    await alice.mutation(internal.coachTurns.saveActivities, batch),
  ).toEqual(receipts);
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
  const proposal = await alice.mutation(internal.proposals.offer, {
    ...turn,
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
            .withIndex("by_record_date", (q) => q.eq("recordId", recordId))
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
