import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { newPilot, startFixtureRecord, startFixtureWork } from "./test.setup";
import { factDigest } from "./coachingFacts";

afterEach(() => {
  vi.unstubAllEnvs();
});

test("starting a record across tabs grants storage only", async () => {
  const { t, alice, aliceId } = await newPilot();
  const other = t.withIdentity({ subject: aliceId });
  const { selection: oldSelection } = await alice.query(api.records.current);
  vi.stubEnv("COACH_MODEL", "second-model");
  const { selection } = await alice.query(api.records.current);
  const recordId = await alice.mutation(api.records.start, {
    timeZone: "America/Chicago",
  });
  await expect(
    other.mutation(api.records.start, {
      timeZone: "America/Chicago",
      selection: oldSelection,
    }),
  ).resolves.toBe(recordId);
  await expect(other.query(api.records.current)).resolves.toMatchObject({
    record: { recordId },
    chatPermission: "off",
    consentVersion: null,
  });
  await expect(
    alice.mutation(internal.coachTurns.reserve, {
      recordId,
      conversationId: "tab",
      turnId: "before",
      sequence: 1,
      consentVersion: 1,
    }),
  ).rejects.toThrow("CONSENT_REQUIRED");
  await alice.mutation(api.activities.log, {
    recordId,
    submissionId: "direct",
    activity: { date: "2026-12-18", type: "Walk", minutes: null },
  });
  expect(
    (await alice.query(api.records.previewDeletion, { recordId })).counts
      .activities,
  ).toBe(1);
  await expect(
    alice.mutation(api.records.renewConsent, {
      recordId,
      selection: oldSelection,
    }),
  ).rejects.toThrow("CONSENT_REQUIRED");
  await alice.mutation(api.records.renewConsent, { recordId, selection });
  await expect(other.query(api.records.current)).resolves.toMatchObject({
    chatPermission: "on",
    consentVersion: 1,
  });

  await expect(
    alice.mutation(api.records.start, {
      timeZone: "America/Chicago",
      selection,
    }),
  ).resolves.toBe(recordId);
  await expect(other.query(api.records.current)).resolves.toMatchObject({
    chatPermission: "on",
    consentVersion: 1,
  });
});

test("record setup validates the time zone and keeps accounts separate", async () => {
  const { alice, bob } = await newPilot();
  await expect(
    alice.mutation(api.records.start, { timeZone: "Mars/Olympus" }),
  ).rejects.toThrow("INVALID_TIME_ZONE");
  const { selection } = await alice.query(api.records.current);
  const ids = await Promise.all([
    alice.mutation(api.records.start, {
      timeZone: "America/Chicago",
      selection,
    }),
    alice.mutation(api.records.start, { timeZone: "America/Chicago" }),
  ]);
  expect(new Set(ids).size).toBe(1);
  await expect(alice.query(api.records.current)).resolves.toEqual({
    record: {
      recordId: ids[0],
      timeZone: "America/Chicago",
      contextVersion: 0,
    },
    selection,
    chatPermission: "off",
    consentVersion: null,
  });
  await expect(bob.query(api.records.current)).resolves.toMatchObject({
    record: null,
    consentVersion: null,
  });
});

