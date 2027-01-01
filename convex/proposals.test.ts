import { expect, onTestFinished, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { PlanChange, ProposalView } from "./proposals";
import {
  reviewRemoval,
  newPilot,
  startFixtureRecord,
  startFixtureWork,
} from "./test.setup";
import { weekVersion } from "./weekly";
import { seedWeek45 } from "./weekFixtures";

const week = "2026-W51";
const activity = { type: "Walk", date: "2026-12-18", minutes: 30 };
const draft = {
  ...activity,
  intensity: "moderate",
  schedule: "Breakfast",
  localTime: "08:00",
};

async function setup() {
  const { t, alice, bob } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const ids = await seedWeek45(t, recordId);
  const turn = { recordId, conversationId: "tab", turnId: "first" };
  const sequences = new Map<string, number>();
  const advance = (turnId: string) => {
    const sequence = sequences.get(turnId) ?? sequences.size + 1;
    sequences.set(turnId, sequence);
    return startFixtureWork(alice, {
      ...turn,
      turnId,
      consentVersion: 1,
      sequence,
    });
  };
  await advance(turn.turnId);
  const offer = (change: PlanChange, turnId = turn.turnId) =>
    alice.mutation(internal.proposals.offer, {
      ...turn,
      turnId,
      reason: "Fits your schedule",
      change,
    });
  const respond = (
    { id }: ProposalView,
    decision: "accept" | "decline" = "accept",
    reviewedKind?:
      | "unskipActivity"
      | "unlinkActivity"
      | "reconsiderSubstitution",
  ) =>
    alice.mutation(api.proposals.respond, {
      recordId,
      proposalId: id,
      decision,
      ...(reviewedKind !== undefined && { reviewedKind }),
    });
  const summary = (which = week) =>
    alice.query(api.weekly.get, { week: which, asOf: activity.date });
  const link = {
    kind: "linkActivity",
    plannedId: ids.fridayId,
    activityId: ids.danceId,
    basis: "substitution",
  } as const;
  return {
    ...ids,
    recordId,
    t,
    alice,
    bob,
    turn,
    advance,
    offer,
    respond,
    summary,
    link,
  };
}

test("a confirmed substitution reuses the dance without double counting", async () => {
  const { alice, recordId, offer, respond, summary, link, fridayId, danceId } =
    await setup();
  const proposal = await offer(link);
  expect(proposal).toMatchObject({ state: "pending", change: link });
  expect((await summary()).knownMinutes).toBe(45);
  const { id, version, entryLabel, ...dance } = (
    await summary()
  ).activities.find((item) => item.id === danceId)!;
  const args = { recordId, activityId: id, expectedVersion: version };
  await alice.mutation(api.activities.correct, {
    ...args,
    activity: { ...dance, notes: "Note" },
  });
  await expect(respond(proposal)).resolves.toMatchObject({ state: "applied" });
  const outcome = async () =>
    (await summary()).planned.find((item) => item.id === fridayId)?.outcome;
  await expect(summary()).resolves.toMatchObject({
    knownMinutes: 45,
    counts: { fulfilled: 2, partial: 1 },
  });
  await expect(outcome()).resolves.toEqual({
    status: "fulfilled",
    activityId: danceId,
  });
  await alice.mutation(api.activities.correct, {
    ...args,
    expectedVersion: 2,
    activity: dance,
  });
  await expect(outcome()).resolves.toMatchObject({ status: "fulfilled" });
  await alice.mutation(api.activities.correct, {
    ...args,
    expectedVersion: 3,
    activity: { ...dance, minutes: 26 },
  });
  await expect(outcome()).resolves.toMatchObject({
    reason: "incompatible_link",
  });
  await alice.mutation(
    api.activities.remove,
    await reviewRemoval(alice, {
      recordId,
      activityId: id,
    }),
  );
  await expect(outcome()).resolves.toEqual({
    status: "unknown",
    reason: "no_link",
  });
});

test("proposal review derives current activity details without storing copies", async () => {
  const { alice, t, recordId, turn, offer, link, danceId } = await setup();
  const proposal = await offer(link);
  expect(proposal.context?.join(" ")).toContain("Dance");
  expect(proposal.review?.at(-1)).toMatchObject({
    label: expect.stringMatching(/^Completed · Entry #/),
    day: { date: "2026-12-19" },
    details: expect.arrayContaining(["Dance", "25 min"]),
  });
  const stored = await t.run(({ db }) => db.get("proposals", proposal.id));
  expect(stored).not.toHaveProperty("context");
  expect(stored).not.toHaveProperty("review");
  await expect(
    t.run(({ db }) =>
      db.insert("proposals", {
        ...turn,
        reason: "Copy",
        change: link,
        context: ["Completed · Dance"],
        versions: [],
        state: "declined",
      } as never),
    ),
  ).rejects.toThrow();
  await alice.mutation(internal.coachTurns.finish, { ...turn, failed: false });
  const live = (await alice.query(api.coachTurns.receipt, turn))?.proposal;
  expect(live?.context?.join(" ")).toContain("Dance");
  expect(live?.review).toEqual(proposal.review);
  await alice.mutation(
    api.activities.remove,
    await reviewRemoval(alice, {
      recordId,
      activityId: danceId,
    }),
  );
  const preview = () => alice.query(api.records.previewDeletion, { recordId });
  const snapshot = await preview();
  const receipt = await alice.query(api.coachTurns.receipt, turn);
  expect(receipt?.proposal).toMatchObject({ state: "stale", context: [] });
  expect(receipt?.proposal?.review).toBeUndefined();
  expect(await preview()).toEqual(snapshot);
  expect(JSON.stringify(receipt)).not.toContain("Dance");
  const rows = await t.run(({ db }) => db.query("proposals").collect());
  expect(rows.every((row) => !("context" in row))).toBe(true);
  await expect(
    alice.mutation(api.proposals.respond, {
      recordId,
      proposalId: proposal.id,
      decision: "accept",
    }),
  ).resolves.toMatchObject({ state: "stale" });
});

test("revisions can clear an agreed time and fallback", async () => {
  const { t, offer, respond, summary, fridayId } = await setup();
  await t.run(async ({ db }) => {
    const row = await db.get("plannedActivities", fridayId);
    await db.patch("plannedActivities", fridayId, {
      effective: { ...row!.effective, localTime: "08:00" },
    });
  });
  const proposal = await offer({
    kind: "reviseActivity",
    plannedId: fridayId,
    patch: { localTime: null, fallback: null },
  });
  await expect(respond(proposal)).resolves.toMatchObject({ state: "applied" });
  const planned = (await summary()).planned.find((row) => row.id === fridayId)!;
  expect(planned.localTime).toBeUndefined();
  expect(planned.fallback).toBeUndefined();
});

test("coach summary distinguishes an emptied plan from a missing plan", async () => {
  const {
    alice,
    turn,
    offer,
    respond,
    fridayId,
    mondayId,
    wednesdayId,
    advance,
  } = await setup();
  for (const [index, plannedId] of [
    fridayId,
    mondayId,
    wednesdayId,
  ].entries()) {
    const turnId = index === 0 ? turn.turnId : `remove-${index}`;
    if (index) await advance(turnId);
    await respond(
      await offer({ kind: "removePlannedActivity", plannedId }, turnId),
    );
  }
  const latest = { ...turn, turnId: "remove-2", asOf: activity.date };
  await expect(
    alice.query(internal.coachTurns.week, { ...latest, week }),
  ).resolves.toMatchObject({ hasPlan: true, planned: [] });
  await expect(
    alice.query(internal.coachTurns.week, { ...latest, week: "2026-W52" }),
  ).resolves.toMatchObject({ hasPlan: false, planned: [] });
});

test("only the current turn can offer a change", async () => {
  const { advance, offer, respond, link } = await setup();
  const old = await offer(link);
  await advance("second");
  await expect(respond(old)).resolves.toMatchObject({ state: "retired" });
  const current = await offer(link, "second");
  await advance("second");
  await expect(advance("first")).rejects.toThrow("STALE_TURN");
  await expect(offer(link)).rejects.toThrow("STALE_TURN");
  await expect(offer(link, "second")).resolves.toEqual(current);
  await expect(respond(current, "decline")).resolves.toMatchObject({
    state: "declined",
  });
  await expect(respond(current)).resolves.toMatchObject({ state: "declined" });
});

test("a duplicate running send recovers without another grant", async () => {
  const { alice, advance, turn, offer, link } = await setup();
  const proposal = await offer(link);
  await alice.mutation(internal.coachTurns.finish, { ...turn, failed: false });
  await alice.mutation(internal.coachTurns.reserve, {
    ...turn,
    turnId: "second",
    sequence: 2,
    consentVersion: 1,
  });
  await expect(advance("second")).resolves.toEqual({
    state: "running",
    result: { receipts: [], preservesReview: true },
  });
  await expect(offer(link, "second")).rejects.toThrow("STALE_TURN");
  await expect(
    alice.query(api.coachTurns.receipt, turn),
  ).resolves.toMatchObject({ proposal });
});

test("a delayed message cannot displace a newer turn or retire its proposal", async () => {
  const { alice, turn, offer, link, respond } = await setup();
  const latest = { ...turn, turnId: "third" };
  const reservation = { ...latest, consentVersion: 1, sequence: 3 };
  await startFixtureWork(alice, reservation);
  const proposal = await offer(link, latest.turnId);
  await alice.mutation(internal.coachTurns.finish, {
    ...latest,
    failed: false,
  });
  for (const sequence of [2, 3]) {
    await expect(
      alice.mutation(internal.coachTurns.reserve, {
        ...reservation,
        turnId: "late",
        sequence,
      }),
    ).rejects.toThrow("STALE_TURN");
  }
  await alice.mutation(internal.coachTurns.reserve, {
    ...reservation,
    conversationId: "another",
    sequence: 1,
  });
  await expect(
    alice.mutation(internal.coachTurns.reserve, reservation),
  ).resolves.toEqual({ state: "complete", result: { receipts: [], proposal } });
  await expect(respond(proposal)).resolves.toMatchObject({ state: "applied" });
});

test.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
  "rejects invalid turn sequence %s",
  async (sequence) => {
    const { alice, turn } = await setup();
    await expect(
      alice.mutation(internal.coachTurns.reserve, {
        ...turn,
        turnId: "invalid",
        sequence,
        consentVersion: 1,
      }),
    ).rejects.toThrow("INVALID_TURN");
  },
);

test.each(["complete", "failed"] as const)(
  "a %s turn can recover its offer but cannot make another",
  async (state) => {
    const { alice, turn, recordId, advance, offer, respond, link } =
      await setup();
    const receipts: [] = [];
    const proposal = await offer(link);
    const observe = () => alice.query(api.coachTurns.receipt, turn);
    await expect(observe()).resolves.toEqual({ state: "running", receipts });
    await expect(advance(turn.turnId)).resolves.toEqual({
      state: "running",
      result: { receipts },
    });

    const result = { receipts, proposal };
    await expect(
      alice.mutation(internal.coachTurns.finish, {
        ...turn,
        failed: state === "failed",
      }),
    ).resolves.toEqual(result);
    const receipt = {
      state,
      receipts,
      ...(state === "failed" && { failureRecovery: "possibleWrites" }),
    };
    await expect(observe()).resolves.toEqual({ ...receipt, proposal });
    await expect(advance(turn.turnId)).resolves.toEqual({ state, result });
    await expect(
      offer({ kind: "skipActivity", plannedId: link.plannedId }),
    ).rejects.toThrow("TURN_CLOSED");
    const before = await alice.query(api.records.previewDeletion, { recordId });
    await expect(respond(proposal)).resolves.toMatchObject({
      state: "applied",
    });
    await expect(observe()).resolves.toEqual(receipt);
    await advance("second");
    await expect(respond(proposal)).resolves.toMatchObject({
      state: "applied",
    });
    await expect(
      alice.query(api.records.previewDeletion, { recordId }),
    ).resolves.toEqual({ ...before, revision: before.revision + 1 });
  },
);

test("a stored turn without a state cannot offer a change or restart inference", async () => {
  const { t, alice, turn, link } = await setup();
  // Simulate a turn saved by the former standalone advance operation.
  const legacy = { ...turn, conversationId: "legacy" };
  await t.run(({ db }) =>
    db.insert("coachTurns", { ...legacy, current: true, contextVersion: 0 }),
  );
  await expect(
    alice.mutation(internal.proposals.offer, {
      ...legacy,
      reason: "Review",
      change: link,
    }),
  ).rejects.toThrow("TURN_CLOSED");
  await expect(
    alice.mutation(internal.coachTurns.reserve, {
      ...legacy,
      consentVersion: 1,
      sequence: 1,
    }),
  ).rejects.toThrow("TURN_CLOSED");
  await expect(
    alice.mutation(internal.coachTurns.reserve, {
      ...legacy,
      turnId: "fresh",
      consentVersion: 1,
      sequence: 1,
    }),
  ).resolves.toHaveProperty("today");
});

test("a changed model stops offers and inference without losing the previous pending proposal", async () => {
  const { alice, turn, advance, offer, link, respond } = await setup();
  const proposal = await offer(link);
  vi.stubEnv("COACH_MODEL", "changed-model");
  try {
    await expect(
      alice.query(internal.coachTurns.checkAccess, turn),
    ).rejects.toThrow("CONSENT_REQUIRED");
    await expect(offer(link)).rejects.toThrow("CONSENT_REQUIRED");
    await expect(advance("second")).rejects.toThrow("CONSENT_REQUIRED");
    const result = { receipts: [], proposal };
    await expect(
      alice.mutation(internal.coachTurns.finish, { ...turn, failed: false }),
    ).resolves.toEqual({ ...result, interrupted: true });
    await expect(alice.query(api.coachTurns.receipt, turn)).resolves.toEqual({
      ...result,
      state: "failed",
    });
    await expect(advance(turn.turnId)).resolves.toEqual({
      result,
      state: "failed",
    });
    await expect(respond(proposal, "decline")).resolves.toMatchObject({
      state: "declined",
    });
  } finally {
    vi.unstubAllEnvs();
  }
});

test("renewal keeps an offer until the next authorized turn in its conversation", async () => {
  const { alice, turn, recordId, advance, offer, link, respond } =
    await setup();
  const proposal = await offer(link);
  await alice.mutation(internal.coachTurns.finish, { ...turn, failed: false });
  vi.stubEnv("COACH_MODEL", "changed-model");
  try {
    const { selection } = await alice.query(api.records.current, {});
    await alice.mutation(api.records.renewConsent, { recordId, selection });
    await expect(advance("second")).rejects.toThrow("CONSENT_REQUIRED");
    const fresh = { ...turn, turnId: "second", consentVersion: 2, sequence: 2 };
    await alice.mutation(internal.coachTurns.reserve, {
      ...fresh,
      conversationId: "other",
    });
    await alice.mutation(internal.coachTurns.grantWork, {
      ...turn,
      turnId: fresh.turnId,
      conversationId: "other",
    });
    await expect(
      alice.query(api.coachTurns.receipt, turn),
    ).resolves.toMatchObject({ proposal });
    const preview = () =>
      alice.query(api.records.previewDeletion, { recordId });
    const before = await preview();
    await alice.mutation(internal.coachTurns.reserve, fresh);
    await expect(
      alice.query(api.coachTurns.receipt, turn),
    ).resolves.toMatchObject({
      proposal,
    });
    await expect(preview()).resolves.toEqual(before);
    await expect(offer(link, fresh.turnId)).rejects.toThrow("STALE_TURN");
    const freshTurn = { ...turn, turnId: fresh.turnId };
    await expect(
      alice.mutation(internal.coachTurns.grantWork, freshTurn),
    ).resolves.toBeNull();
    const afterGrant = { ...before, revision: before.revision + 1 };
    await expect(preview()).resolves.toEqual(afterGrant);
    await expect(
      alice.mutation(internal.coachTurns.reserve, fresh),
    ).resolves.toEqual({
      state: "running",
      result: { receipts: [] },
    });
    await expect(respond(proposal)).resolves.toMatchObject({
      state: "retired",
    });
    await expect(
      alice.mutation(internal.coachTurns.grantWork, freshTurn),
    ).rejects.toThrow("TURN_CLOSED");
    await expect(preview()).resolves.toEqual(afterGrant);
  } finally {
    vi.unstubAllEnvs();
  }
});

test("superseding a turn retires a pending proposal and invalidates the deletion preview once", async () => {
  const { alice, recordId, turn, advance, offer, respond, link, summary } =
    await setup();
  const preview = () => alice.query(api.records.previewDeletion, { recordId });
  const proposal = await offer(link);
  const before = await preview();
  await alice.mutation(internal.coachTurns.finish, { ...turn, failed: false });
  await expect(preview()).resolves.toEqual(before);
  await advance("second");
  await expect(alice.query(api.coachTurns.receipt, turn)).resolves.toEqual({
    state: "complete",
    receipts: [],
  });
  await expect(respond(proposal)).resolves.toMatchObject({ state: "retired" });
  await expect(summary()).resolves.toMatchObject({
    counts: { fulfilled: 1 },
    totalActivities: 3,
  });
  await advance("second");
  await advance("third");
  await expect(preview()).resolves.toEqual({
    ...before,
    revision: before.revision + 1,
  });
  await expect(
    alice.mutation(api.records.confirmDeletion, {
      recordId,
      revision: before.revision,
    }),
  ).resolves.toBe("stale");
});

test("only a caller's current proposal can be accepted", async () => {
  const {
    alice,
    bob,
    recordId,
    advance,
    offer,
    respond,
    summary,
    link,
    danceId,
  } = await setup();
  const proposal = await offer(link);
  const bobsRecord = await startFixtureRecord(bob);
  const args = {
    recordId,
    proposalId: proposal.id,
    decision: "accept" as const,
  };
  await expect(bob.mutation(api.proposals.respond, args)).rejects.toThrow();
  await expect(
    bob.mutation(api.proposals.respond, { ...args, recordId: bobsRecord }),
  ).rejects.toThrow();
  await alice.mutation(api.activities.log, {
    recordId,
    submissionId: "next",
    activity: { ...activity, date: "2026-12-21" },
  });
  const receipt = await respond(proposal);
  expect(receipt).toEqual({ proposalId: proposal.id, state: "applied" });
  await advance("second");
  await expect(respond(proposal)).resolves.toEqual(receipt);
  await expect(summary()).resolves.toMatchObject({ counts: { fulfilled: 2 } });
  const pending = await offer(
    { kind: "skipActivity", plannedId: link.plannedId },
    "second",
  );
  await alice.mutation(api.activities.correct, {
    recordId,
    activityId: danceId,
    expectedVersion: 1,
    activity: { ...activity, date: "2026-12-22" },
  });
  await expect(respond(pending)).resolves.toMatchObject({ state: "stale" });
});

test("each explicitly matched attempt counts once", async () => {
  const { alice, recordId, fridayId, summary } = await setup();
  const input = { recordId, activity, submissionId: "independent" };
  await alice.mutation(api.activities.log, input);
  await expect(
    alice.mutation(api.activities.log, { ...input, plannedId: fridayId }),
  ).rejects.toThrow("SUBMISSION_MISMATCH");
  await alice.mutation(api.activities.log, {
    ...input,
    plannedId: fridayId,
    submissionId: "dance",
    activity: { ...activity, type: "Dance" },
  });
  await expect(summary()).resolves.toMatchObject({ counts: { unknown: 1 } });
  const attempt = { ...input, plannedId: fridayId, submissionId: "first" };
  const first = await alice.mutation(api.activities.log, attempt);
  const second = await alice.mutation(api.activities.log, {
    ...attempt,
    submissionId: "second",
  });
  const after = await summary();
  expect(after.totalActivities).toBe(7);
  expect(
    after.planned.find(({ id }) => id === fridayId)?.outcome.activityIds,
  ).toEqual([first.activityId, second.activityId]);
});

test("required plan matching retries an accepted entry without saving new unmatched attempts", async () => {
  const { alice, recordId, fridayId, summary } = await setup();
  const input = {
    recordId,
    activity,
    plannedId: fridayId,
    requirePlannedMatch: true,
    submissionId: "planned-form",
  };
  await expect(
    alice.mutation(api.activities.log, {
      ...input,
      activity: { ...activity, type: "Dance" },
    }),
  ).rejects.toThrow("PLAN_MATCH_UNAVAILABLE");
  expect((await summary()).totalActivities).toBe(3);

  const receipt = await alice.mutation(api.activities.log, input);
  await expect(alice.mutation(api.activities.log, input)).resolves.toEqual(
    receipt,
  );
  const after = await summary();
  expect(after.totalActivities).toBe(4);
  expect(
    after.planned.find(({ id }) => id === fridayId)?.outcome.activityId,
  ).toBe(receipt.activityId);
});

test("replacing or dropping a link preserves both outings and does not steal another plan's outing", async () => {
  const { offer, advance, respond, summary, link, mondayId, indoorId } =
    await setup();
  await expect(
    offer({ ...link, plannedId: mondayId, activityId: indoorId }),
  ).rejects.toThrow("ACTIVITY_ALREADY_LINKED");
  const replacement = await offer({
    ...link,
    plannedId: mondayId,
    replaceActivityId: indoorId,
  });
  expect(replacement.context?.join(" ")).toContain("Indoor walk");
  await respond(replacement);
  await advance("second");
  await expect(
    offer(
      { ...link, activityId: indoorId, basis: "fallback", condition: "heat" },
      "second",
    ),
  ).rejects.toThrow("INVALID_FALLBACK");
  const fallbackRequest = {
    ...link,
    activityId: indoorId,
    basis: "fallback",
  } as const;
  const fallback = await offer(fallbackRequest, "second");
  expect(fallback.change).toEqual({ ...fallbackRequest, condition: "rain" });
  await expect(offer(fallbackRequest, "second")).resolves.toEqual(fallback);
  await respond(fallback);
  await expect(summary()).resolves.toMatchObject({
    counts: { fulfilled: 2, partial: 1 },
  });
  await advance("third");
  await respond(
    await offer(
      { kind: "removePlannedActivity", plannedId: mondayId },
      "third",
    ),
  );
  await expect(summary()).resolves.toMatchObject({
    knownMinutes: 45,
    totalActivities: 3,
    counts: { fulfilled: 1 },
  });
});

test("creates a validated plan, adds an open day, and retains the original and every revision", async () => {
  const { t, alice, recordId, offer, advance, respond, summary } =
    await setup();
  const next = "2026-W52";
  const create = {
    kind: "createWeek",
    week: next,
    activities: [draft],
  } as const;
  await expect(offer({ ...create, activities: [draft] })).rejects.toThrow(
    "WRONG_WEEK",
  );
  const monday = { ...draft, date: "2026-12-21" };
  await expect(
    offer({ ...create, activities: [{ ...monday, localTime: "24:00" }] }),
  ).rejects.toThrow("INVALID_LOCAL_TIME");
  const proposal = await offer({ ...create, activities: [monday] });
  expect((await summary(next)).planned).toHaveLength(0);
  await respond(proposal);
  await respond(proposal);
  await advance("add");
  await expect(
    offer({ ...create, activities: [monday] }, "add"),
  ).rejects.toThrow("PLAN_EXISTS");
  await respond(
    await offer(
      { kind: "addActivity", week: next, activity: { ...draft, date: null } },
      "add",
    ),
  );
  const items = (await summary(next)).planned;
  expect(items).toHaveLength(2);
  expect(items[0]).toMatchObject({ date: null, localTime: "08:00" });
  const plannedId = items[1].id;
  await advance("skip");
  await respond(await offer({ kind: "skipActivity", plannedId }, "skip"));
  await advance("revise");
  await respond(
    await offer(
      { kind: "reviseActivity", plannedId, patch: { date: activity.date } },
      "revise",
    ),
  );
  expect((await summary(next)).rescheduled).toEqual([plannedId]);
  expect(
    (await summary()).planned.find((item) => item.id === plannedId),
  ).toMatchObject({
    date: activity.date,
    localTime: "08:00",
    outcome: { status: "skipped" },
  });
  await expect(
    t.run(({ db }) => db.get("plannedActivities", plannedId)),
  ).resolves.toMatchObject({
    original: {
      type: monday.type,
      date: monday.date,
      schedule: monday.schedule,
      localTime: monday.localTime,
      pillar: "movement",
      goalIds: [],
      times: 1,
      criteria: {
        kind: "minutes",
        minutes: monday.minutes,
        intensity: monday.intensity,
      },
    },
    version: 3,
  });
  expect(
    await t.run(({ db }) => db.query("planRevisions").collect()),
  ).toHaveLength(2);
  await expect(
    alice.query(api.records.previewDeletion, { recordId }),
  ).resolves.toMatchObject({
    counts: { weeklyPlans: 2, plannedActivities: 5, proposals: 4 },
  });
});

test.each(["2026-12-18", "2026-12-21", "2026-12-28", "2027-01-04"])(
  "a change on %s in the original, effective, destination or linked week invalidates a move",
  async (date) => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    vi.setSystemTime(new Date("2027-01-05T18:00:00Z"));
    const { offer, advance, respond, fridayId, alice, recordId, link } =
      await setup();
    const { activityId } = await alice.mutation(api.activities.log, {
      recordId,
      submissionId: "other",
      activity: { ...activity, date: "2027-01-04" },
    });
    await respond(await offer({ ...link, activityId, basis: "attempt" }));
    const move = {
      kind: "reviseActivity",
      plannedId: fridayId,
      patch: { date: "2026-12-21" },
    } as const;
    await advance("move");
    await respond(await offer(move, "move"));
    await advance("again");
    const pending = await offer(
      { ...move, patch: { date: "2026-12-28" } },
      "again",
    );
    await alice.mutation(api.activities.log, {
      recordId,
      submissionId: "changed",
      activity: { ...activity, date },
    });
    await expect(respond(pending)).resolves.toMatchObject({ state: "stale" });
  },
);

