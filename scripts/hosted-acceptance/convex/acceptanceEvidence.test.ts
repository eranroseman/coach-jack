import { test, vi, expect } from "vitest";
import { api, internal } from "./_generated/api";
import { newPilot, startFixtureRecord } from "./test.setup";

function completion(step: number, tool?: { name: string; input: object }) {
  return Response.json({
    id: `upstream-${step}`,
    model: "fake",
    created: 0,
    object: "chat.completion",
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          ...(tool
            ? {
                content: null,
                tool_calls: [
                  {
                    type: "function",
                    id: `call-${step}`,
                    function: {
                      name: tool.name,
                      arguments: JSON.stringify(tool.input),
                    },
                  },
                ],
              }
            : { content: "private-fixture-sentinel" }),
        },
        finish_reason: tool ? "tool_calls" : "stop",
      },
    ],
  });
}

async function fixture(interrupt = false) {
  const { t, alice, bob, aliceId, initialRevision } = await newPilot();
  const aliceRecord = await startFixtureRecord(alice);
  const bobRecord = await startFixtureRecord(bob);
  const evidence = internal.acceptanceEvidence;
  await t.mutation(evidence.register, { accountId: aliceId });
  vi.stubEnv("KILO_API_KEY", "fictional");
  let count = 0;
  vi.stubGlobal("fetch", async () => {
    const read = count++ % 2 === 0;
    if (!read && interrupt)
      return Response.json(
        { error: { message: "private-fixture-sentinel" } },
        { status: 429 },
      );
    return completion(
      count,
      read
        ? {
            name: "readProgress",
            input: {
              start: "2026-12-14",
              end: "2026-12-20",
              includePlanAdherence: true,
            },
          }
        : undefined,
    );
  });
  const args = {
    conversationId: "tab",
    turnId: "first",
    sequence: 1,
    consentVersion: 1,
    contextVersion: 0,
    messages: [{ role: "user" as const, content: "private-fixture-sentinel" }],
  };
  return {
    t,
    alice,
    bob,
    aliceId,
    aliceRecord,
    bobRecord,
    args,
    evidence,
    initialRevision,
  };
}