test("renewal requires the selection shown, even across tabs", async () => {
  const { alice, t, aliceId, bob } = await newPilot();
  const other = t.withIdentity({ subject: aliceId });
  vi.stubEnv("COACH_MODEL", "second-model");
  const recordId = await startFixtureRecord(alice);
  const before = await alice.query(api.records.previewDeletion, { recordId });
  const old = await other.query(api.records.current);
  expect(old.consentVersion).toBe(1);
  vi.stubEnv("COACH_MODEL", "third-model");
  const next = await alice.query(api.records.current);
  expect(next.consentVersion).toBeNull();
  expect(next.chatPermission).toBe("review-required");
  vi.stubEnv("COACH_MODEL", "second-model");
  await expect(other.query(api.records.current)).resolves.toEqual(old);
  vi.stubEnv("COACH_MODEL", "third-model");
  await expect(
    other.mutation(api.records.renewConsent, {
      recordId,
      selection: old.selection,
    }),
  ).rejects.toThrow("CONSENT_REQUIRED");
  await expect(
    bob.mutation(api.records.renewConsent, {
      recordId,
      selection: next.selection,
    }),
  ).rejects.toThrow("ACTIVE_RECORD_REQUIRED");
  await alice.mutation(api.records.renewConsent, {
    recordId,
    selection: next.selection,
  });
  await expect(other.query(api.records.current)).resolves.toEqual({
    ...next,
    chatPermission: "on",
    consentVersion: 2,
  });
  await expect(
    other.mutation(api.records.confirmDeletion, {
      recordId,
      revision: before.revision,
    }),
  ).resolves.toBe("stale");
  const after = await alice.query(api.records.previewDeletion, { recordId });
  expect(after.counts).toEqual(before.counts);
  await other.mutation(api.records.renewConsent, {
    recordId,
    selection: {
      ...next.selection,
      providers: next.selection.providers.slice().reverse(),
    },
  });
  expect(await alice.query(api.records.previewDeletion, { recordId })).toEqual(
    after,
  );
  await expect(
    other.mutation(internal.coachTurns.reserve, {
      recordId,
      conversationId: "other",
      turnId: "old",
      consentVersion: 1,
      sequence: 1,
    }),
  ).rejects.toThrow("CONSENT_REQUIRED");
});

test.each(["missing", "changed providers"])(
  "a record with %s consent can still log directly",
  async (reason) => {
    const { t, alice } = await newPilot();
    const recordId = await startFixtureRecord(alice);
    const { selection } = await alice.query(api.records.current);
    // Simulate a record saved under the earlier schema or provider policy.
    await t.run(({ db }) =>
      db.patch("records", recordId, {
        consent:
          reason === "missing"
            ? undefined
            : {
                version: 1,
                selection: {
                  ...selection,
                  providers: selection.providers.slice(1),
                },
              },
      }),
    );
    expect((await alice.query(api.records.current)).consentVersion).toBeNull();
    const turn = {
      recordId,
      conversationId: "tab",
      turnId: "one",
      consentVersion: 1,
      sequence: 1,
    };
    await expect(
      alice.mutation(internal.coachTurns.reserve, turn),
    ).rejects.toThrow("CONSENT_REQUIRED");
    await alice.mutation(api.activities.log, {
      recordId,
      submissionId: "direct",
      activity: { date: "2026-12-18", type: "Walk", minutes: null },
    });
    expect(
      (await alice.query(api.records.previewDeletion, { recordId })).counts
        .activities,
    ).toBe(1);
    await alice.mutation(api.records.renewConsent, { recordId, selection });
    const consentVersion = reason === "missing" ? 1 : 2;
    await expect(
      alice.mutation(internal.coachTurns.reserve, { ...turn, consentVersion }),
    ).resolves.toMatchObject({ selection });
  },
);

test("only changes to saved facts or preferences invalidate the preview", async () => {
  const { alice } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const preview = () => alice.query(api.records.previewDeletion, { recordId });
  const turn = { recordId, turnId: "first", conversationId: "browser" };
  const first = await preview();
  await startFixtureWork(alice, {
    ...turn,
    consentVersion: 1,
    sequence: 1,
  });
  const defaults = await alice.query(api.reminders.preferences);
  await alice.mutation(api.reminders.update, defaults);
  expect(await preview()).toEqual(first);

  const preferences = { ...defaults, timeZone: "America/Denver" };
  await alice.mutation(api.reminders.update, preferences);
  await expect(
    alice.mutation(api.records.confirmDeletion, {
      recordId,
      revision: first.revision,
    }),
  ).resolves.toBe("stale");
  const week = "2026-W51";

  await alice.mutation(internal.coachingFacts.saveReview, {
    expectedVersion: 0,
    ...turn,
    week,
    answers: { helped: null, changes: null },
    complete: false,
  });
  const prior = await preview();
  await alice.mutation(api.reminders.update, preferences);

  await alice.mutation(internal.coachingFacts.saveReview, {
    expectedVersion: 1,
    ...turn,
    week,
    answers: { helped: null },
    complete: false,
  });
  expect(await preview()).toEqual(prior);
  await alice.mutation(internal.coachingFacts.saveReview, {
    expectedVersion: 1,
    ...turn,
    week,
    answers: {},
    complete: true,
  });
  await expect(
    alice.mutation(api.records.confirmDeletion, {
      recordId,
      revision: prior.revision,
    }),
  ).resolves.toBe("stale");
  const completed = await preview();
  expect(completed.counts).toEqual(prior.counts);
  await alice.mutation(internal.coachTurns.finish, { ...turn, failed: false });
  expect(await preview()).toEqual(completed);
});