test("deletion previews track offers and purge turns and proposals", async () => {
  vi.useFakeTimers();
  try {
    const { t, alice, recordId, offer, respond, link } = await setup();
    const preview = () =>
      alice.query(api.records.previewDeletion, { recordId });
    const initial = await preview();
    const pending = await offer(link);
    await expect(
      alice.mutation(api.records.confirmDeletion, {
        recordId,
        revision: initial.revision,
      }),
    ).resolves.toBe("stale");
    await alice.mutation(api.records.confirmDeletion, {
      recordId,
      revision: (await preview()).revision,
    });
    await startFixtureRecord(alice);
    await expect(respond(pending)).rejects.toThrow("ACTIVE_RECORD_REQUIRED");
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    await t.run(async ({ db }) => {
      for (const table of ["proposals", "coachTurns"] as const)
        expect(await db.query(table).collect()).toEqual([]);
    });
  } finally {
    vi.useRealTimers();
  }
});

test("turns are scoped to each record and conversation, including retries", async () => {
  const { alice, bob, t, turn, link, offer, respond, recordId } = await setup();
  const other = { ...turn, conversationId: "other" };
  const bobsRecord = await startFixtureRecord(bob);
  const bobsTurn = { ...turn, recordId: bobsRecord };
  await startFixtureWork(bob, {
    ...bobsTurn,
    consentVersion: 1,
    sequence: 1,
  });
  await expect(
    bob.mutation(internal.proposals.offer, {
      ...bobsTurn,
      reason: "Walk",
      change: link,
    }),
  ).rejects.toThrow("INVALID_PLANNED_ACTIVITY");
  await expect(
    bob.mutation(api.activities.log, {
      recordId: bobsRecord,
      submissionId: "attempt",
      plannedId: link.plannedId,
      activity,
    }),
  ).rejects.toThrow("INVALID_PLANNED_ACTIVITY");
  await expect(offer(link)).resolves.toMatchObject({ state: "pending" });
  await expect(
    offer({ kind: "skipActivity", plannedId: link.plannedId }),
  ).rejects.toThrow("TURN_ALREADY_OFFERED");
  await startFixtureWork(alice, {
    ...other,
    consentVersion: 1,
    sequence: 1,
  });
  const different = await alice.mutation(internal.proposals.offer, {
    ...other,
    reason: "Walk",
    change: link,
  });
  await respond(await offer(link));
  await expect(respond(different)).resolves.toMatchObject({ state: "stale" });
  await t.mutation(internal.pilot.setInvite, {
    email: "alice@example.test",
    enabled: false,
  });
  await expect(
    alice.mutation(api.proposals.respond, {
      recordId,
      proposalId: different.id,
      decision: "accept",
    }),
  ).rejects.toThrow("INVITATION_REQUIRED");
});