test("real SDK preserves replies and privately projects registered progress reads only", async () => {
  const { t, alice, bob, aliceId, aliceRecord, bobRecord, args, evidence } =
    await fixture();
  const before = await bob.action(api.coach.sendTurn, {
    ...args,
    recordId: bobRecord,
  });
  const after = await alice.action(api.coach.sendTurn, {
    ...args,
    recordId: aliceRecord,
  });
  expect(after).toEqual(before);
  expect(after.text).toBe("private-fixture-sentinel");
  const rows = await t.query(evidence.read, { accountId: aliceId });
  expect(rows).toMatchObject([
    {
      recordId: aliceRecord,
      steps: [
        {
          ordinal: 1,
          responseId: "upstream-3",
        },
        { ordinal: 2, responseId: "upstream-4", tools: [] },
      ],
    },
  ]);
  expect(rows[0].steps[0].tools).toEqual([
    {
      name: "readProgress",
      code: "ok",
      dates: [],
      progress: {
        start: "2026-12-14",
        end: "2026-12-20",
        includePlanAdherence: true,
      },
    },
  ]);
  expect(JSON.stringify(rows)).not.toContain("private-fixture-sentinel");
  {
    const step = { ...rows[0].steps[0], phase: "continuation" as const };
    await expect(
      alice.mutation(evidence.capture, {
        recordId: aliceRecord,
        conversationId: args.conversationId,
        turnId: args.turnId,
        step,
      }),
    ).rejects.toThrow("STALE_TURN");
    expect(await t.query(evidence.read, { accountId: aliceId })).toEqual(rows);
  }

  const bobId = await t.run(
    async ({ db }) => (await db.get("records", bobRecord))!.accountId,
  );
  expect(await t.query(evidence.read, { accountId: bobId })).toEqual([]);
  const snapshot = { accountId: aliceId, week: "2026-W51", asOf: "2026-12-20" };
  expect(await t.query(evidence.snapshot, snapshot)).toMatchObject({
    recordId: aliceRecord,
    goals: [],
    summary: { totalActivities: 0 },
  });
  await expect(
    t.query(evidence.snapshot, { ...snapshot, accountId: bobId }),
  ).rejects.toThrow("Unknown fixture");
  const target = { accountId: aliceId, recordId: aliceRecord };
  await expect(
    t.query(evidence.removed, { ...target, recordId: bobRecord }),
  ).rejects.toThrow("Unknown record");
  expect(await t.query(evidence.removed, target)).toBe(false);
  await alice.mutation(api.activities.log, {
    recordId: aliceRecord,
    submissionId: "walk",
    activity: { type: "Walk", start: "12:00", date: "2026-12-16", minutes: 30 },
  });
  await alice.mutation(api.reminders.update, {
    recordId: aliceRecord,
    weekly: { enabled: true },
  });
  expect(await t.query(evidence.snapshot, snapshot)).toMatchObject({
    weeklyReminder: true,
    starts: ["12:00"],
    revision: 2,
  });
  const goal = { words: "Fixture goal", pillar: "movement" as const };
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(completion(5, { name: "readGoals", input: {} }))
      .mockResolvedValueOnce(
        completion(6, {
          name: "beginCoachWork",
          input: { kind: "recordUpdate" },
        }),
      )
      .mockResolvedValueOnce(
        completion(7, {
          name: "offer",
          input: { reason: "Fixture", change: { kind: "createGoal", ...goal } },
        }),
      )
      .mockResolvedValueOnce(completion(8)),
  );
  const { proposal } = await alice.action(api.coach.sendTurn, {
    ...args,
    recordId: aliceRecord,
    turnId: "goal",
    sequence: 2,
  });
  expect(proposal?.change).toEqual({ kind: "createGoal", ...goal });
  expect((await t.query(evidence.snapshot, snapshot))?.goals).toEqual([]);
  await alice.mutation(api.proposals.respond, {
    recordId: aliceRecord,
    proposalId: proposal!.id,
    decision: "accept",
  });
  const captured = await t.query(evidence.read, { accountId: aliceId });
  expect(
    captured
      .find((row) => row.turnId === "goal")
      ?.steps.flatMap((step) => step.tools),
  ).toEqual(
    ["readGoals", "beginCoachWork", "offer"].map((name) => ({
      ...(name === "beginCoachWork" && { workKind: "recordUpdate" }),
      name,
      code: "ok",
      dates: [],
    })),
  );
  expect(JSON.stringify(captured)).not.toContain(goal.words);
  expect((await t.query(evidence.snapshot, snapshot))?.goals).toEqual([
    { ...goal, status: "active" },
  ]);
  expect(
    await alice.query(api.records.previewDeletion, { recordId: aliceRecord }),
  ).toMatchObject({ counts: { goals: 1 } });
  vi.useFakeTimers();
  try {
    await alice.mutation(api.records.confirmDeletion, {
      recordId: aliceRecord,
      revision: 4,
    });
    expect(await t.query(evidence.removed, target)).toBe(false);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await t.query(evidence.removed, target)).toBe(true);
  } finally {
    vi.useRealTimers();
  }
  expect(await t.mutation(evidence.purge, {})).toBe(true);
  expect(await t.query(evidence.read, { accountId: aliceId })).toEqual([]);
});

test("staged gateway timing includes each SDK step and the failed request", async () => {
  const { alice, aliceRecord, args } = await fixture(true);
  const upstream = fetch;
  let now = 200;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
    now += 37;
    return upstream(...args);
  });
  try {
    await alice.action(api.coach.sendTurn, { ...args, recordId: aliceRecord });
    const timings = log.mock.calls.filter(([line]) =>
      String(line).startsWith("COACH_ACCEPTANCE_GATEWAY_TIMING "),
    );
    const expected = [
      'COACH_ACCEPTANCE_GATEWAY_TIMING {"sequence":1,"phase":"initial","durationMs":37}',
    ];
    expect(timings).toEqual([expected, expected]);
  } finally {
    clock.mockRestore();
    log.mockRestore();
  }
});