test("deletion retires the exact active record", async () => {
  vi.useFakeTimers();
  try {
    const { t, alice, bob } = await newPilot();
    const recordId = await startFixtureRecord(alice);
    const bobsRecordId = await startFixtureRecord(bob);
    const preview = await alice.query(api.records.previewDeletion, {
      recordId,
    });
    expect(preview.counts).toEqual({ records: 1, activities: 0 });
    await expect(
      bob.query(api.records.previewDeletion, { recordId }),
    ).rejects.toThrow("ACTIVE_RECORD_REQUIRED");
    await expect(
      bob.mutation(api.records.confirmDeletion, {
        recordId,
        revision: preview.revision,
      }),
    ).rejects.toThrow("ACTIVE_RECORD_REQUIRED");

    const preferences = await alice.query(api.reminders.preferences);
    await alice.mutation(api.reminders.update, {
      ...preferences,
      timeZone: "America/New_York",
    });
    await expect(
      alice.mutation(api.records.confirmDeletion, {
        recordId,
        revision: preview.revision,
      }),
    ).resolves.toBe("stale");

    const fresh = await alice.query(api.records.previewDeletion, { recordId });
    expect(fresh.counts).toEqual(preview.counts);
    await alice.mutation(api.reminders.update, {
      ...preferences,
      timeZone: "America/New_York",
    });
    await expect(
      alice.mutation(api.records.confirmDeletion, {
        recordId,
        revision: fresh.revision,
      }),
    ).resolves.toBe("deleting");
    await expect(alice.query(api.records.current)).resolves.toMatchObject({
      record: null,
      consentVersion: null,
    });
    await expect(alice.query(api.records.deletionStatus, {})).resolves.toBe(
      "deleting",
    );
    await expect(bob.query(api.records.deletionStatus, {})).resolves.toBeNull();

    const replacementId = await startFixtureRecord(alice);
    expect(replacementId).not.toBe(recordId);
    await expect(
      alice.mutation(api.records.confirmDeletion, {
        recordId,
        revision: fresh.revision,
      }),
    ).rejects.toThrow("ACTIVE_RECORD_REQUIRED");

    await t.finishAllScheduledFunctions(vi.runAllTimers);
    await expect(
      alice.query(api.records.deletionStatus, {}),
    ).resolves.toBeNull();
    await expect(
      t.run((ctx) => ctx.db.get("records", recordId)),
    ).resolves.toBeNull();
    await expect(alice.query(api.records.current, {})).resolves.toMatchObject({
      record: { recordId: replacementId },
    });
    await expect(bob.query(api.records.current, {})).resolves.toMatchObject({
      record: { recordId: bobsRecordId },
    });
  } finally {
    vi.useRealTimers();
  }
});

test("a revoked invitation blocks access to an existing record", async () => {
  const { t, alice } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  await expect(alice.query(api.records.current, {})).resolves.toMatchObject({
    record: { recordId },
  });
  await t.mutation(internal.pilot.setInvite, {
    email: "alice@example.test",
    enabled: false,
  });
  await expect(alice.query(api.records.current, {})).rejects.toThrow(
    "INVITATION_REQUIRED",
  );
  await expect(
    alice.query(api.records.previewDeletion, { recordId }),
  ).rejects.toThrow("INVITATION_REQUIRED");
});