test("identical outings have distinct stable entry numbers in the week and replacement review", async () => {
  const { alice, recordId, offer, respond, summary, link, advance } =
    await setup();
  await respond(await offer(link));
  await advance("replace");
  const { activityId } = await alice.mutation(api.activities.log, {
    recordId,
    submissionId: "another",
    activity: { type: "Dance", date: "2026-12-19", minutes: 25 },
  });
  const dances = (await summary()).activities.filter(
    (row) => row.type === "Dance",
  );
  expect(dances).toHaveLength(2);
  const original = dances.find((row) => row.id === link.activityId)!;
  const next = dances.find((row) => row.id === activityId)!;
  expect(original.entryLabel).toMatch(/^Entry #\d+$/);
  expect(next.entryLabel).toMatch(/^Entry #\d+$/);
  expect(next.entryLabel).not.toBe(original.entryLabel);
  const replacement = await offer(
    { ...link, activityId, replaceActivityId: link.activityId },
    "replace",
  );
  expect(replacement.context?.[1]).toContain(
    "Currently linked to " + original.entryLabel,
  );
  expect(replacement.context?.[2]).toContain("Completed · " + next.entryLabel);
  await respond(replacement);
  const after = await summary();
  expect(
    after.planned.find((row) => row.id === link.plannedId)?.outcome.activityId,
  ).toBe(activityId);
  expect(after.activities.filter((row) => row.type === "Dance")).toEqual(
    dances,
  );
});

test("earlier logs without a number use the same permanent reference in both views", async () => {
  const { t, danceId, summary, offer, link } = await setup();
  await t.run(({ db }) =>
    db.patch("activities", danceId, { entryNumber: undefined }),
  );
  const row = (await summary()).activities.find(
    (entry) => entry.id === danceId,
  )!;
  expect(row.entryLabel).toBe("Entry #" + danceId);
  expect((await offer(link)).context?.at(-1)).toContain(row.entryLabel);
});

test("undo skip restores the same planned activity", async () => {
  const { t, fridayId, offer, advance, respond, summary } = await setup();
  const planned = () =>
    t.run(({ db }) => db.get("plannedActivities", fridayId));
  const unskip = { kind: "unskipActivity", plannedId: fridayId } as const;
  await expect(offer(unskip)).rejects.toThrow("INVALID_UNSKIP");
  await respond(await offer({ kind: "skipActivity", plannedId: fridayId }));
  const afterSkipRevision = (await planned())!;
  expect(afterSkipRevision.state).toBe("skipped");

  await advance("restore");
  await expect(
    respond(await offer(unskip, "restore"), "accept", unskip.kind),
  ).resolves.toMatchObject({ state: "applied" });
  const restored = (await summary()).planned.find(({ id }) => id === fridayId);
  expect(restored).toMatchObject({
    id: fridayId,
    date: "2026-12-18",
    outcome: { status: "unknown", reason: "no_link" },
  });
  const restoredRevision = {
    state: "active",
    version: afterSkipRevision.version + 1,
    effective: afterSkipRevision.effective,
    effectiveWeek: afterSkipRevision.effectiveWeek,
  };
  await expect(planned()).resolves.toMatchObject(restoredRevision);
  const revisions = await t.run(({ db }) =>
    db.query("planRevisions").collect(),
  );
  expect(revisions).toHaveLength(2);
  expect(revisions.at(-1)).toMatchObject({
    plannedId: fridayId,
    ...restoredRevision,
  });
});

test("unlink preserves the completed entry and weekly total", async () => {
  const {
    alice,
    turn,
    offer,
    advance,
    respond,
    summary,
    link,
    danceId,
    fridayId,
    walkId,
  } = await setup();
  await respond(await offer(link));
  const danceBefore = (await summary()).activities.find(
    ({ id }) => id === danceId,
  );
  await advance("unlink");
  await expect(
    offer(
      { kind: "unlinkActivity", plannedId: fridayId, activityId: walkId },
      "unlink",
    ),
  ).rejects.toThrow("STALE_ACTIVITY_LINK");
  const proposal = await offer(
    { kind: "unlinkActivity", plannedId: fridayId, activityId: danceId },
    "unlink",
  );
  await alice.mutation(internal.coachTurns.finish, {
    ...turn,
    turnId: "unlink",
    failed: false,
  });
  const receipt = await alice.query(api.coachTurns.receipt, {
    ...turn,
    turnId: "unlink",
  });
  expect(receipt?.proposal?.review).toEqual([
    expect.objectContaining({ label: "Planned" }),
    expect.objectContaining({
      label: expect.stringMatching(/^Currently linked to Entry #/),
    }),
  ]);
  await expect(
    respond(proposal, "accept", "unlinkActivity"),
  ).resolves.toMatchObject({ state: "applied" });
  const weekAfter = await summary();
  expect(weekAfter).toMatchObject({
    totalActivities: 3,
    knownMinutes: 45,
    counts: { fulfilled: 1, partial: 1, unknown: 1 },
  });
  expect(weekAfter.activities.find(({ id }) => id === danceId)).toEqual(
    danceBefore,
  );
});

test("an old unlink review preserves a replacement link", async () => {
  const {
    alice,
    recordId,
    turn,
    offer,
    advance,
    respond,
    summary,
    link,
    danceId,
    fridayId,
  } = await setup();
  const { activityId: replacementId } = await alice.mutation(
    api.activities.log,
    {
      recordId,
      submissionId: "replacement",
      activity,
    },
  );
  await respond(await offer(link));
  await advance("unlink");
  const proposal = await offer(
    { kind: "unlinkActivity", plannedId: fridayId, activityId: danceId },
    "unlink",
  );
  const otherTurn = { ...turn, conversationId: "other-tab" };
  await startFixtureWork(alice, {
    ...otherTurn,
    consentVersion: 1,
    sequence: 1,
  });
  const replacement = await alice.mutation(internal.proposals.offer, {
    ...otherTurn,
    reason: "Correct the link",
    change: {
      ...link,
      activityId: replacementId,
      replaceActivityId: danceId,
      basis: "attempt",
    },
  });
  await expect(respond(replacement)).resolves.toMatchObject({
    state: "applied",
  });

  const oldUnlinkReceipt = await respond(proposal, "accept", "unlinkActivity");
  expect(oldUnlinkReceipt.state).toBe("stale");
  const currentFriday = (await summary()).planned.find(
    ({ id }) => id === fridayId,
  )!;
  expect(currentFriday.outcome.activityId).toBe(replacementId);
});

test("a client must review the new kind before accepting", async () => {
  const { fridayId, offer, advance, respond, summary } = await setup();
  await respond(await offer({ kind: "skipActivity", plannedId: fridayId }));
  await advance("restore");
  const unskip = await offer(
    { kind: "unskipActivity", plannedId: fridayId },
    "restore",
  );

  await expect(respond(unskip)).rejects.toThrow("PROPOSAL_REVIEW_REQUIRED");
  await expect(respond(unskip, "accept", "unlinkActivity")).rejects.toThrow(
    "PROPOSAL_REVIEW_REQUIRED",
  );
  expect((await summary()).counts.skipped).toBe(1);
});

test("unlink advances the original, effective and completed weeks", async () => {
  const {
    t,
    alice,
    recordId,
    offer,
    advance,
    respond,
    summary,
    link,
    fridayId,
  } = await setup();
  const completedWeek = "2026-W52";
  const effectiveWeek = "2026-W53";
  const { activityId } = await alice.mutation(api.activities.log, {
    recordId,
    submissionId: "previous-week-dance",
    activity: { type: "Dance", date: "2026-12-26", minutes: 25 },
  });
  await respond(
    await offer({
      kind: "reviseActivity",
      plannedId: fridayId,
      patch: { date: "2026-12-28" },
    }),
  );
  await advance("link");
  await respond(await offer({ ...link, activityId }, "link"));
  const versions = () =>
    t.run((ctx) =>
      Promise.all(
        [week, completedWeek, effectiveWeek].map(
          async (key) => (await weekVersion(ctx, recordId, key))!.version,
        ),
      ),
    );
  const before = await versions();

  await advance("unlink");
  const proposal = await offer(
    { kind: "unlinkActivity", plannedId: fridayId, activityId },
    "unlink",
  );
  await expect(
    respond(proposal, "accept", "unlinkActivity"),
  ).resolves.toMatchObject({ state: "applied" });
  expect(await versions()).toEqual(before.map((version) => version + 1));
  expect((await summary(completedWeek)).knownMinutes).toBe(25);
  const moved = (await summary(effectiveWeek)).planned.find(
    ({ id }) => id === fridayId,
  );
  expect(moved?.outcome).toEqual({ status: "unknown", reason: "no_link" });
});

test("a declined substitution persists across tabs and follows a moved plan", async () => {
  const { alice, recordId, turn, advance, offer, respond, link, summary } =
    await setup();
  const other = { ...turn, conversationId: "other" };
  await startFixtureWork(alice, {
    ...other,
    sequence: 1,
    consentVersion: 1,
  });
  const first = await offer(link);
  const competing = await alice.mutation(internal.proposals.offer, {
    ...other,
    reason: "Count the dance",
    change: link,
  });

  const preview = () => alice.query(api.records.previewDeletion, { recordId });
  const before = await preview();
  expect((await respond(first, "decline")).state).toBe("declined");
  const after = await preview();
  expect(after.revision).toBe(before.revision + 1);
  expect((await respond(first, "decline")).state).toBe("declined");
  expect(await preview()).toEqual(after);
  expect((await respond(competing)).state).toBe("stale");

  await advance("fresh");
  const coachWeek = (which = week) =>
    alice.query(internal.coachTurns.week, {
      ...turn,
      turnId: "fresh",
      week: which,
      asOf: activity.date,
    });
  const { plannedId, activityId } = link;
  const { declinedSubstitutions } = await coachWeek();
  expect(declinedSubstitutions).toEqual([
    {
      plannedId,
      activityId,
      declineId: expect.any(String),
      sourceTurnId: expect.any(String),
    },
  ]);
  await expect(offer(link, "fresh")).rejects.toThrow("SUBSTITUTION_DECLINED");
  expect((await summary()).knownMinutes).toBe(45);
  const destination = "2026-W52";
  expect((await summary(destination)).knownMinutes).toBe(0);

  const move = await offer(
    {
      kind: "reviseActivity",
      plannedId,
      patch: { date: "2026-12-25" },
    },
    "fresh",
  );
  expect((await respond(move)).state).toBe("applied");
  expect((await coachWeek()).declinedSubstitutions).toEqual([]);
  expect((await coachWeek(destination)).declinedSubstitutions).toEqual(
    declinedSubstitutions,
  );
  expect((await summary()).knownMinutes).toBe(45);
  expect((await summary(destination)).knownMinutes).toBe(0);
});

async function setupReconsideration(olderFirst = false) {
  const fixture = await setup();
  const { alice, t, turn, link, offer, respond } = fixture;
  const fresh = { ...turn, conversationId: "fresh" };
  const other = { ...turn, conversationId: "other" };
  const reserve = (tab: typeof turn) =>
    startFixtureWork(alice, {
      ...tab,
      sequence: 1,
      consentVersion: 1,
    });
  if (olderFirst) {
    await reserve(fresh);
    vi.setSystemTime(new Date("2026-12-20T12:00:01Z"));
    await fixture.advance("refusal");
  }
  await respond(
    await offer(link, olderFirst ? "refusal" : turn.turnId),
    "decline",
  );
  if (!olderFirst) await reserve(fresh);
  await reserve(other);
  const {
    declinedSubstitutions: [pair],
  } = await alice.query(internal.coachTurns.week, {
    ...fresh,
    week,
    asOf: activity.date,
  });
  const change = { kind: "reconsiderSubstitution", ...pair } as const;
  const reconsider = (tab = fresh, declineId = pair.declineId) =>
    alice.mutation(internal.proposals.offer, {
      ...tab,
      reason: "Count the dance toward Friday's walk",
      change: { ...change, declineId },
    });
  const refusals = () =>
    t.run(({ db }) => db.query("declinedSubstitutions").collect());
  return { ...fixture, fresh, other, pair, reconsider, refusals };
}

test.each([
  ["attempt", "Walk"],
  ["fallback", "Indoor walk"],
] as const)(
  "correcting a refused entry to a matching %s still requires reconsideration",
  async (basis, type) => {
    const {
      alice,
      recordId,
      link,
      advance,
      offer,
      reconsider,
      respond,
      refusals,
    } = await setupReconsideration();
    await alice.mutation(api.activities.correct, {
      recordId,
      activityId: link.activityId,
      expectedVersion: 1,
      activity: { ...activity, type },
    });
    await advance("retry");
    await expect(offer({ ...link, basis }, "retry")).rejects.toThrow(
      "SUBSTITUTION_DECLINED",
    );
    expect(await refusals()).toHaveLength(1);
    const card = await reconsider();
    await expect(
      respond(card, "accept", "reconsiderSubstitution"),
    ).resolves.toMatchObject({ state: "applied" });
    expect(await refusals()).toHaveLength(0);
  },
);

test("reconsideration applies only the exact current refusal on approval", async () => {
  const {
    alice,
    t,
    recordId,
    mondayId,
    danceId,
    fridayId,
    fresh,
    other,
    pair,
    reconsider,
    refusals,
    respond,
    summary,
  } = await setupReconsideration();
  const [refusal] = await refusals();
  const wrongId = await t.run(({ db }) =>
    db.insert("declinedSubstitutions", {
      recordId,
      plannedId: mondayId,
      activityId: danceId,
      sourceTurnId: refusal.sourceTurnId,
    }),
  );
  await expect(reconsider(fresh, wrongId)).rejects.toThrow(
    "STALE_SUBSTITUTION_DECLINE",
  );
  await t.run(({ db }) => db.delete("declinedSubstitutions", wrongId));

  const card = await reconsider();
  expect(card.review).toMatchObject([
    { label: "Planned", day: { date: "2026-12-18" } },
    {
      label: expect.stringMatching(/^Completed ·/),
      day: { date: "2026-12-19" },
    },
  ]);
  const competing = await reconsider(other);
  expect(await refusals()).toMatchObject([{ _id: pair.declineId }]);
  const friday = async () =>
    (await summary()).planned.find(({ id }) => id === fridayId);
  expect((await friday())?.outcome).toMatchObject({ status: "unknown" });
  await expect(respond(card)).rejects.toThrow("PROPOSAL_REVIEW_REQUIRED");
  const preview = () => alice.query(api.records.previewDeletion, { recordId });
  const before = await preview();
  expect((await respond(card, "accept", "reconsiderSubstitution")).state).toBe(
    "applied",
  );
  expect((await preview()).revision).toBe(before.revision + 1);
  expect((await friday())?.outcome).toEqual({
    status: "fulfilled",
    activityId: danceId,
  });
  expect(await refusals()).toHaveLength(0);
  expect(await summary()).toMatchObject({
    knownMinutes: 45,
    activities: expect.arrayContaining([
      expect.objectContaining({ id: danceId }),
    ]),
  });
  expect(
    (await respond(competing, "accept", "reconsiderSubstitution")).state,
  ).toBe("stale");
});

test("reconsideration checks the refusal again when review versions still match", async () => {
  const { alice, t, fresh, reconsider, refusals, respond, summary } =
    await setupReconsideration();
  const card = await reconsider();
  const [{ _id, _creationTime, ...refusal }] = await refusals();
  const replacement = await t.run(async ({ db }) => {
    await db.delete("declinedSubstitutions", _id);
    return db.insert("declinedSubstitutions", refusal);
  });

  await alice.mutation(internal.coachTurns.finish, { ...fresh, failed: true });
  expect(
    (await alice.query(api.coachTurns.receipt, fresh))?.proposal,
  ).toMatchObject({ id: card.id, state: "stale", context: [] });

  expect((await respond(card, "accept", "reconsiderSubstitution")).state).toBe(
    "stale",
  );
  expect(await refusals()).toMatchObject([{ _id: replacement }]);
  expect(await summary()).toMatchObject({
    knownMinutes: 45,
    counts: { unknown: 1 },
  });
});

test.each([false, true])(
  "declining reconsideration preserves the refusal and stales competing cards (older turn: %s)",
  async (olderFirst) => {
    if (olderFirst) {
      vi.useFakeTimers({ toFake: ["Date"] });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      vi.setSystemTime(new Date("2026-12-20T12:00:00Z"));
    }
    const { other, pair, reconsider, refusals, respond, summary } =
      await setupReconsideration(olderFirst);
    const card = await reconsider();
    const competing = await reconsider(other);
    const [before] = await refusals();

    expect((await respond(card, "decline")).state).toBe("declined");
    const after = await refusals();
    expect(after.map(({ _id }) => _id)).toEqual([pair.declineId]);
    if (olderFirst) expect(after).toEqual([before]);
    else expect(after[0].sourceTurnId).not.toBe(before.sourceTurnId);
    expect(
      (await respond(competing, "accept", "reconsiderSubstitution")).state,
    ).toBe("stale");
    expect(await summary()).toMatchObject({
      knownMinutes: 45,
      counts: { unknown: 1 },
    });
  },
);

test("retired and stale declines leave no refusal", async () => {
  const { alice, t, recordId, advance, offer, respond, link } = await setup();
  const retired = await offer(link);
  await advance("current");
  expect((await respond(retired, "decline")).state).toBe("retired");
  const stale = await offer(link, "current");
  await alice.mutation(
    api.activities.remove,
    await reviewRemoval(alice, {
      recordId,
      activityId: link.activityId,
    }),
  );
  expect((await respond(stale, "decline")).state).toBe("declined");
  expect(
    await t.run(({ db }) => db.query("declinedSubstitutions").collect()),
  ).toHaveLength(0);
});

test.each(["completed", "planned", "record"] as const)(
  "removing the %s clears its refusals",
  async (removed) => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const {
      alice,
      t,
      recordId,
      advance,
      offer,
      respond,
      link,
      mondayId,
      walkId,
      turn,
    } = await setup();
    await respond(await offer(link), "decline");
    const pairs = () =>
      t.run(({ db }) => db.query("declinedSubstitutions").collect());
    await alice.mutation(internal.planDeclines.decline, {
      ...turn,
      plannedId: mondayId,
      activityId: walkId,
    });
    const unrelated = (await pairs()).filter(
      (row) => row.plannedId === mondayId,
    );
    expect(unrelated).toHaveLength(1);
    expect(await pairs()).toHaveLength(2);
    if (removed === "completed") {
      await alice.mutation(
        api.activities.remove,
        await reviewRemoval(alice, {
          recordId,
          activityId: link.activityId,
        }),
      );
    } else if (removed === "planned") {
      await advance("remove");
      expect(
        (
          await respond(
            await offer(
              {
                kind: "removePlannedActivity",
                plannedId: link.plannedId,
              },
              "remove",
            ),
          )
        ).state,
      ).toBe("applied");
    } else {
      const { revision } = await alice.query(api.records.previewDeletion, {
        recordId,
      });
      expect(
        await alice.mutation(api.records.confirmDeletion, {
          recordId,
          revision,
        }),
      ).toBe("deleting");
      await t.finishAllScheduledFunctions(vi.runAllTimers);
    }
    expect(await pairs()).toEqual(removed === "record" ? [] : unrelated);
  },
);

test("a typed refusal retry after reconsideration and unlink preserves the open decision", async () => {
  const { alice, t, turn, advance, recordId, link, respond, offer } =
    await setup();
  const { plannedId, activityId } = link;
  const decline = (turnId: string) =>
    alice.mutation(internal.planDeclines.decline, {
      ...turn,
      turnId,
      plannedId,
      activityId,
    });
  expect(await decline(turn.turnId)).toBe("declined");
  const other = { ...turn, conversationId: "other" };
  const review = async (
    turnId: string,
    sequence: number,
    change: PlanChange,
  ) => {
    await startFixtureWork(alice, {
      ...other,
      turnId,
      sequence,
      consentVersion: 1,
    });
    return alice.mutation(internal.proposals.offer, {
      ...other,
      turnId,
      reason: "Review this pair",
      change,
    });
  };
  const [refusal] = await t.run(({ db }) =>
    db.query("declinedSubstitutions").collect(),
  );
  const reconsider = await review("reconsider", 1, {
    kind: "reconsiderSubstitution",
    plannedId,
    activityId,
    declineId: refusal._id,
    sourceTurnId: refusal.sourceTurnId,
  });
  expect(
    (await respond(reconsider, "accept", "reconsiderSubstitution")).state,
  ).toBe("applied");
  const unlink = await review("unlink", 2, {
    kind: "unlinkActivity",
    plannedId,
    activityId,
  });
  expect((await respond(unlink, "accept", "unlinkActivity")).state).toBe(
    "applied",
  );
  const revisions = () =>
    Promise.all([
      alice.query(api.records.previewDeletion, { recordId }),
      t.run((ctx) => weekVersion(ctx, recordId, week)),
    ]);
  const before = await revisions();
  expect(await decline(turn.turnId)).toBe("unchanged");
  expect(await revisions()).toEqual(before);
  expect((await offer(link)).state).toBe("pending");
  await advance("new-refusal");
  expect(await decline("new-refusal")).toBe("declined");
});

test("a late tool retry leaves the newer refusal and revision in place", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime(new Date("2026-12-20T12:00:00Z"));
  const { alice, t, turn, recordId, link } = await setup();
  const { plannedId, activityId } = link;
  const older = { ...turn, plannedId, activityId };
  const newer = { ...older, conversationId: "newer" };
  const preview = () => alice.query(api.records.previewDeletion, { recordId });
  const rows = () =>
    t.run(({ db }) => db.query("declinedSubstitutions").collect());

  expect(await alice.mutation(internal.planDeclines.decline, older)).toBe(
    "declined",
  );
  const [original] = await rows();
  vi.setSystemTime(new Date("2026-12-20T12:00:01Z"));
  await startFixtureWork(alice, {
    ...turn,
    conversationId: newer.conversationId,
    sequence: 1,
    consentVersion: 1,
  });
  expect(await alice.mutation(internal.planDeclines.decline, newer)).toBe(
    "declined",
  );
  const [refreshed] = await rows();
  expect(refreshed._id).toBe(original._id);
  expect(refreshed.sourceTurnId).not.toBe(original.sourceTurnId);
  const saved = await preview();

  expect(await alice.mutation(internal.planDeclines.decline, older)).toBe(
    "unchanged",
  );
  expect(await rows()).toEqual([refreshed]);
  expect(await preview()).toEqual(saved);
});

test("backfill preserves the first intact decline and stales ordinary cards", async () => {
  const {
    alice,
    t,
    recordId,
    turn,
    advance,
    offer,
    respond,
    link,
    mondayId,
    wednesdayId,
    walkId,
  } = await setup();
  const source = (turnId: string) =>
    t.run(({ db }) =>
      db
        .query("coachTurns")
        .withIndex("by_turn", (q) =>
          q
            .eq("recordId", recordId)
            .eq("conversationId", turn.conversationId)
            .eq("turnId", turnId),
        )
        .unique(),
    );
  const pending = await offer(link);
  const saved = (await t.run(({ db }) => db.get("proposals", pending.id)))!;
  const { _id, _creationTime, ...legacy } = saved;
  const { activityId: removedId } = await alice.mutation(api.activities.log, {
    recordId,
    activity,
    submissionId: "historical-removed",
  });
  await alice.mutation(
    api.activities.remove,
    await reviewRemoval(alice, {
      recordId,
      activityId: removedId,
    }),
  );
  const version = () =>
    t.run(async (ctx) => (await weekVersion(ctx, recordId, week))!.version);
  const beforeVersion = await version();
  for (const turnId of [
    "first-intact",
    "duplicate",
    "stale",
    "removed",
    "linked",
    "ordinary",
  ]) {
    await advance(turnId);
  }
  const ordinary = await offer(link, "ordinary");
  const versions = [{ week, version: beforeVersion }];
  const history = await t.run(async ({ db }) => {
    const seed = (turnId: string, change: PlanChange, snapshot = versions) =>
      db.insert("proposals", {
        ...legacy,
        turnId,
        change,
        versions: snapshot,
        state: "declined",
      });
    return [
      await seed("first-intact", link),
      await seed("duplicate", link),
      await seed("duplicate", { ...link, activityId: walkId }),
      await seed("stale", { ...link, plannedId: mondayId }, [
        { week, version: beforeVersion - 1 },
      ]),
      await seed("removed", { ...link, activityId: removedId }),
      await seed("linked", {
        ...link,
        plannedId: wednesdayId,
        activityId: walkId,
      }),
      await seed("missing-turn", { ...link, plannedId: mondayId }),
    ];
  });
  const historicalRows = () =>
    t.run(({ db }) =>
      Promise.all(history.map((id) => db.get("proposals", id))),
    );
  const beforeHistory = await historicalRows();
  const preview = () => alice.query(api.records.previewDeletion, { recordId });
  const before = await preview();
  const refusals = () =>
    t.run(({ db }) => db.query("declinedSubstitutions").collect());
  const backfill = (
    dryRun: boolean,
    cursor: string | null = null,
    numItems = 25,
  ) =>
    t.mutation(internal.planDeclines.backfill, {
      paginationOpts: { numItems, cursor },
      dryRun,
    });

  expect(await backfill(true)).toMatchObject({
    isDone: true,
    eligible: 2,
    inserted: 0,
  });
  expect(await refusals()).toEqual([]);
  expect(await preview()).toEqual(before);

  const current = { ...turn, turnId: "ordinary" };
  await alice.mutation(internal.coachTurns.finish, {
    ...current,
    failed: false,
  });
  const read = async () =>
    (await alice.query(api.coachTurns.receipt, current))?.proposal;
  expect((await read())?.state).toBe("pending");

  const page = await backfill(false, null, 5);
  expect(page).toMatchObject({ isDone: false, eligible: 2, inserted: 2 });
  expect(await backfill(false, page.continueCursor)).toMatchObject({
    isDone: true,
    eligible: 0,
    inserted: 0,
  });
  expect(await backfill(false)).toMatchObject({
    isDone: true,
    eligible: 0,
    inserted: 0,
  });
  expect(await refusals()).toMatchObject([
    {
      recordId,
      plannedId: link.plannedId,
      activityId: link.activityId,
      sourceTurnId: (await source("first-intact"))?._id,
    },
    {
      plannedId: link.plannedId,
      activityId: walkId,
      sourceTurnId: (await source("duplicate"))?._id,
    },
  ]);
  expect(await historicalRows()).toEqual(beforeHistory);
  expect(await version()).toBe(beforeVersion);
  expect(await preview()).toMatchObject({ revision: before.revision + 2 });
  const restored = await refusals();
  const snapshot = await preview();
  const stale = { id: ordinary.id, state: "stale", context: [] };
  expect(await read()).toMatchObject(stale);
  expect((await read())?.review).toBeUndefined();
  expect(await advance("ordinary")).toMatchObject({
    result: { proposal: stale },
  });
  expect(await preview()).toEqual(snapshot);
  const decision = await respond(ordinary);
  expect(decision).toEqual({ proposalId: ordinary.id, state: "stale" });
  expect(await respond(ordinary)).toEqual(decision);
  expect(await refusals()).toEqual(restored);
  expect(await version()).toBe(beforeVersion);
  expect(await preview()).toEqual({
    ...snapshot,
    revision: snapshot.revision + 1,
  });
});

test("saving in Week stales Coach and preserves the original timed plan", async () => {
  const { alice, recordId, offer, respond, fridayId, summary, t } =
    await setup();
  const proposal = await offer({ kind: "skipActivity", plannedId: fridayId });
  const revision = (await summary()).revision;
  const save = () =>
    alice.mutation(api.planChanges.apply, {
      recordId,
      revision,
      change: {
        kind: "reviseActivity",
        plannedId: fridayId,
        patch: { minutes: 15 },
      },
    });
  await save();
  await expect(save()).rejects.toThrow("STALE_PLAN");
  await expect(respond(proposal)).resolves.toMatchObject({ state: "stale" });
  const row = await t.run(({ db }) => db.get("plannedActivities", fridayId));
  expect(row?.original.criteria).toEqual({
    kind: "minutes",
    minutes: 30,
    intensity: "moderate",
  });
  expect(row?.effective.criteria).toEqual({
    kind: "minutes",
    minutes: 15,
    intensity: "moderate",
  });
  expect(row?.effective).not.toHaveProperty("minutes");
});

test("a cross-week move cannot reuse the previous source revision", async () => {
  const { alice, recordId, summary } = await setup();
  const next = "2026-W52";
  const revision = (await summary(next)).revision;
  await alice.mutation(api.planChanges.apply, {
    recordId,
    revision,
    change: {
      kind: "createWeek",
      week: next,
      activities: [{ ...draft, date: "2026-12-21" }],
    },
  });
  const created = await summary(next);
  const plannedId = created.planned[0].id;
  const move = (date: string) =>
    alice.mutation(api.planChanges.apply, {
      recordId,
      revision: created.revision,
      change: { kind: "reviseActivity", plannedId, patch: { date } },
    });
  await move("2026-12-28");
  await expect(move("2026-12-30")).rejects.toThrow("STALE_PLAN");
});

test("Week rejects conflicting measures and invalid targets atomically", async () => {
  const { alice, recordId, summary } = await setup();
  const existing = await summary();
  const save = (
    activity: Extract<PlanChange, { kind: "addActivity" }>["activity"],
  ) =>
    alice.mutation(api.planChanges.apply, {
      recordId,
      revision: existing.revision,
      change: { kind: "addActivity", week, activity },
    });
  await expect(save({ ...draft, criteria: { kind: "done" } })).rejects.toThrow(
    "CONFLICTING_MEASURES",
  );
  await expect(save({ ...draft, times: 0 })).rejects.toThrow(
    "INVALID_PLANNED_ACTIVITY",
  );
  await expect(save({ ...draft, times: 2 })).rejects.toThrow(
    "INVALID_PLANNED_ACTIVITY",
  );
  await expect(save({ ...draft, pillar: "sleep" })).rejects.toThrow(
    "INVALID_PLANNED_ACTIVITY",
  );
  await expect(
    save({
      ...draft,
      fallback: {
        condition: "rain",
        type: "Dance",
        minutes: 1,
        criteria: { kind: "done" },
      },
    }),
  ).rejects.toThrow("CONFLICTING_MEASURES");
  expect(await summary()).toEqual(existing);
  await save({
    ...draft,
    date: null,
    times: 2,
    fallback: { condition: "rain", type: "Dance", minutes: 10 },
  });
  expect((await summary()).planned[0]).toMatchObject({
    fulfilledCount: 0,
    times: 2,
    fallback: {
      condition: "rain",
      type: "Dance",
      criteria: { kind: "minutes", minutes: 10 },
    },
  });
});

test("both writers check every goal and approval rechecks its availability", async () => {
  const { alice, bob, recordId, offer, respond, summary, t } = await setup();
  const other = await startFixtureRecord(bob);
  const goal = async (actor: typeof alice, id: typeof recordId) =>
    actor.mutation(api.goals.create, {
      recordId: id,
      revision: (await actor.query(api.goals.list, { recordId: id })).revision,
      words: "Walk with friends",
      pillar: "connection",
    });
  const own = await goal(alice, recordId);
  const foreign = await goal(bob, other);
  const change: PlanChange = {
    kind: "addActivity",
    week,
    activity: { ...draft, goalIds: [own, foreign] },
  };
  const revision = (await summary()).revision;
  await expect(
    alice.mutation(api.planChanges.apply, { recordId, revision, change }),
  ).rejects.toThrow("GOAL_UNAVAILABLE");
  await expect(offer(change)).rejects.toThrow("GOAL_UNAVAILABLE");
  const request = { ...change, activity: { ...draft, goalIds: [own] } };
  const proposal = await offer(request);
  await expect(offer(request)).resolves.toEqual(proposal);
  await t.run(({ db }) => db.patch("goals", own, { status: "paused" }));
  await expect(respond(proposal)).resolves.toMatchObject({ state: "stale" });
  expect((await summary()).revision).toBe(revision);
});

test("replacing one pair preserves sibling matches in both directions", async () => {
  const {
    t,
    alice,
    recordId,
    offer,
    advance,
    respond,
    summary,
    link,
    walkId,
    indoorId,
  } = await setup();
  const plan = () =>
    t.run(({ db }) => db.get("plannedActivities", link.plannedId));
  await respond(await offer(link));
  expect((await plan())?.version).toBe(2);
  await advance("append");
  await respond(await offer({ ...link, activityId: walkId }, "append"));
  const matched = async (activityId: typeof walkId) =>
    (await alice.query(api.activities.matches, { recordId, activityId })).map(
      (plan) => plan.id,
    );
  expect(await matched(walkId)).toHaveLength(2);
  await advance("replace");
  await expect(
    offer(
      { ...link, activityId: indoorId, replaceActivityId: indoorId },
      "replace",
    ),
  ).rejects.toThrow("STALE_ACTIVITY_LINK");
  await respond(
    await offer(
      { ...link, activityId: indoorId, replaceActivityId: link.activityId },
      "replace",
    ),
  );
  expect((await plan())?.version).toBe(4);
  expect(await matched(link.activityId)).toEqual([]);
  expect(await matched(walkId)).toHaveLength(2);
  expect(await matched(indoorId)).toHaveLength(2);
  expect(
    (await summary()).planned.find((row) => row.id === link.plannedId),
  ).toMatchObject({ fulfilledCount: 2, outcome: { status: "fulfilled" } });
  await advance("unlink");
  const unlink = await offer(
    { kind: "unlinkActivity", plannedId: link.plannedId, activityId: walkId },
    "unlink",
  );
  await respond(unlink, "accept", "unlinkActivity");
  expect((await plan())?.version).toBe(5);
  expect(await matched(walkId)).toHaveLength(1);
  expect(await matched(indoorId)).toHaveLength(2);
});