test("an interrupted coaching turn keeps one partial capture until purge", async () => {
  const { t, alice, aliceId, aliceRecord, args, evidence, initialRevision } =
    await fixture(true);
  const request = { ...args, recordId: aliceRecord };
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    expect(await alice.action(api.coach.sendTurn, request)).toMatchObject({
      failed: true,
      receipts: [],
    });
    await alice.action(api.coach.sendTurn, request);
    expect(log.mock.calls).toContainEqual([
      'COACH_ACCEPTANCE_GATEWAY_FAILURE {"sequence":1,"phase":"initial","status":429}',
    ]);
    expect(JSON.stringify(log.mock.calls)).not.toContain(
      "private-fixture-sentinel",
    );
  } finally {
    log.mockRestore();
  }
  const read = () => t.query(evidence.read, { accountId: aliceId });
  expect(await read()).toMatchObject([
    {
      recordId: aliceRecord,
      conversationId: args.conversationId,
      turnId: args.turnId,
      revisionId: initialRevision!.revisionId,
      steps: [{ ordinal: 1, finish: "tool-calls" }],
    },
  ]);
  expect(await t.mutation(evidence.purge, {})).toBe(true);
  expect(await read()).toEqual([]);
});

test("a match failure exposes only its category to staged diagnostics", async () => {
  const { t, alice, aliceRecord, args } = await fixture();
  const { seedWeek45 } = await import("./weekFixtures");
  const { fridayId } = await seedWeek45(t, aliceRecord);
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      completion(1, {
        name: "beginCoachWork",
        input: { kind: "activityReport" },
      }),
    )
    .mockResolvedValueOnce(
      completion(2, {
        name: "draftActivities",
        input: {
          activities: [
            {
              type: "private-fixture-sentinel",
              date: "2026-12-18",
              plannedIds: [fridayId, fridayId],
            },
          ],
        },
      }),
    )
    .mockResolvedValueOnce(completion(3));
  vi.stubGlobal("fetch", fetch);
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    await alice.action(api.coach.sendTurn, { ...args, recordId: aliceRecord });
    const messages = JSON.parse(fetch.mock.calls[2][1].body).messages;
    expect(JSON.parse(messages.at(-1).content)).toEqual({
      error: "OPERATION_UNAVAILABLE",
    });
    expect(log.mock.calls).toContainEqual([
      `COACH_ACCEPTANCE_TOOLS ${JSON.stringify({ sequence: 1, calls: [{ stepIndex: 0, name: "draftActivities", status: "MATCH_CHANGED" }] })}`,
    ]);
    expect(JSON.stringify(log.mock.calls)).not.toContain(
      "private-fixture-sentinel",
    );
  } finally {
    log.mockRestore();
  }
});