test("goals are private, invalidate deletion previews and are purged with their record", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-20T18:00:00Z"));
  try {
    const { alice, bob, t } = await newPilot();
    const recordId = await startFixtureRecord(alice);
    const bobsRecordId = await startFixtureRecord(bob);
    const preview = () =>
      alice.query(api.records.previewDeletion, { recordId });
    const before = await preview();
    const args = {
      recordId,
      revision: before.revision,
      words: "Wake up feeling rested",
      pillar: "sleep",
    } as const;
    await expect(bob.mutation(api.goals.create, args)).rejects.toThrow(
      "ACTIVE_RECORD_REQUIRED",
    );
    const id = await alice.mutation(api.goals.create, args);
    await expect(
      alice.mutation(api.records.confirmDeletion, {
        recordId,
        revision: before.revision,
      }),
    ).resolves.toBe("stale");
    const afterCreate = await preview();
    expect(afterCreate.counts.goals).toBe(1);

    const focusArgs = { recordId, id, revision: afterCreate.revision };
    await expect(bob.mutation(api.goals.focus, focusArgs)).rejects.toThrow(
      "ACTIVE_RECORD_REQUIRED",
    );
    await alice.mutation(api.goals.focus, focusArgs);
    await expect(
      alice.mutation(api.records.confirmDeletion, {
        recordId,
        revision: afterCreate.revision,
      }),
    ).resolves.toBe("stale");
    const otherGoal = await bob.mutation(api.goals.create, {
      ...args,
      recordId: bobsRecordId,
      revision: (await bob.query(api.goals.list, { recordId: bobsRecordId }))
        .revision,
    });
    const fresh = await preview();
    expect(fresh.counts).toEqual(afterCreate.counts);
    await expect(
      alice.mutation(api.records.confirmDeletion, {
        recordId,
        revision: fresh.revision,
      }),
    ).resolves.toBe("deleting");
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    await expect(t.run(({ db }) => db.get("goals", id))).resolves.toBeNull();
    await expect(
      t.run(({ db }) => db.get("goals", otherGoal)),
    ).resolves.toMatchObject({
      recordId: bobsRecordId,
    });
    await expect(
      t.run(({ db }) => db.get("records", recordId)),
    ).resolves.toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test("routine templates are private, invalidate deletion previews and purge with their plan", async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime(new Date("2026-12-20T18:00Z"));
  const { alice, bob, t } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  await alice.mutation(api.planChanges.apply, {
    recordId,
    revision: 0,
    change: {
      kind: "createWeek",
      week: "2026-W51",
      activities: [
        {
          type: "Walk",
          date: null,
          schedule: "",
          criteria: { kind: "done" },
          repeat: { kind: "routine", ongoing: true, cue: "Breakfast" },
        },
      ],
    },
  });
  const preview = () => alice.query(api.records.previewDeletion, { recordId });
  const before = await preview();
  expect(before.counts.routines).toBe(1);
  const [routine] = await alice.query(api.routines.list, { recordId });
  const pause = {
    recordId,
    id: routine.id,
    revision: routine.revision,
    plan: null,
  };
  await expect(bob.mutation(api.routines.update, pause)).rejects.toThrow(
    "ACTIVE_RECORD_REQUIRED",
  );
  await expect(bob.query(api.routines.list, { recordId })).rejects.toThrow(
    "ACTIVE_RECORD_REQUIRED",
  );
  await alice.mutation(api.routines.update, pause);
  const confirm = (revision: number) =>
    alice.mutation(api.records.confirmDeletion, { recordId, revision });
  expect(await confirm(before.revision)).toBe("stale");
  expect(await confirm((await preview()).revision)).toBe("deleting");
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await t.run(({ db }) => db.query("routines").first())).toBeNull();
});

test("private reviews and ratings invalidate previews and purge only their owner's history", async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-20T18:00:00Z"));
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { alice, bob, t } = await newPilot();
  const recordId = await startFixtureRecord(alice),
    other = await startFixtureRecord(bob);
  const preview = () => alice.query(api.records.previewDeletion, { recordId });
  const before = await preview();
  const submit = {
    recordId,
    revision: 0,
    values: {
      sleep: 3,
      stress: 3,
      movement: 3,
      nutrition: 3,
      connection: 3,
      substances: 3,
    },
  };
  await expect(
    bob.mutation(api.lifestyleReviews.submit, submit),
  ).rejects.toThrow();
  await bob.mutation(api.lifestyleReviews.submit, {
    ...submit,
    recordId: other,
    values: { sleep: 3 },
  });
  await alice.mutation(api.lifestyleReviews.submit, submit);
  const args = { recordId, asOf: "2026-12-20" };
  await expect(bob.query(api.lifestyleReviews.history, args)).rejects.toThrow();
  const [rating] = (await alice.query(api.lifestyleReviews.history, args))
    .reviews[0].ratings;
  const edit = { recordId, id: rating.id, version: rating.version, value: 4 };
  await expect(
    bob.mutation(api.lifestyleReviews.edit, { ...edit, recordId: other }),
  ).rejects.toThrow();
  const confirm = (revision: number) =>
    alice.mutation(api.records.confirmDeletion, { recordId, revision });
  expect(await confirm(before.revision)).toBe("stale");
  const saved = await preview();
  expect(saved.counts).toMatchObject({ ratings: 6, lifestyleReviews: 1 });
  await alice.mutation(api.lifestyleReviews.edit, { ...edit, value: 3 });
  expect(await preview()).toEqual(saved);
  await alice.mutation(api.lifestyleReviews.edit, edit);
  expect(await confirm(saved.revision)).toBe("stale");
  expect(await confirm((await preview()).revision)).toBe("deleting");
  await t.mutation(internal.records.purge, { recordId });
  expect(
    await t.run((ctx) =>
      ctx.db
        .query("ratings")
        .withIndex("by_record_review_pillar", (q) => q.eq("recordId", recordId))
        .collect(),
    ),
  ).toHaveLength(2);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  for (const table of ["ratings", "lifestyleReviews"] as const) {
    expect(
      await t.run(async (ctx) =>
        (await ctx.db.query(table).collect()).map((row) => row.recordId),
      ),
    ).toEqual([other]);
  }
});

test("profile reviews change the deletion preview only on approval and preserve skips on deletion", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-20T18:00:00Z"));
  try {
    const { alice, bob, t } = await newPilot();
    const recordId = await startFixtureRecord(alice);
    const preview = () =>
      alice.query(api.records.previewDeletion, { recordId });
    const before = await preview();
    async function prepare(
      conversationId: string,
      version: number,
      answers: Record<string, string | null>,
    ) {
      const turn = { recordId, conversationId, turnId: "first" };
      await startFixtureWork(alice, {
        ...turn,
        consentVersion: 1,
        sequence: 1,
      });
      const digest = await factDigest(turn, { version, answers });
      await alice.mutation(internal.coachTurns.finish, {
        ...turn,
        failed: false,
        factOffer: { version, digest },
      });
      return { ...turn, version, answers };
    }
    const args = await prepare("initial", 0, {
      health: null,
      preferences: "Morning",
    });
    const other = await prepare("parallel", 0, { constraints: "Rain" });
    expect(await preview()).toEqual(before);
    await alice.mutation(api.coachingFacts.confirm, args);
    for (const stale of [args, other])
      await expect(
        alice.mutation(api.coachingFacts.confirm, stale),
      ).rejects.toThrow("STALE_FACT");
    await expect(
      bob.query(api.coachingFacts.list, { recordId }),
    ).rejects.toThrow("ACTIVE_RECORD_REQUIRED");
    const after = await preview();
    expect(after.counts.coachingFacts).toBe(1);
    expect(
      await alice.mutation(api.records.confirmDeletion, {
        recordId,
        revision: before.revision,
      }),
    ).toBe("stale");
    await alice.mutation(
      api.coachingFacts.confirm,
      await prepare("same", 1, { health: null }),
    );
    expect(await preview()).toEqual(after);
    await alice.mutation(
      api.coachingFacts.confirm,
      await prepare("correct", 1, { preferences: "Evening" }),
    );
    expect(
      (await alice.query(api.records.current)).record?.contextVersion,
    ).toBe(1);
    const edit = { recordId, topic: "preferences", version: 2, words: null };
    await expect(bob.mutation(api.coachingFacts.edit, edit)).rejects.toThrow(
      "ACTIVE_RECORD_REQUIRED",
    );
    await alice.mutation(api.coachingFacts.edit, edit);
    expect(await alice.query(api.coachingFacts.list, { recordId })).toEqual([]);
    expect(
      await t.run(
        async ({ db }) => (await db.query("profiles").unique())?.answers,
      ),
    ).toEqual({ health: null });
    const final = await preview();
    expect(final.counts.coachingFacts).toBe(1);
    expect(
      await alice.mutation(api.records.confirmDeletion, {
        recordId,
        revision: final.revision,
      }),
    ).toBe("deleting");
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await t.run(({ db }) => db.query("profiles").first())).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});