test("a malformed draft call is visible after correction and writes no activity", async () => {
  const { t, alice, aliceId, aliceRecord, args, evidence } = await fixture();
  const activity = {
    date: "2026-12-16",
    type: "Walk",
    notes: "private-fixture-sentinel",
  };
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        completion(1, {
          name: "beginCoachWork",
          input: { kind: "activityReport" },
        }),
      )
      .mockResolvedValueOnce(
        completion(2, {
          name: "draftActivities",
          input: { activities: [{ ...activity, minutes: "10" }] },
        }),
      )
      .mockResolvedValueOnce(
        completion(3, {
          name: "draftActivities",
          input: { activities: [{ ...activity, minutes: 10 }] },
        }),
      )
      .mockResolvedValueOnce(completion(4)),
  );
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    const reply = await alice.action(api.coach.sendTurn, {
      ...args,
      recordId: aliceRecord,
    });
    expect(reply.receipts).toEqual([]);
    expect(log.mock.calls).toContainEqual([
      `COACH_ACCEPTANCE_TOOLS ${JSON.stringify({
        sequence: 1,
        calls: [
          {
            stepIndex: 0,
            name: "draftActivities",
            status: "invalid_call",
            draftIssue: { field: "minutes", kind: "string" },
          },
          { stepIndex: 1, name: "draftActivities", status: "ok" },
        ],
      })}`,
    ]);
    expect(JSON.stringify(log.mock.calls)).not.toContain(
      "private-fixture-sentinel",
    );
  } finally {
    log.mockRestore();
  }
  expect(
    await t.query(evidence.snapshot, {
      accountId: aliceId,
      week: "2026-W51",
      asOf: "2026-12-20",
    }),
  ).toMatchObject({ summary: { totalActivities: 0 } });
});

test("consent witness and cleanup are scoped to the registered account and captured draft", async () => {
  const { t, alice, aliceId, aliceRecord, bobRecord, args, evidence } =
    await fixture();
  const read = { name: "readWeek", args: { week: "2026-W51" } };
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        completion(1, {
          name: "beginCoachWork",
          input: {
            kind: "activityReport",
            statusAnswer: "private-fixture-sentinel",
          },
        }),
      )
      .mockResolvedValueOnce(
        completion(2, {
          name: "draftActivities",
          input: {
            activities: [{ type: "Walk", date: "2026-12-16", minutes: 10 }],
            reads: [read],
          },
        }),
      )
      .mockResolvedValueOnce(completion(3)),
  );
  const key = {
    recordId: aliceRecord,
    conversationId: args.conversationId,
    turnId: args.turnId,
  };
  const bound = { accountId: aliceId, ...key };
  await expect(t.query(evidence.pendingConsentRead, bound)).rejects.toThrow(
    "Unknown fixture turn",
  );
  const response = await alice.action(api.coach.sendTurn, {
    ...args,
    recordId: aliceRecord,
  });
  expect(response.draft?.reads).toHaveLength(1);
  const [capture] = await t.query(evidence.read, { accountId: aliceId });
  expect(capture.steps).toMatchObject([
    {
      ordinal: 1,
      responseId: "upstream-1",
      tools: [
        {
          name: "beginCoachWork",
          workKind: "activityReport",
          code: "ok",
          dates: [],
        },
      ],
    },
    {
      ordinal: 2,
      responseId: "upstream-2",
      tools: [{ name: "draftActivities", code: "ok", dates: ["2026-12-16"] }],
    },
    { ordinal: 3, responseId: "upstream-3", tools: [] },
  ]);
  expect(JSON.stringify(capture)).not.toContain("private-fixture-sentinel");
  expect(await t.query(evidence.pendingConsentRead, bound)).toBe(true);
  await expect(
    t.query(evidence.pendingConsentRead, { ...bound, recordId: bobRecord }),
  ).rejects.toThrow("Unknown fixture turn");
  vi.useFakeTimers();
  try {
    expect(
      await t.mutation(evidence.purgeConsentFixture, { accountId: aliceId }),
    ).toBe(false);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(
      await t.mutation(evidence.purgeConsentFixture, { accountId: aliceId }),
    ).toBe(false);
    await t.mutation(internal.pilot.setInvite, {
      email: "alice@example.test",
      enabled: false,
    });
    expect(
      await t.mutation(evidence.purgeConsentFixture, { accountId: aliceId }),
    ).toBe(true);
    expect(
      await t.mutation(evidence.purgeConsentFixture, { accountId: aliceId }),
    ).toBe(true);
    expect(await t.query(evidence.read, { accountId: aliceId })).toEqual([]);
    await expect(t.query(evidence.pendingConsentRead, bound)).rejects.toThrow(
      "Unknown fixture",
    );
    expect(await t.run((ctx) => ctx.db.get("records", bobRecord))).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});
