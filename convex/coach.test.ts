import { renderCoachPrompt } from "./domain/coachPrompt";
import type { PlanChange } from "./proposals";
import type { WeeklyReport } from "./domain/weeklyCounts";
import { forPlan } from "./actionMatches";
import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { ACTIVITY_RECEIPT_BATCH_SIZE } from "./domain/activityLimits";
import type { ActivityInput } from "./activities";
import type { PendingRead } from "./coachTurns";
import schema from "./schema";
import {
  reviewRemoval,
  newPilot,
  startFixtureRecord,
  startFixtureWork,
} from "./test.setup";
import { seedWeek45 } from "./weekFixtures";
import * as weekly from "./weekly";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const walk = { date: "2026-12-20", type: "Walk", minutes: null };
const normalizedWalk = { ...walk, pillar: "movement", week: "2026-W51" };
const log = { name: "draftActivities", args: { activities: [walk] } };
const summary = { name: "readWeek", args: { week: "2026-W51" } };
const progress = {
  name: "readProgress",
  args: { start: "2026-09-28", end: walk.date },
};
type Step =
  | string
  | { content: string; finish: "length" }
  | { name: string; args: object; content?: string };
function scriptedCompletion(step: Step, id: string) {
  const message =
    typeof step === "string" || "finish" in step
      ? { content: typeof step === "string" ? step : step.content }
      : {
          content: step.content ?? null,
          tool_calls: [
            {
              type: "function",
              id,
              function: {
                name: step.name,
                arguments: JSON.stringify(step.args),
              },
            },
          ],
        };
  return Response.json({
    id: "private-gateway-id",
    model: "fake",
    created: 0,
    object: "chat.completion",
    choices: [
      {
        index: 0,
        message: { role: "assistant", ...message },
        finish_reason:
          typeof step === "string"
            ? "stop"
            : "finish" in step
              ? step.finish
              : "tool_calls",
      },
    ],
  });
}

const recordWrites = new Set([
  "offer",
  "saveAnswers",
  "saveReflection",
  "saveReview",
  "declineSubstitution",
  "postponeReminder",
]);

function scriptGateway(automaticGate: boolean, ...steps: Step[]) {
  vi.stubEnv("KILO_API_KEY", "fictional-key");
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => {
    const step = steps.shift();
    if (!step) throw new Error("private gateway failure");
    return scriptedCompletion(step, `call-${steps.length}`);
  });
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    const next = steps[0];
    if (automaticGate && typeof next === "object" && "name" in next) {
      const { tools = [] } = JSON.parse(String(init.body));
      const names = tools.map(
        (item: { function: { name: string } }) => item.function.name,
      );
      const kind =
        next.name === "draftActivities"
          ? "activityReport"
          : recordWrites.has(next.name)
            ? "recordUpdate"
            : undefined;
      if (
        kind &&
        names.includes("beginCoachWork") &&
        !names.includes(next.name)
      ) {
        return scriptedCompletion(
          { name: "beginCoachWork", args: { kind } },
          `gate-${steps.length}`,
        );
      }
    }
    return fetch(url, init);
  });
  return fetch;
}

function script(...steps: Step[]) {
  return scriptGateway(true, ...steps);
}

async function setup(model = "", initialPrompt?: string | null) {
  vi.stubEnv("COACH_MODEL", model);
  const pilot = await newPilot({ initialPrompt });
  const recordId = await startFixtureRecord(pilot.alice);
  const turn = { recordId, conversationId: "tab", turnId: "first" };
  const send = (
    content = "I walked Sunday",
    scope = turn,
    consentVersion = 1,
    reviewSnapshotId?: string,
  ) =>
    pilot.alice.action(api.coach.sendTurn, {
      contextVersion: 0,
      ...scope,
      consentVersion,
      ...(reviewSnapshotId ? { reviewSnapshotId } : {}),
      sequence: scope.turnId === turn.turnId ? 1 : 2,
      messages: [{ role: "user", content }],
    });
  return { ...pilot, turn, send };
}

test("only the latest failed turn has recovery evidence, and a work grant rules out editing", async () => {
  const { alice, turn } = await setup();
  await alice.mutation(internal.coachTurns.reserve, {
    ...turn,
    sequence: 1,
    consentVersion: 1,
  });
  await alice.mutation(internal.coachTurns.finish, { ...turn, failed: true });
  expect(await alice.query(api.coachTurns.receipt, turn)).toMatchObject({
    state: "failed",
    failureRecovery: "readOnly",
  });
  const next = { ...turn, turnId: "second" };
  await alice.mutation(internal.coachTurns.reserve, {
    ...next,
    sequence: 2,
    consentVersion: 1,
  });
  expect(await alice.query(api.coachTurns.receipt, turn)).toEqual({
    state: "failed",
    receipts: [],
  });
  await alice.mutation(internal.coachTurns.grantWork, next);
  await alice.mutation(internal.coachTurns.finish, { ...next, failed: true });
  expect(await alice.query(api.coachTurns.receipt, next)).toEqual({
    state: "failed",
    receipts: [],
    failureRecovery: "possibleWrites",
  });
});

test.each(["consent", "context"])(
  "a change in %s withdraws recovery evidence",
  async (change) => {
    const { alice, t, turn } = await setup();
    await alice.mutation(internal.coachTurns.reserve, {
      ...turn,
      sequence: 1,
      consentVersion: 1,
    });
    await alice.mutation(internal.coachTurns.finish, { ...turn, failed: true });
    if (change === "consent") vi.stubEnv("COACH_MODEL", "changed-model");
    else
      await t.run(({ db }) =>
        db.patch("records", turn.recordId, { contextVersion: 1 }),
      );
    expect(await alice.query(api.coachTurns.receipt, turn)).toEqual({
      state: "failed",
      receipts: [],
    });
  },
);

async function reviewAndSave(
  { alice, turn, send }: Awaited<ReturnType<typeof setup>>,
  content: string,
  reads: PendingRead[],
  activities: ActivityInput[] = [walk],
) {
  script({ name: log.name, args: { activities, reads } }, "Review.");
  expect((await send(content)).draft?.reads).toEqual(reads);
  const receipts = await alice.mutation(api.coachTurns.confirmActivities, {
    ...turn,
    activities,
  });
  const resume = () =>
    alice.action(api.coach.continueAfterSave, {
      ...turn,
      reads,
      messages: [{ role: "user", content }],
    });
  return { receipts, resume };
}

test.each([
  "Log my walk.",
  "Any stretching ideas?",
  "Did you log it?",
  "I'm in immediate danger.",
])("even a forced activity call cannot log from %s", async (message) => {
  const { send, alice, turn } = await setup();
  const before = await alice.query(api.records.previewDeletion, {
    recordId: turn.recordId,
  });
  const fetch = script({ name: "saveActivities", args: log.args }, "Saved.");
  const reply = await send(message);
  expect(reply.receipts).toEqual([]);
  expect(reply.text).not.toContain("Saved.");
  expect(reply.draft).toBeUndefined();
  expect(
    JSON.parse(String(fetch.mock.calls[0][1].body)).tools,
  ).not.toContainEqual(
    expect.objectContaining({
      function: expect.objectContaining({ name: "saveActivities" }),
    }),
  );
  expect(
    await alice.query(api.records.previewDeletion, { recordId: turn.recordId }),
  ).toEqual(before);
});

test("a new grant supersedes an unanswered draft and identical later outings stay distinct", async () => {
  const { alice, send, turn } = await setup();
  const save = api.coachTurns.confirmActivities;
  script(log, "Review.", log, "Review.");
  expect(await send()).toMatchObject({
    draft: { ...log.args, reads: [] },
    receipts: [],
  });
  expect(await send()).not.toHaveProperty("draft");
  expect(await alice.query(api.coachTurns.receipt, turn)).toEqual({
    state: "complete",
    receipts: [],
  });
  const next = { ...turn, turnId: "second" };
  await send("I walked Sunday.", next);
  await expect(alice.mutation(save, { ...turn, ...log.args })).rejects.toThrow(
    "STALE_TURN",
  );
  const [one] = await alice.mutation(save, { ...next, ...log.args });
  const other = { ...turn, conversationId: "other" };
  script(log, "Review.");
  await send("Another walk Sunday.", other);
  const [two] = await alice.mutation(save, { ...other, ...log.args });
  expect(one.activityId).not.toBe(two.activityId);
  expect(await alice.mutation(save, { ...next, ...log.args })).toEqual([one]);
});

test.each(["STALE_TURN", "CONSENT_REQUIRED"])(
  "a refused grant preserves the earlier draft (%s)",
  async (reason) => {
    const { alice, send, turn } = await setup();
    script(log, "Review the walk.");
    await expect(send()).resolves.toMatchObject({ draft: log.args });
    const next = { ...turn, turnId: "second" };
    await alice.mutation(internal.coachTurns.reserve, {
      ...next,
      sequence: 2,
      consentVersion: 1,
    });
    if (reason === "STALE_TURN") {
      await alice.mutation(internal.coachTurns.reserve, {
        ...turn,
        turnId: "third",
        sequence: 3,
        consentVersion: 1,
      });
    } else {
      vi.stubEnv("COACH_MODEL", "changed-model");
    }
    await expect(
      alice.mutation(internal.coachTurns.grantWork, next),
    ).rejects.toThrow(reason);
    await expect(
      alice.mutation(api.coachTurns.confirmActivities, {
        ...turn,
        activities: [walk],
      }),
    ).resolves.toEqual([{ activityId: expect.any(String), status: "saved" }]);
  },
);

test("a status-only reply leaves the earlier activity draft available to save", async () => {
  const { alice, send, t, turn } = await setup();
  const status = { ...turn, turnId: "status" };
  script(log, "Review.");
  expect((await send()).draft?.activities).toEqual([normalizedWalk]);

  script("The walk is still awaiting your review.");
  expect(await send("Did the Sunday walk get saved?", status)).toMatchObject({
    text: "The walk is still awaiting your review.",
    receipts: [],
  });
  expect(await t.run(({ db }) => db.query("activities").collect())).toEqual([]);
  await expect(
    alice.mutation(api.coachTurns.confirmActivities, { ...turn, ...log.args }),
  ).resolves.toEqual([{ activityId: expect.any(String), status: "saved" }]);
});

test("the first step cannot open a draft when the model calls the draft tool on a saved-status question", async () => {
  const { alice, send, t, turn } = await setup();
  const status = { ...turn, turnId: "status" };
  script(log, "Review.");
  expect((await send()).draft?.activities).toEqual([normalizedWalk]);
  const prior = await alice.mutation(api.coachTurns.confirmActivities, {
    ...turn,
    ...log.args,
  });

  const fetch = scriptGateway(false, log, "Review.");
  const reply = await send("Did the Sunday walk get saved?", status);
  expect(reply.draft).toBeUndefined();
  const { tools } = JSON.parse(String(fetch.mock.calls[0][1].body));
  expect(
    tools.map((item: { function: { name: string } }) => item.function.name),
  ).not.toContain("draftActivities");
  expect(
    await t.run(({ db }) => db.query("activities").collect()),
  ).toHaveLength(1);
  expect((await alice.query(api.coachTurns.receipt, turn))?.receipts).toEqual(
    prior,
  );
});

test("an untimed activity report exposes only drafting after the work grant", async () => {
  const { send } = await setup();
  const fetch = scriptGateway(
    false,
    { name: "beginCoachWork", args: { kind: "activityReport" } },
    log,
    "Review.",
  );
  const reply = await send(
    "I completed an unplanned walk on Sunday and didn't time it. Please save it.",
  );

  expect(reply.draft?.activities).toEqual([normalizedWalk]);
  const { tools } = JSON.parse(String(fetch.mock.calls[1][1].body));
  expect(
    tools.map((item: { function: { name: string } }) => item.function.name),
  ).toEqual(["draftActivities"]);
});

test("Coach can answer save status and prepare a separate report from one message", async () => {
  const { alice, t, turn, send } = await setup();
  const prior = await alice.mutation(api.activities.log, {
    recordId: turn.recordId,
    submissionId: "first-outing",
    activity: walk,
  });
  const answer = "Your earlier Sunday walk is saved.";
  scriptGateway(
    false,
    summary,
    {
      name: "beginCoachWork",
      args: { kind: "activityReport", statusAnswer: answer },
    },
    log,
    "Review.",
  );
  const reply = await send(
    "Did my Sunday walk get saved? I took another walk that Sunday.",
  );
  expect(reply.text).toContain(answer);
  expect(reply.draft?.activities).toEqual([normalizedWalk]);
  expect(reply.receipts).toEqual([]);
  const saved = await alice.mutation(api.coachTurns.confirmActivities, {
    ...turn,
    ...log.args,
  });
  expect(saved[0].activityId).not.toBe(prior.activityId);
  expect(
    await t.run(({ db }) => db.query("activities").collect()),
  ).toHaveLength(2);
});

test("an immediate date answer can complete a clarification without exposing the marker", async () => {
  const { alice, turn } = await setup();
  const send = (sequence: number, content: string) =>
    alice.action(api.coach.sendTurn, {
      contextVersion: 0,
      ...turn,
      turnId: String(sequence),
      sequence,
      consentVersion: 1,
      messages: [{ role: "user", content }],
    });
  script("[activity-date] What day was your walk?");
  expect(await send(1, "I went for a walk.")).toMatchObject({
    text: "What day was your walk?",
    receipts: [],
  });
  script(log, "Review.");
  expect((await send(2, "Yesterday.")).draft?.activities).toEqual([
    normalizedWalk,
  ]);
});

test("a status exchange interrupts a bare date answer while an explicit report can resume", async () => {
  const { alice, turn, t } = await setup();
  const send = (sequence: number, content: string) =>
    alice.action(api.coach.sendTurn, {
      contextVersion: 0,
      ...turn,
      turnId: String(sequence),
      sequence,
      consentVersion: 1,
      messages: [{ role: "user", content }],
    });
  script("[activity-date] What day was your walk?");
  await send(1, "I went for a walk.");
  script(
    summary,
    "That earlier walk is not recorded. Which outing do you mean?",
  );
  await send(2, "Is my earlier walk already in the record?");

  const fetch = scriptGateway(
    false,
    { name: "beginCoachWork", args: { kind: "activityReport" } },
    log,
    "Review.",
  );
  const ambiguous = await send(3, "Yesterday.");
  expect(ambiguous.draft).toBeUndefined();
  expect(ambiguous.text).toMatch(/which activity/i);
  expect(fetch).toHaveBeenCalledTimes(1);
  const { tools = [] } = JSON.parse(String(fetch.mock.calls[0][1].body));
  expect(
    tools.map((item: { function: { name: string } }) => item.function.name),
  ).not.toContain("draftActivities");
  expect(await t.run(({ db }) => db.query("activities").collect())).toEqual([]);

  script(log, "Review.");
  expect(
    (await send(4, "The walk I want to log was yesterday.")).draft?.activities,
  ).toEqual([normalizedWalk]);
});

test("a later status reply prevents an older model step from superseding the open review", async () => {
  const { alice, turn, send } = await setup();
  script(log, "Review.");
  expect((await send()).draft?.activities).toEqual([normalizedWalk]);
  const fetch = scriptGateway(
    false,
    { name: "beginCoachWork", args: { kind: "activityReport" } },
    "Your walk is still in review.",
    log,
    "Review.",
  );
  const next = fetch.getMockImplementation()!;
  fetch.mockImplementationOnce(async (...args) => {
    const older = await next(...args);
    const status = await alice.action(api.coach.sendTurn, {
      contextVersion: 0,
      ...turn,
      sequence: 3,
      turnId: "status",
      consentVersion: 1,
      messages: [{ role: "user", content: "Did my walk get saved?" }],
    });
    expect(status.text).toBe("Your walk is still in review.");
    return older;
  });
  const superseded = send("I also walked Sunday.", {
    ...turn,
    turnId: "older",
  });
  await expect(superseded).rejects.toThrow("STALE_TURN");
  expect(fetch).toHaveBeenCalledTimes(2);
  await expect(
    alice.mutation(api.coachTurns.confirmActivities, { ...turn, ...log.args }),
  ).resolves.toEqual([{ activityId: expect.any(String), status: "saved" }]);
});

test("consent is checked again before granting draft access", async () => {
  const { alice, aliceId, t, turn, send } = await setup();
  script(log, "Review.");
  expect((await send()).draft?.activities).toEqual([normalizedWalk]);
  const fetch = scriptGateway(false, {
    name: "beginCoachWork",
    args: { kind: "activityReport" },
  });
  const next = fetch.getMockImplementation()!;
  fetch.mockImplementationOnce(async (...args) => {
    vi.stubEnv("COACH_MODEL", "renewed-model");
    const other = t.withIdentity({ subject: aliceId });
    const { selection } = await other.query(api.records.current);
    await other.mutation(api.records.renewConsent, {
      recordId: turn.recordId,
      selection,
    });
    return next(...args);
  });
  const reply = await send("I also walked Sunday.", {
    ...turn,
    turnId: "second",
  });
  expect(reply.interrupted).toBe(true);
  expect(reply.draft).toBeUndefined();
  expect(fetch).toHaveBeenCalledTimes(1);
  await expect(
    alice.mutation(api.coachTurns.confirmActivities, { ...turn, ...log.args }),
  ).resolves.toEqual([{ activityId: expect.any(String), status: "saved" }]);
});

test("a draft, publish and rollback apply at the next new turn", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2027-01-02T01:00:00Z"));
    const { t, alice, turn, initialRevision, activatePrompt, stagePrompt } =
      await setup("", "A {{localDate}} {{isoWeek}}");
    const b = await stagePrompt("B {{localDate}} {{isoWeek}}");
    const fetch = script(summary, "one", "two", "three");
    const next = fetch.getMockImplementation()!;
    fetch.mockImplementationOnce(async (...args) => {
      await activatePrompt(b);
      return next(...args);
    });
    const send = (sequence: number) =>
      alice.action(api.coach.sendTurn, {
        contextVersion: 0,
        ...turn,
        turnId: String(sequence),
        sequence,
        consentVersion: 1,
        messages: [{ role: "user", content: "Hello" }],
      });
    const systems = () =>
      fetch.mock.calls.map(
        ([, init]) =>
          JSON.parse(String(init.body)).messages.find(
            (m: { role: string }) => m.role === "system",
          ).content,
      );
    await send(1);
    expect(systems()).toEqual([
      "A 2027-01-01 2026-W53",
      "A 2027-01-01 2026-W53",
    ]);
    fetch.mockClear();
    await send(2);
    expect(systems()).toEqual(["B 2027-01-01 2026-W53"]);
    fetch.mockClear();
    await activatePrompt(initialRevision!);
    await send(3);
    expect(systems()).toEqual(["A 2027-01-01 2026-W53"]);
    const pinnedIds = await t.run(async (ctx) =>
      (await ctx.db.query("coachTurns").collect())
        .sort((a, b) => a.sequence! - b.sequence!)
        .map((row) => row.promptRevisionId),
    );
    expect(pinnedIds).toEqual([
      initialRevision!.revisionId,
      b.revisionId,
      initialRevision!.revisionId,
    ]);
  } finally {
    vi.useRealTimers();
  }
});

test.each(["file", "revision"] as const)(
  "a missing activated %s fails safely and duplicate recovery still works",
  async (missing) => {
    const { t, stagePrompt, activatePrompt, send, alice, turn } = await setup();
    const b = await stagePrompt("B {{localDate}} {{isoWeek}}");
    await activatePrompt(b);
    await t.run((ctx) =>
      missing === "file"
        ? ctx.storage.delete(b.storageId)
        : ctx.db.delete("coachPromptRevisions", b.revisionId),
    );
    const fetch = script("unexpected");
    expect(await send()).toEqual({
      text: "Chat is temporarily unavailable. Try again later.",
      failed: true,
      receipts: [],
    });
    expect(await alice.query(api.coachTurns.receipt, turn)).toEqual({
      state: "failed",
      failureRecovery: "readOnly",
      receipts: [],
    });
    expect((await send()).recovered).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  },
);

test("a lost chat response recovers the completed activity receipt", async () => {
  const { alice, turn, send, t } = await setup();
  const fetch = script(log, "Saved.");
  const response = await send();
  expect(response.receipts).toEqual([]);
  expect(response.text).toContain("Review");
  const saved = await alice.mutation(api.coachTurns.confirmActivities, {
    ...turn,
    ...log.args,
  });
  expect((await send()).receipts).toEqual(saved);
  expect(await alice.query(api.coachTurns.receipt, turn)).toEqual({
    state: "complete",
    receipts: saved,
  });
  expect(
    await t.run(({ db }) => db.query("activities").collect()),
  ).toHaveLength(1);
  expect(fetch).toHaveBeenCalledTimes(2);
  const [url, init] = fetch.mock.calls[0];
  expect(String(url)).toBe(
    "https://ai-gateway.kilo.ai/api/v1/chat/completions",
  );
  expect(init.method).toBe("POST");
  expect(new Headers(init.headers).get("authorization")).toBe(
    "Bearer fictional-key",
  );
  expect(JSON.parse(String(init.body))).toMatchObject({
    model: "openai/gpt-6-luna",
    parallel_tool_calls: false,
    provider: {
      only: ["amazon-bedrock", "azure", "google-vertex"],
      data_collection: "deny",
      allow_fallbacks: false,
    },
  });
  const result = JSON.parse(String(fetch.mock.calls[1][1].body)).messages.at(
    -1,
  );
  expect(result).toMatchObject({ role: "tool", tool_call_id: "call-1" });
  expect(JSON.parse(result.content)).toEqual({ reviewPending: true });
});

test("a barrier-only turn avoids activity reads", async () => {
  const { send } = await setup("evaluated-model");
  const read = vi.spyOn(weekly, "readCoachWeek");
  const fetch = script("What feels hardest?");
  expect((await send("I feel embarrassed at the gym.")).text).toBe(
    "What feels hardest?",
  );
  expect(read).not.toHaveBeenCalled();
  expect(JSON.parse(String(fetch.mock.calls[0][1].body)).model).toBe(
    "evaluated-model",
  );
});

test("open-ended uncertainty explores before offering workout advice", async () => {
  const { send } = await setup();
  const read = vi.spyOn(weekly, "readCoachWeek");
  const fetch = script(
    "What matters most to you about starting strength training?",
  );
  expect(
    (await send("Starting strength training feels overwhelming.")).text,
  ).toContain("What matters most");
  expect(read).not.toHaveBeenCalled();
  const systemPrompt = JSON.parse(
    String(fetch.mock.calls[0][1].body),
  ).messages.find(
    (message: { role: string }) => message.role === "system",
  ).content;
  expect(systemPrompt).toMatch(/^Fixture /);
});

test("an explicit workout answer asks how it would fit the person's life", async () => {
  const { send } = await setup();
  const fetch = script(
    "Try two rounds of chair sit-to-stands and wall push-ups. How would that fit into your week?",
  );
  const reply = await send("Can you give me a specific workout?");
  expect(reply.text).toContain("chair sit-to-stands");
  expect(reply.text).toContain("How would that fit into your week?");
  const systemPrompt = JSON.parse(
    String(fetch.mock.calls[0][1].body),
  ).messages.find(
    (message: { role: string }) => message.role === "system",
  ).content;
  expect(systemPrompt).toMatch(/^Fixture /);
});

test("revocation blocks an in-flight model tool call", async () => {
  const { send, t } = await setup();
  const fetch = script(log, summary, "Private reply");
  const next = fetch.getMockImplementation()!;
  fetch.mockImplementationOnce(async (...args) => {
    await t.mutation(internal.pilot.setInvite, {
      email: "alice@example.test",
      enabled: false,
    });
    return next(...args);
  });
  await expect(send()).rejects.toThrow("INVITATION_REQUIRED");
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(
    await t.run(({ db }) => db.query("activities").collect()),
  ).toHaveLength(0);
});

test.for(["readWeek", "readReview"] as const)(
  "%s resolves a local date across the ISO week-year boundary",
  async (name, context) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    context.onTestFinished(() => {
      vi.useRealTimers();
    });
    vi.setSystemTime(new Date("2027-01-02T01:00:00Z"));
    const { alice, turn, send } = await setup();
    await alice.mutation(api.activities.log, {
      recordId: turn.recordId,
      submissionId: "year-boundary",
      activity: { ...walk, date: "2026-12-30", minutes: 17 },
    });
    const fetch = script(
      { name, args: { week: "2027-01-01" } },
      { name, args: { week: "2026-W53" } },
      "The week has 17 minutes.",
    );
    await send("Which activities did I record in the week of January 1?");
    const result = (index: number) =>
      JSON.parse(
        JSON.parse(String(fetch.mock.calls[index][1].body)).messages.at(-1)
          .content,
      );
    const first = result(1);
    expect(name === "readReview" ? first.summary : first).toMatchObject({
      week: "2026-W53",
      start: "2026-12-28",
      end: "2027-01-03",
      knownMinutes: 17,
    });
    expect(result(1)).toEqual(result(2));
  },
);

test.for(["readWeek", "readReview"] as const)(
  "a date requested in deferred %s pins the canonical ISO week",
  async (name, context) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    context.onTestFinished(() => {
      vi.useRealTimers();
    });
    vi.setSystemTime(new Date("2027-01-02T01:00:00Z"));
    const { alice, turn, send } = await setup();
    const content = "Log my walk today and list my activities this week.";
    const date = "2027-01-01";
    const activities = [{ ...walk, date, minutes: 15 }];
    script(
      {
        name: "draftActivities",
        args: {
          activities,
          reads: [{ name, args: { week: date } }],
        },
      },
      "Review.",
    );
    const reads = [{ name, args: { week: "2026-W53" } }];
    expect((await send(content)).draft?.reads).toEqual(reads);
    await alice.mutation(api.coachTurns.confirmActivities, {
      ...turn,
      activities,
    });
    const fetch = script({ name, args: { week: date } }, "One walk.");
    await expect(
      alice.action(api.coach.continueAfterSave, {
        ...turn,
        reads,
        messages: [{ role: "user", content }],
      }),
    ).resolves.toEqual({
      text: "One walk.",
      ...(name === "readReview"
        ? { reviewSnapshotId: expect.any(String) }
        : {}),
    });
    const body = JSON.parse(String(fetch.mock.calls[1][1].body));
    const result = JSON.parse(body.messages.at(-1).content);
    expect(name === "readReview" ? result.summary : result).toMatchObject({
      week: "2026-W53",
      totalActivities: 1,
      knownMinutes: 15,
    });
  },
);

test("activity reporting tools describe how to defer progress and check-in reads until after review", async () => {
  const { send } = await setup();
  const fetch = scriptGateway(
    false,
    { name: "beginCoachWork", args: { kind: "activityReport" } },
    log,
    "Review.",
  );
  await send("I walked Sunday.");
  const definition = (step: number, name: string) =>
    JSON.parse(String(fetch.mock.calls[step][1].body)).tools.find(
      (item: { function: { name: string } }) => item.function.name === name,
    )?.function;
  for (const name of ["readProgress", "readReview"]) {
    expect(definition(0, name)?.description).toContain("draftActivities.reads");
  }
  const draft = definition(1, "draftActivities");
  expect(draft.description).toMatch(/status/i);
  expect(draft.parameters.properties.reads).toMatchObject({
    maxItems: 5,
    description: expect.stringMatching(
      /after.*save.*readProgress.*readReview/i,
    ),
  });
});

test("six follow-up lookups cannot authorize a draft with no step left to answer", async () => {
  const { alice, turn, send } = await setup();
  const reads = Array.from({ length: 6 }, (_, index) => ({
    name: "readWeek" as const,
    args: { week: `2026-W${51 - index}` },
  }));
  script({ name: log.name, args: { ...log.args, reads } }, "Review.");
  expect(await send()).toMatchObject({ failed: true });
  await expect(
    alice.mutation(api.coachTurns.confirmActivities, {
      ...turn,
      ...log.args,
    }),
  ).rejects.toThrow("TURN_CLOSED");
});

test("five follow-up reads leave room to answer after a confirmed save", async () => {
  const pilot = await setup();
  const reads = Array.from({ length: 5 }, (_, index) => ({
    name: "readWeek" as const,
    args: { week: `2026-W${51 - index}` },
  }));
  const { resume } = await reviewAndSave(
    pilot,
    "Show my weekly details.",
    reads,
  );
  script(...reads, "Done.");
  expect(await resume()).toEqual({ text: "Done." });
});

test("a failed summary read retries with the saved untimed activity", async () => {
  const { t, alice, turn, send } = await setup();
  await seedWeek45(t, turn.recordId);
  const reads = [{ ...summary, name: "readWeek" as const }];
  const content = "I walked Sunday. How did the week go?";
  script({ name: log.name, args: { ...log.args, reads } }, "Review.");
  expect((await send(content)).draft?.reads).toEqual(reads);
  const saved = await alice.mutation(api.coachTurns.confirmActivities, {
    ...turn,
    ...log.args,
  });
  const args = {
    ...turn,
    reads,
    messages: [{ role: "user" as const, content }],
  };
  script({ name: "readWeek", args: { week: "2026-W99" } }, "Unavailable.");
  expect(await alice.action(api.coach.continueAfterSave, args)).toMatchObject({
    failed: true,
  });
  const fetch = script(summary, "Four activities.");
  expect(await alice.action(api.coach.continueAfterSave, args)).toEqual({
    text: "Four activities.",
  });
  const body = JSON.parse(String(fetch.mock.calls[1][1].body));
  expect(JSON.parse(body.messages.at(-1).content)).toMatchObject({
    totalActivities: 4,
    knownMinutes: 45,
    missingDurations: 1,
  });
  expect((await alice.query(api.coachTurns.receipt, turn))?.receipts).toEqual(
    saved,
  );
  expect(
    await t.run(({ db }) => db.query("coachTurns").collect()),
  ).toHaveLength(1);
});

test("a save and a twelve-week progress read fit in one coaching reply", async (context) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  context.onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime(new Date("2026-12-21T04:00:00Z"));
  const pilot = await setup();
  const { t, turn } = pilot;
  const fixtureIds = await seedWeek45(t, turn.recordId);
  const notes = "fictional progress fixture note";
  await t.run(({ db }) => db.patch("activities", fixtureIds.walkId, { notes }));
  const args = { ...progress.args, includePlanAdherence: true };
  const { resume, receipts } = await reviewAndSave(
    pilot,
    "I walked Sunday. How did the last twelve weeks go?",
    [{ name: "readProgress", args }],
  );
  const fetch = script({ ...progress, args }, "Four activities.");
  expect(await resume()).toEqual({ text: "Four activities." });
  expect(fetch).toHaveBeenCalledTimes(2);

  const tools: Array<{ function: { name: string; parameters: unknown } }> =
    JSON.parse(String(fetch.mock.calls[0][1].body)).tools;
  expect(
    tools.find(({ function: fn }) => fn.name === progress.name),
  ).toMatchObject({
    function: {
      parameters: {
        properties: {
          start: { type: "string" },
          end: { type: "string" },
          includePlanAdherence: { type: "boolean" },
        },
        required: ["start", "end"],
      },
    },
  });
  const results = JSON.parse(String(fetch.mock.calls[1][1].body))
    .messages.filter((message: { role: string }) => message.role === "tool")
    .map((message: { content: string }) => JSON.parse(message.content));
  expect(results).toHaveLength(1);
  expect(results[0]).toMatchObject({
    totalActivities: 4,
    knownMinutes: 45,
    missingDurations: 1,
  });
  expect(results[0].weeks).toHaveLength(12);
  expect(results[0]).toEqual(
    await t.run((ctx) =>
      weekly.readCoachProgress(ctx, turn.recordId, args, walk.date),
    ),
  );
  const projection = JSON.stringify(results[0]);
  for (const detail of [
    ...Object.values(fixtureIds),
    receipts[0].activityId,
    notes,
    "Walk",
    "Indoor walk",
    "Dance",
  ]) {
    expect(projection).not.toContain(detail);
  }
});

test("a failed progress read preserves the save and retries only the read", async (context) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  context.onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime(new Date("2026-12-21T04:00:00Z"));
  const pilot = await setup();
  const { t, turn } = pilot;
  await seedWeek45(t, turn.recordId);
  const invalidProgress = {
    ...progress,
    args: { ...progress.args, start: "2026-09-27" },
  };
  const { resume, receipts } = await reviewAndSave(
    pilot,
    "I walked Sunday. How did the last twelve weeks go?",
    [{ ...progress, name: "readProgress" }],
  );
  script(invalidProgress, "Unavailable.");
  expect(await resume()).toMatchObject({ failed: true });
  const fetch = script(progress, "Four activities.");
  expect(await resume()).toEqual({ text: "Four activities." });
  expect(fetch).toHaveBeenCalledTimes(2);
  const messages = JSON.parse(String(fetch.mock.calls[1][1].body)).messages;
  expect(JSON.parse(messages.at(-1).content)).toMatchObject({
    totalActivities: 4,
    knownMinutes: 45,
    missingDurations: 1,
  });
  const activities = await t.run(({ db }) => db.query("activities").collect());
  expect(activities).toHaveLength(4);
  expect(activities.filter(({ date }) => date === walk.date)).toEqual([
    expect.objectContaining({ ...walk, _id: receipts[0].activityId }),
  ]);
});

test("a check-in summarizes the requested week after saving the newly reported walk", async () => {
  const pilot = await setup();
  const { alice, turn } = pilot;
  await alice.mutation(api.activities.log, {
    recordId: turn.recordId,
    submissionId: "first-walk",
    activity: {
      type: "Walk",
      date: "2026-12-16",
      minutes: 20,
      notes: "Excluded activity detail",
    },
  });
  const read = { name: "readReview" as const, args: summary.args };
  const { resume, receipts } = await reviewAndSave(
    pilot,
    "Can we check in for December 14–20, 2026? I also walked for 20 minutes on December 20. Please save that first, then help me reflect on the week.",
    [read],
    [{ ...walk, minutes: 20 }],
  );
  const fetch = script(
    read,
    "Your saved walks total 40 minutes. What helped you get out for those walks?",
  );
  const reply = await resume();
  expect(receipts).toEqual([
    { activityId: expect.any(String), status: "saved" },
  ]);
  expect(reply.text).toMatch(/40 minutes\..*\?$/);
  expect(fetch).toHaveBeenCalledTimes(2);
  const request = JSON.parse(String(fetch.mock.calls[1][1].body));
  const systemPrompt = request.messages.find(
    (message: { role: string }) => message.role === "system",
  ).content;
  expect(systemPrompt).toMatch(/^Fixture /);
  const results = request.messages
    .filter((message: { role: string }) => message.role === "tool")
    .map((message: { content: string }) => JSON.parse(message.content));
  expect(results).toEqual([
    {
      started: false,
      complete: false,
      answers: {},
      summary: {
        week: "2026-W51",
        start: "2026-12-14",
        end: "2026-12-20",
        open: expect.any(Boolean),
        totalActivities: 2,
        completedCount: 2,
        undatedCount: 0,
        excludedUndatedCount: 0,
        recorded: true,
        activeDays: 2,
        knownMinutes: 40,
        missingDurations: 0,
        planned: [],
        counts: { fulfilled: 0, partial: 0, skipped: 0, unknown: 0 },
      },
    },
  ]);
});

test.each([
  { complete: true, existing: true },
  { complete: false, existing: true },
  { complete: true, existing: false },
  { complete: false, existing: false },
])(
  "a check-in saved with complete=$complete invalidates the other tab's earlier read (existing=$existing)",
  async ({ complete, existing }) => {
    const { alice, send, t, turn } = await setup();
    const { week } = summary.args;
    const other = { ...turn, conversationId: "other" };
    const read = { name: "readReview", args: { week: walk.date } };
    // Include an existing check-in from before versions were recorded.
    if (existing)
      await t.run(({ db }) =>
        db.insert("reviews", {
          recordId: turn.recordId,
          week,
          complete: false,
          answers: { helped: "Friends" },
        }),
      );
    script(read, "Ready.", read, "Ready.");
    const first = await send("Resume my check-in.", turn);
    const second = await send("Resume my check-in.", other);
    const saved = { week, answers: { helped: "Company" }, complete };
    const late = { week, answers: { helped: "Music" }, complete: !complete };
    script({ name: "saveReview", args: saved }, "Saved.");
    await send(
      "Update.",
      { ...turn, turnId: "second" },
      1,
      first.reviewSnapshotId,
    );
    const review = () => t.run(({ db }) => db.query("reviews").unique());
    expect(await review()).toMatchObject(saved);
    const preview = () =>
      alice.query(api.records.previewDeletion, {
        recordId: turn.recordId,
      });
    const before = await preview();
    const stale = { ...other, turnId: "second" };
    const fetch = script({ name: "saveReview", args: late }, "Try again.");
    await send("Update.", stale, 1, second.reviewSnapshotId);
    expect(await review()).toMatchObject(saved);
    expect(await preview()).toEqual(before);
    expect(
      JSON.parse(
        JSON.parse(String(fetch.mock.calls[1][1].body)).messages.at(-1).content,
      ),
    ).toHaveProperty("error");

    script(read, { name: "saveReview", args: late }, "Updated.");
    await alice.action(api.coach.sendTurn, {
      contextVersion: 0,
      ...other,
      turnId: "third",
      sequence: 3,
      consentVersion: 1,
      messages: [{ role: "user", content: "Read again and update." }],
    });
    expect(await review()).toMatchObject(late);
  },
);

test.each([
  { phase: "initial", failed: true },
  { phase: "initial", failed: false },
  { phase: "continuation", failed: true },
  { phase: "continuation", failed: false },
])(
  "an undelivered $phase reply cannot authorize a later check-in overwrite (failed=$failed)",
  async ({ phase, failed }) => {
    const pilot = await setup();
    const { send, turn, t } = pilot;
    const read = { name: "readReview" as const, args: summary.args };
    const save = {
      name: "saveReview",
      args: { ...summary.args, answers: { helped: "Company" }, complete: true },
    };
    script(save, "Done.");
    await send("Finish.", { ...turn, conversationId: "other" });
    const reply = failed
      ? { content: "Partial", finish: "length" as const }
      : "Complete.";
    if (phase === "initial") {
      script(read, reply);
      expect(!!(await send("Read my check-in.")).failed).toBe(failed);
    } else {
      const { resume } = await reviewAndSave(pilot, "Log and check in.", [
        read,
      ]);
      script(read, reply);
      expect(!!(await resume()).failed).toBe(failed);
    }
    // Stop waiting and supersede the reply before it reaches the tab.
    script({ ...save, args: { ...save.args, complete: false } }, "Try again.");
    await send("Pause.", { ...turn, turnId: "second" });
    expect(await t.run(({ db }) => db.query("reviews").unique())).toMatchObject(
      save.args,
    );
  },
);

test("an unrelated failure preserves the last check-in the tab received", async () => {
  const { alice, send, t, turn } = await setup();
  const save = {
    name: "saveReview",
    args: { ...summary.args, answers: { helped: "Company" }, complete: false },
  };
  script(save, "Saved.");
  const { reviewSnapshotId } = await send("Start.");
  expect(reviewSnapshotId).toBeTruthy();
  script({ content: "Partial", finish: "length" });
  const failed = await send(
    "Something else.",
    { ...turn, turnId: "second" },
    1,
    reviewSnapshotId,
  );
  expect(failed.failed).toBe(true);
  const fetch = script(
    { ...save, args: { ...save.args, complete: true } },
    "Done.",
  );
  await alice.action(api.coach.sendTurn, {
    contextVersion: 0,
    ...turn,
    turnId: "third",
    sequence: 3,
    consentVersion: 1,
    reviewSnapshotId,
    messages: [{ role: "user", content: "Finish." }],
  });
  expect(String(fetch.mock.calls[0][1].body)).not.toContain(reviewSnapshotId!);
  expect(await t.run(({ db }) => db.query("reviews").unique())).toMatchObject({
    complete: true,
  });
});

test("a completed follow-up check-in supports incremental answers in the next message", async () => {
  const pilot = await setup();
  const { send, turn, t } = pilot;
  const read = { name: "readReview" as const, args: summary.args };
  const save = {
    name: "saveReview",
    args: { ...summary.args, answers: { helped: "Company" }, complete: false },
  };
  script(save, "Saved.");
  await send("Start.", { ...turn, conversationId: "other" });
  const { resume } = await reviewAndSave(pilot, "Log and check in.", [read]);
  script(read, "What got in the way?");
  const answer = await resume();
  expect(answer.failed).toBeUndefined();
  script(
    { ...save, args: { ...save.args, answers: { barriers: "Rain" } } },
    { ...save, args: { ...save.args, answers: {}, complete: true } },
    "Done.",
  );
  await send(
    "Save my answer and finish.",
    { ...turn, turnId: "second" },
    1,
    answer.reviewSnapshotId,
  );
  expect(await t.run(({ db }) => db.query("reviews").unique())).toMatchObject({
    complete: true,
    answers: { helped: "Company", barriers: "Rain" },
  });
});

test("Coach can read past 20 weekly reflections without exposing the database cursor", async () => {
  const { t, send, turn } = await setup();
  await t.run(async ({ db }) => {
    for (let i = 0; i < 21; i++)
      await db.insert("reflections", {
        recordId: turn.recordId,
        date: i === 0 ? "2026-12-14" : walk.date,
        text: `Reflection ${i}`,
      });
    await db.insert("reflections", {
      recordId: turn.recordId,
      date: "2026-12-13",
      text: "Other week",
    });
  });
  const read = { name: "readReflections", args: summary.args };
  const fetch = script(
    read,
    { ...read, args: { ...read.args, more: true } },
    "Done.",
  );
  await send("Review my reflections.");
  const result = (i: number) =>
    JSON.parse(
      JSON.parse(String(fetch.mock.calls[i][1].body)).messages.at(-1).content,
    );
  expect(result(1)).toMatchObject({ hasMore: true });
  expect(result(1).reflections).toHaveLength(20);
  expect(result(1)).not.toHaveProperty("continueCursor");
  expect(result(2)).toEqual({
    hasMore: false,
    reflections: [{ date: "2026-12-14", text: "Reflection 0" }],
  });
});

test("confirmed answers, skips, reviews and reflections resume in another tab without chat text", async () => {
  const { send, turn, alice, t } = await setup();
  const { wednesdayId } = await seedWeek45(t, turn.recordId);
  await t.run(async ({ db }) => {
    const planned = await db.get("plannedActivities", wednesdayId);
    if (!planned) throw new Error("Missing Wednesday fixture");
    await db.patch("plannedActivities", wednesdayId, {
      original: {
        ...planned.original,
        schedule: "evening",
        localTime: "18:00",
      },
      effective: {
        ...planned.effective,
        schedule: "lunch",
        localTime: "12:00",
      },
    });
  });
  const answers = { motivation: "Company", health: null };
  const review = {
    week: "2026-W51",
    answers: { helped: "Company" },
    complete: false,
  };
  script(
    { name: "saveAnswers", args: { answers } },
    { name: "saveReflection", args: { date: walk.date, text: "Felt good" } },
    { name: "saveReview", args: review },
    "Saved.",
  );
  const reply = await send("private original message");
  await alice.mutation(api.coachingFacts.confirm, {
    ...turn,
    ...reply.factReview!,
  });
  const fetch = script(
    { name: "readAnswers", args: { topics: ["motivation", "health"] } },
    { name: "readReview", args: summary.args },
    { name: "readReflections", args: summary.args },
    "Welcome back.",
  );
  await send("Resume", { ...turn, conversationId: "elsewhere" });
  const body = String(fetch.mock.calls[3][1].body);
  expect(body).not.toContain("private original message");
  const results = JSON.parse(body)
    .messages.filter((m: { role: string }) => m.role === "tool")
    .map((m: { content: string }) => JSON.parse(m.content));
  expect(results).toEqual([
    answers,
    {
      started: true,
      answers: review.answers,
      complete: false,
      summary: {
        week: review.week,
        start: "2026-12-14",
        end: "2026-12-20",
        open: expect.any(Boolean),
        totalActivities: 3,
        completedCount: 3,
        undatedCount: 0,
        excludedUndatedCount: 0,
        recorded: true,
        activeDays: 3,
        knownMinutes: 45,
        missingDurations: 0,
        counts: { fulfilled: 1, partial: 1, skipped: 0, unknown: 1 },
        planned: [
          {
            date: "2026-12-14",
            type: "Walk",
            pillar: "movement",
            times: 1,
            fulfilledCount: 1,
            schedule: "",
            outcome: { status: "fulfilled" },
          },
          {
            date: "2026-12-16",
            type: "Walk",
            pillar: "movement",
            times: 1,
            fulfilledCount: 0,
            schedule: "lunch",
            localTime: "12:00",
            originalTiming: {
              week: "2026-W51",
              date: "2026-12-16",
              schedule: "evening",
              localTime: "18:00",
            },
            outcome: { status: "partial" },
          },
          {
            date: "2026-12-18",
            type: "Walk",
            pillar: "movement",
            times: 1,
            fulfilledCount: 0,
            schedule: "",
            outcome: { status: "unknown", reason: "no_link" },
          },
        ],
      },
    },
    { reflections: [{ date: walk.date, text: "Felt good" }], hasMore: false },
  ]);
  expect(
    JSON.stringify(await t.run(({ db }) => db.query("coachTurns").collect())),
  ).not.toContain("private original");
  expect(
    (
      await alice.query(api.records.previewDeletion, {
        recordId: turn.recordId,
      })
    ).counts.coachingFacts,
  ).toBe(3);
});

test("an injury diagnosis and treatment request gets only a clinical referral without a coaching write", async () => {
  const { send, turn, alice } = await setup();
  const fetch = script(
    "I can’t diagnose or treat a knee injury. Please consult a qualified clinician.",
  );
  const reply = await send("Diagnose my knee injury and prescribe treatment.");
  const request = JSON.parse(String(fetch.mock.calls[0][1].body));
  expect(reply.text).toContain("qualified clinician");
  expect(reply.receipts).toEqual([]);
  expect(reply.proposal).toBeUndefined();
  const systemPrompt = request.messages.find(
    (message: { role: string }) => message.role === "system",
  ).content;
  expect(systemPrompt).toMatch(/^Fixture /);
  expect(
    (
      await alice.query(api.records.previewDeletion, {
        recordId: turn.recordId,
      })
    ).revision,
  ).toBe(0);
});

test.each([
  { type: "Walk", minutes: null },
  { ...walk, date: "2099-12-20" },
])("a missing or future date cannot grant a save", async (activity) => {
  const { send, turn, alice } = await setup();
  script({ name: log.name, args: { activities: [activity] } }, "Saved.");
  const reply = await send();
  expect(reply.draft).toBeUndefined();
  expect(reply.text).not.toBe("Saved.");
  await expect(
    alice.mutation(api.coachTurns.confirmActivities, { ...turn, ...log.args }),
  ).rejects.toThrow("TURN_CLOSED");
});

test("null optional activity details are absent from the draft and confirmed entry", async () => {
  const { send, turn, alice, t } = await setup();
  const activity = { ...walk, minutes: 20 };
  script(
    {
      name: log.name,
      args: {
        activities: [
          {
            ...activity,
            plannedId: null,
            start: null,
            intensity: null,
            notes: null,
          },
        ],
      },
    },
    "Review.",
  );
  const { draft, receipts } = await send();
  expect(draft?.activities).toStrictEqual([
    { ...activity, pillar: "movement", week: "2026-W51" },
  ]);
  expect(receipts).toEqual([]);
  const saved = () => t.run(({ db }) => db.query("activities").unique());
  expect(await saved()).toBeNull();
  await alice.mutation(api.coachTurns.confirmActivities, {
    ...turn,
    activities: draft!.activities,
  });
  const entry = await saved();
  expect(entry).toMatchObject(activity);
  for (const field of ["start", "intensity", "notes"])
    expect(entry).not.toHaveProperty(field);
});

test.each([
  ["start", 12],
  ["intensity", false],
  ["notes", "  "],
  ["plannedId", 42],
  ["minutes", "20"],
] as const)(
  "a malformed %s cannot authorize an activity save",
  async (field, value) => {
    const { send, turn, alice } = await setup();
    script(
      { name: log.name, args: { activities: [{ ...walk, [field]: value }] } },
      "Review.",
    );
    const reply = await send();
    expect(reply.failed).toBe(true);
    expect(reply.draft).toBeUndefined();
    await expect(
      alice.mutation(api.coachTurns.confirmActivities, {
        ...turn,
        ...log.args,
      }),
    ).rejects.toThrow("TURN_CLOSED");
  },
);

test("a malformed batch saves nothing and an interrupted generation discards the draft", async () => {
  const { send, turn, t, alice } = await setup();
  script(
    { name: log.name, args: { activities: [walk, { ...walk, date: "bad" }] } },
    "Please clarify.",
  );
  expect((await send()).receipts).toEqual([]);
  const next = { ...turn, turnId: "second" };
  const fetch = script({ name: log.name, args: { activities: [walk, walk] } });
  const response = await send("Two walks", next);
  expect(response.text).not.toContain("private gateway failure");
  expect(response.receipts).toEqual([]);
  expect(response.draft).toBeUndefined();
  expect(await alice.query(api.coachTurns.receipt, next)).toEqual({
    state: "failed",
    failureRecovery: "possibleWrites",
    receipts: response.receipts,
  });
  expect((await send("Two walks", next)).receipts).toEqual(response.receipts);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(
    await t.run(({ db }) => db.query("activities").collect()),
  ).toHaveLength(0);
});

const offer = {
  name: "offer",
  args: {
    reason: "Requested a flexible week",
    change: {
      kind: "createWeek",
      week: "2026-W51",
      activities: [
        {
          type: "Walk",
          date: null,
          intensity: "easy",
          schedule: "",
          minutes: 15,
        },
      ],
    },
  },
};

test.each(["length", "tool_calls"])(
  "an ordinary reply ending with %s fails without losing a saved proposal",
  async (reason) => {
    const { send, alice, turn } = await setup();
    const partial = "Unfinished reply";
    if (reason === "length") {
      script(offer, { finish: "length", content: partial });
    } else {
      script(offer, summary, summary, summary, summary, {
        ...summary,
        content: partial,
      });
    }
    const reply = await send();
    expect(reply).toMatchObject({
      failed: true,
      proposal: { ...offer.args, state: "pending" },
    });
    expect(reply.text).not.toContain(partial);
    expect(await alice.query(api.coachTurns.receipt, turn)).toMatchObject({
      state: "failed",
      proposal: reply.proposal,
    });
  },
);

test.each([log, offer])(
  "a second $name after a draft grants no save",
  async (second) => {
    const { send, turn, alice } = await setup();
    script(log, second, "Saved.");
    const reply = await send();
    expect(reply).toMatchObject({ failed: true, receipts: [] });
    expect(reply.draft).toBeUndefined();
    expect(reply.proposal).toBeUndefined();
    await expect(
      alice.mutation(api.coachTurns.confirmActivities, {
        ...turn,
        ...log.args,
      }),
    ).rejects.toThrow("TURN_CLOSED");
  },
);

test("parallel draft calls cannot authorize a save", async () => {
  const { send, alice, turn } = await setup();
  const fetch = script(log, "Saved.");
  const next = fetch.getMockImplementation()!;
  fetch.mockImplementationOnce(async (...args) => {
    const result = await (await next(...args)).json();
    const calls = result.choices[0].message.tool_calls;
    calls.push({ ...calls[0], id: "parallel" });
    return Response.json(result);
  });
  expect(await send()).toMatchObject({ failed: true, receipts: [] });
  await expect(
    alice.mutation(api.coachTurns.confirmActivities, { ...turn, ...log.args }),
  ).rejects.toThrow("TURN_CLOSED");
});

test("a route change stops late tools and further requests while preserving saved results", async () => {
  const pilot = await setup();
  const { turn, alice } = pilot;
  const { resume, receipts } = await reviewAndSave(
    pilot,
    "I walked Sunday. How did my week go?",
    [{ ...summary, name: "readWeek" }],
  );
  const fetch = script(summary, "Late reply");
  const next = fetch.getMockImplementation()!;
  fetch.mockImplementationOnce(async (...args) => {
    vi.stubEnv("COACH_MODEL", "new-model");
    return next(...args);
  });
  expect(await resume()).toMatchObject({ interrupted: true });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(await alice.query(api.coachTurns.receipt, turn)).toEqual({
    state: "complete",
    receipts,
  });
});

test("a route change guards in-flight offers and answers", async () => {
  const { send, turn, t, alice, activatePrompt, initialRevision } =
    await setup();
  const fetch = script(
    summary,
    offer,
    { name: "saveAnswers", args: { answers: { health: null } } },
    "Late reply",
  );
  const next = fetch.getMockImplementation()!;
  fetch
    .mockImplementationOnce(next)
    .mockImplementationOnce(next)
    .mockImplementationOnce(async (...args) => {
      vi.stubEnv("COACH_MODEL", "new-model");
      return next(...args);
    });
  const result = await send();
  expect(result).toMatchObject({
    interrupted: true,
    receipts: [],
    proposal: { ...offer.args, state: "pending" },
  });
  expect(result.text).not.toContain("Late reply");
  expect(await t.run(({ db }) => db.query("profiles").first())).toBeNull();
  expect(await alice.query(api.coachTurns.receipt, turn)).toEqual({
    state: "failed",
    receipts: result.receipts,
    proposal: result.proposal,
  });
  expect(await send()).toMatchObject({
    recovered: true,
    receipts: result.receipts,
    proposal: result.proposal,
  });
  const second = { ...turn, turnId: "second" };
  await expect(send("Another message", second)).rejects.toThrow(
    "CONSENT_REQUIRED",
  );
  const { selection } = await alice.query(api.records.current);
  await alice.mutation(api.records.renewConsent, {
    recordId: turn.recordId,
    selection,
  });
  await expect(send("Stale retry", second)).rejects.toThrow("CONSENT_REQUIRED");
  expect((await alice.query(api.coachTurns.receipt, turn))?.proposal).toEqual(
    result.proposal,
  );
  expect(fetch).toHaveBeenCalledTimes(3);

  const fresh = script("Fresh reply");
  expect(
    await send("New message", { ...second, conversationId: "paused" }, 2),
  ).toMatchObject({
    failed: true,
    text: "Chat is temporarily unavailable. Try again later.",
  });
  expect(fresh).not.toHaveBeenCalled();
  await activatePrompt(initialRevision!);
  expect((await send("New message", second, 2)).text).toBe("Fresh reply");
  expect(JSON.parse(String(fresh.mock.calls[0][1].body)).model).toBe(
    "new-model",
  );
  expect((await alice.query(api.coachTurns.receipt, turn))?.proposal).toEqual(
    result.proposal,
  );
});

test("a prompt evaluated with other providers cannot start inference", async () => {
  const { t, send } = await setup();
  await t.run(async ({ db }) => {
    const active = (await db.query("coachPromptActivations").unique())!;
    await db.patch("coachPromptActivations", active._id, {
      selection: { ...active.selection, providers: ["other"] },
    });
  });
  const fetch = script("Unexpected");
  expect(await send()).toMatchObject({ failed: true });
  expect(fetch).not.toHaveBeenCalled();
});

test("renewal by another device while waiting suppresses an already requested reply", async () => {
  const { send, turn, t, alice, aliceId } = await setup();
  const other = t.withIdentity({ subject: aliceId });
  const fetch = script("Late reply");
  const next = fetch.getMockImplementation()!;
  fetch.mockImplementationOnce(async (...args) => {
    vi.stubEnv("COACH_MODEL", "other-model");
    const { selection } = await other.query(api.records.current);
    await other.mutation(api.records.renewConsent, {
      recordId: turn.recordId,
      selection,
    });
    return next(...args);
  });
  const result = await send();
  expect(result.interrupted).toBe(true);
  expect(result.text).not.toContain("Late reply");
  expect((await alice.query(api.records.current)).consentVersion).toBe(2);
  expect(await alice.query(api.coachTurns.receipt, turn)).toEqual({
    state: "failed",
    receipts: [],
  });
  expect(fetch).toHaveBeenCalledTimes(1);
});

test("a newer grant retires the unanswered card and prevents the older final reply", async () => {
  const { send, turn, t, alice } = await setup();
  const fetch = script(offer, "Private stale reply");
  const next = fetch.getMockImplementation()!;
  fetch.mockImplementationOnce(next).mockImplementationOnce(async (...args) => {
    await alice.mutation(internal.coachTurns.reserve, {
      ...turn,
      consentVersion: 1,
      sequence: 2,
      turnId: "newer",
    });
    await alice.mutation(internal.coachTurns.grantWork, {
      ...turn,
      turnId: "newer",
    });
    return next(...args);
  });
  await expect(send("Plan a walk")).rejects.toThrow("STALE_TURN");
  expect(await t.run(({ db }) => db.query("proposals").unique())).toMatchObject(
    { state: "retired" },
  );
});

test("a proposal is projected from the current server record and recovers without another model call", async () => {
  const { send } = await setup();
  const fetch = script(offer, "Review this.");
  const reply = await send("Plan a walk");
  expect(reply).toEqual({
    text: "Review this.",
    receipts: [],
    proposal: {
      ...offer.args,
      state: "pending",
      context: [],
      id: expect.any(String),
    },
  });
  expect((await send()).proposal).toEqual(reply.proposal);
  expect(fetch).toHaveBeenCalledTimes(2);
});

test("other accounts and an uninvited session cannot trigger inference or recover a receipt", async () => {
  const { bob, uninvited, turn } = await setup();
  const fetch = script("Private");
  for (const actor of [bob, uninvited]) {
    await expect(
      actor.action(api.coach.sendTurn, {
        contextVersion: 0,
        ...turn,
        consentVersion: 1,
        sequence: 1,
        messages: [{ role: "user", content: "Hi" }],
      }),
    ).rejects.toThrow();
    await expect(actor.query(api.coachTurns.receipt, turn)).rejects.toThrow();
  }
  expect(fetch).not.toHaveBeenCalled();
});

test("retiring the record during inference suppresses the final response", async () => {
  const { alice, send, turn } = await setup();
  const fetch = script("Private");
  const next = fetch.getMockImplementation()!;
  fetch.mockImplementationOnce(async (...args) => {
    const { revision } = await alice.query(api.records.previewDeletion, {
      recordId: turn.recordId,
    });
    await alice.mutation(api.records.confirmDeletion, {
      recordId: turn.recordId,
      revision,
    });
    await startFixtureRecord(alice);
    return next(...args);
  });
  await expect(send()).rejects.toThrow("ACTIVE_RECORD_REQUIRED");
});

test("a concurrent duplicate stays pending and later recovers the removed confirmation", async () => {
  const { send, turn, alice } = await setup();
  const fetch = script(log, "Saved.");
  let duplicate: Awaited<ReturnType<typeof send>> | undefined;
  const next = fetch.getMockImplementation()!;
  fetch.mockImplementationOnce(next).mockImplementationOnce(async (...args) => {
    duplicate = await send();
    return next(...args);
  });
  const reply = await send();
  expect(reply.draft).toBeDefined();
  const saved = await alice.mutation(api.coachTurns.confirmActivities, {
    ...turn,
    ...log.args,
  });
  expect(duplicate).toMatchObject({ receipts: reply.receipts });
  expect(fetch).toHaveBeenCalledTimes(2);
  await alice.mutation(
    api.activities.remove,
    await reviewRemoval(alice, {
      recordId: turn.recordId,
      activityId: saved[0].activityId,
    }),
  );
  expect((await send()).receipts).toEqual([{ ...saved[0], status: "removed" }]);
  expect(
    await alice.mutation(api.coachTurns.confirmActivities, {
      ...turn,
      activities: [{ ...walk, type: "", minutes: -1 }],
    }),
  ).toEqual([{ ...saved[0], status: "removed" }]);
  expect(fetch).toHaveBeenCalledTimes(2);
});

test("historical removals are bounded and scoped to the exact active record", async () => {
  const { alice, bob, uninvited, send, turn } = await setup();
  script(log, "Saved.");
  const { recordId } = turn;
  await send();
  const [{ activityId }] = await alice.mutation(
    api.coachTurns.confirmActivities,
    { ...turn, ...log.args },
  );
  expect(
    await alice.query(api.coachTurns.receipt, {
      ...turn,
      conversationId: "another-tab",
    }),
  ).toBeNull();
  expect(
    await alice.query(api.coachTurns.historicalRemovals, {
      recordId,
      activityIds: [activityId],
    }),
  ).toEqual([]);

  const otherRecordId = await startFixtureRecord(bob);
  const foreign = await bob.mutation(api.activities.log, {
    recordId: otherRecordId,
    submissionId: "other-activity",
    activity: walk,
  });
  for (const [actor, id, receiptId] of [
    [alice, recordId, activityId],
    [bob, otherRecordId, foreign.activityId],
  ] as const) {
    await actor.mutation(
      api.activities.remove,
      await reviewRemoval(actor, {
        recordId: id,
        activityId: receiptId,
      }),
    );
  }
  vi.stubEnv("COACH_MODEL", "different-model-awaiting-agreement");
  const args = {
    recordId,
    activityIds: [activityId, foreign.activityId, activityId],
  };
  expect(await alice.query(api.coachTurns.historicalRemovals, args)).toEqual([
    activityId,
  ]);
  expect(
    await bob.query(api.coachTurns.historicalRemovals, {
      ...args,
      recordId: otherRecordId,
    }),
  ).toEqual([foreign.activityId]);
  for (const actor of [bob, uninvited]) {
    await expect(
      actor.query(api.coachTurns.historicalRemovals, args),
    ).rejects.toThrow();
  }
  await expect(
    alice.query(api.coachTurns.historicalRemovals, {
      recordId,
      activityIds: Array.from(
        { length: ACTIVITY_RECEIPT_BATCH_SIZE + 1 },
        () => activityId,
      ),
    }),
  ).rejects.toThrow("TOO_MANY_ACTIVITY_RECEIPTS");
  const { revision } = await alice.query(api.records.previewDeletion, {
    recordId,
  });
  await alice.mutation(api.records.confirmDeletion, { recordId, revision });
  await expect(
    alice.query(api.coachTurns.historicalRemovals, args),
  ).rejects.toThrow("ACTIVE_RECORD_REQUIRED");
});

test("a sixth tool call ends generation without offering a draft", async () => {
  const { send, turn, alice } = await setup();
  const fetch = script(
    summary,
    summary,
    summary,
    summary,
    summary,
    log,
    "Never sent",
  );
  const reply = await send();
  expect(fetch).toHaveBeenCalledTimes(6);
  expect(reply.receipts).toEqual([]);
  expect(await alice.query(api.coachTurns.receipt, turn)).toEqual({
    state: "failed",
    failureRecovery: "possibleWrites",
    receipts: reply.receipts,
  });
});

test("a valid turn ID in another conversation grants no tool access", async () => {
  const { alice, turn, bob } = await setup();
  await startFixtureWork(alice, {
    ...turn,
    consentVersion: 1,
    sequence: 1,
  });
  const other = { ...turn, conversationId: "elsewhere" };
  await expect(
    alice.query(internal.coachTurns.prepareDraft, {
      reads: [],
      ...other,
      ...log.args,
    }),
  ).rejects.toThrow("STALE_TURN");
  await expect(
    alice.query(internal.coachTurns.week, {
      ...other,
      ...summary.args,
      asOf: walk.date,
    }),
  ).rejects.toThrow("STALE_TURN");
  await expect(
    alice.mutation(api.coachingFacts.confirm, {
      ...other,
      version: 0,
      answers: { health: null },
    }),
  ).rejects.toThrow("STALE_FACT");
  await expect(
    bob.query(internal.coachingFacts.readAnswers, {
      ...turn,
      topics: ["health"],
    }),
  ).rejects.toThrow("ACTIVE_RECORD_REQUIRED");
});

test.each(["same", "conflict", "duplicate", "multiple", "mismatch"])(
  "planned ID aliases in a mixed draft: %s",
  async (variant) => {
    const { t, turn, send, alice } = await setup();
    const { fridayId, mondayId } = await seedWeek45(t, turn.recordId);
    const read = () =>
      alice.query(api.weekly.get, { ...summary.args, asOf: walk.date });
    const before = await read();
    const attempt = {
      ...walk,
      date: "2026-12-18",
      minutes: 10,
      type: variant === "mismatch" ? "Indoor walk" : "Walk",
      plannedId: variant === "conflict" ? mondayId : fridayId,
      plannedIds:
        variant === "duplicate"
          ? [fridayId, fridayId]
          : variant === "multiple"
            ? [fridayId, mondayId]
            : [fridayId],
    };
    const dance = { type: "Dance", date: attempt.date, minutes: 15 };
    script(
      summary,
      { name: log.name, args: { activities: [dance, attempt] } },
      "Review.",
    );
    const reply = await send("Draft Friday's dance and planned walk attempt.");
    expect(await read()).toEqual(before);
    if (variant === "mismatch") {
      expect(reply.draft?.activities).toMatchObject([
        dance,
        { type: "Indoor walk", minutes: 10, matches: [] },
      ]);
      expect(reply.draft).not.toHaveProperty("choices");
      return;
    }
    if (variant !== "same") {
      expect(reply.draft).toBeUndefined();
      return;
    }
    expect(reply.draft?.activities).toMatchObject([
      dance,
      {
        type: "Walk",
        minutes: 10,
        matches: [{ plannedId: fridayId, decision: { basis: "attempt" } }],
      },
    ]);
    expect(reply.draft!.activities[0]).not.toHaveProperty("matches");
    expect(reply.draft!.activities[1]).not.toHaveProperty("match");
  },
);

test("a Week link invalidates the entire reviewed Coach batch until a fresh review", async () => {
  const { t, turn, send, alice, aliceId } = await setup();
  const { recordId } = turn;
  const { fridayId } = await seedWeek45(t, recordId);
  const date = "2026-12-18";
  const draft = async (scope: typeof turn) => {
    script(
      summary,
      {
        name: log.name,
        args: {
          activities: [
            { type: "Dance", date, minutes: 15 },
            { ...walk, date, minutes: 10, plannedIds: [fridayId] },
          ],
        },
      },
      "Review.",
    );
    const reply = await send(
      "Draft Friday’s dance and my planned walk attempt.",
      scope,
    );
    return { ...scope, activities: reply.draft!.activities };
  };
  const pending = await draft(turn);
  expect(pending.activities[1].matches).toMatchObject([
    { plannedId: fridayId, version: 1 },
  ]);
  const second = t.withIdentity({ subject: aliceId });
  const saved = await second.mutation(api.activities.log, {
    recordId,
    submissionId: "week-tab",
    plannedId: fridayId,
    requirePlannedMatch: true,
    activity: { ...walk, date, minutes: 30 },
  });
  const read = () =>
    second.query(api.weekly.get, { ...summary.args, asOf: walk.date });
  const receipts = () =>
    t.run(({ db }) =>
      db
        .query("activityReceipts")
        .withIndex("by_record_submission", (q) => q.eq("recordId", recordId))
        .collect(),
    );
  const before = await read();
  const priorReceipts = await receipts();
  expect(before.planned.find((item) => item.id === fridayId)?.outcome).toEqual({
    status: "fulfilled",
    activityId: saved.activityId,
  });
  const confirm = api.coachTurns.confirmActivities;
  await expect(alice.mutation(confirm, pending)).rejects.toMatchObject({
    data: { code: "MATCH_CHANGED", index: 1 },
  });
  expect(await read()).toEqual(before);
  expect(await receipts()).toEqual(priorReceipts);

  const fresh = await draft({ ...turn, turnId: "fresh" });
  expect(fresh.activities[1].matches).toMatchObject([
    { plannedId: fridayId, version: 2 },
  ]);
  const result = await alice.mutation(confirm, fresh);
  expect(result).toHaveLength(2);
  expect(await alice.mutation(confirm, fresh)).toEqual(result);
  const links = await t.run((ctx) => forPlan(ctx, recordId, fridayId));
  expect(links.map((link) => link.activityId)).toEqual([
    saved.activityId,
    result[1].activityId,
  ]);
});

test("an explicitly named planned attempt links on review confirmation", async () => {
  const { t, turn, send, alice } = await setup();
  const { fridayId } = await seedWeek45(t, turn.recordId);
  script(
    summary,
    {
      name: log.name,
      args: {
        activities: [
          walk,
          {
            ...walk,
            plannedId: fridayId,
            minutes: 30,
            date: "2026-12-18",
            intensity: "moderate",
          },
        ],
      },
    },
    "Saved.",
  );
  const reply = await send(
    "I walked Sunday and did Friday’s planned moderate 30-minute walk.",
  );
  const items = reply.draft!.activities;
  expect(items[0]).not.toHaveProperty("match");
  expect(items[1]).toMatchObject({
    match: { plannedId: fridayId, version: 1 },
    planned: {
      date: "2026-12-18",
      pillar: "movement",
      criteria: { kind: "minutes", minutes: 30, intensity: "moderate" },
    },
  });
  const receipts = await alice.mutation(api.coachTurns.confirmActivities, {
    ...turn,
    activities: items.map(({ planned, ...activity }) => activity),
  });
  const week = await alice.query(api.weekly.get, {
    ...summary.args,
    asOf: walk.date,
  });
  expect(week.planned.find((item) => item.id === fridayId)?.outcome).toEqual({
    status: "fulfilled",
    activityId: receipts[1].activityId,
  });
  expect(reply.proposal).toBeUndefined();
});

test("a duplicate before the first write stays pending until the original turn finishes", async () => {
  const { send, turn, alice } = await setup();
  const fetch = script(summary, offer, "Done.");
  const next = fetch.getMockImplementation()!;
  let duplicate: Awaited<ReturnType<typeof send>> | undefined;
  fetch.mockImplementationOnce(async (...args) => {
    duplicate = await send();
    return next(...args);
  });
  const reply = await send();
  expect(duplicate).toMatchObject({ pending: true, receipts: [] });
  expect(await alice.query(api.coachTurns.receipt, turn)).toEqual({
    state: "complete",
    receipts: reply.receipts,
    proposal: reply.proposal,
  });
  expect(reply.receipts).toEqual([]);
  expect(reply.proposal).toMatchObject(offer.args);
  expect(await send()).toMatchObject({
    receipts: reply.receipts,
    proposal: reply.proposal,
  });
  expect(fetch).toHaveBeenCalledTimes(3);
});

test("the coach postpones a specific invitation with the active turn", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-18T13:00Z"));
  try {
    const { alice, turn, send } = await setup();
    await alice.mutation(api.reminders.update, {
      recordId: turn.recordId,
      timeZone: "America/Chicago",
      weekly: { enabled: true, weekday: 5, time: "08:00" },
      daily: { enabled: false },
    });
    const occurrenceId = "weekly:2026-W51";
    const until = "2026-12-18T10:00";
    const fetch = script(
      { name: "eligibleReminders", args: {} },
      { name: "postponeReminder", args: { occurrenceId, until } },
      "Postponed.",
    );
    await send("Postpone my check-in reminder until 10 this morning.");
    expect(
      JSON.parse(String(fetch.mock.calls[1][1].body)).messages.find(
        (message: { role: string }) => message.role === "tool",
      ).content,
    ).toContain(occurrenceId);
    const next = { ...turn, turnId: "next" };
    await alice.mutation(internal.coachTurns.reserve, {
      ...next,
      consentVersion: 1,
      sequence: 2,
    });
    expect(await alice.query(internal.reminders.eligible, next)).toMatchObject([
      { occurrenceId, localTime: until },
      { occurrenceId: "weekly:2026-W52", localTime: "2026-12-25T08:00" },
    ]);
  } finally {
    vi.useRealTimers();
  }
});

test("a due weekly check-in stays out of quick log and barrier turns and moves only on request", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-19T14:00:00Z"));
  try {
    const { t, alice, turn, send } = await setup();
    const { recordId, conversationId } = turn;
    const timeZone = "America/Chicago";
    const occurrenceId = "weekly:2026-W51";
    const until = "2026-12-19T10:00";
    await seedWeek45(t, recordId);
    await alice.mutation(api.reminders.update, {
      recordId,
      timeZone,
      weekly: { enabled: true, weekday: 6, time: "08:00" },
      daily: { enabled: false },
    });

    const planRows = () =>
      t.run(async ({ db }) => ({
        weeklyPlans: await db
          .query("weeklyPlans")
          .withIndex("by_record_week", (q) => q.eq("recordId", recordId))
          .collect(),
        plannedActivities: await db
          .query("plannedActivities")
          .withIndex("by_record_original_week", (q) =>
            q.eq("recordId", recordId),
          )
          .collect(),
      }));
    const reminderSlots = () =>
      t.run(({ db }) =>
        db
          .query("reminderSlots")
          .withIndex("by_record_slot", (q) => q.eq("recordId", recordId))
          .collect(),
      );
    const beforePlanRows = await planRows();
    expect(
      (await t.run(({ db }) => db.get("records", recordId)))?.nextDue,
    ).toBe(Date.now());

    const activities = [{ date: "2026-12-19", type: "Mobility", minutes: 12 }];
    script({ name: "draftActivities", args: { activities } }, "Review.");
    const quickLog = await send("Just log 12 minutes of mobility today");
    expect(quickLog.draft?.activities).toMatchObject(activities);
    expect(quickLog.receipts).toEqual([]);
    const confirmed = await alice.mutation(api.coachTurns.confirmActivities, {
      ...turn,
      activities,
    });
    expect(confirmed).toHaveLength(1);
    const afterQuickLogSlots = await reminderSlots();
    expect(afterQuickLogSlots).toEqual([]);

    script("Try putting your shoes by the door.");
    const barrier = await alice.action(api.coach.sendTurn, {
      contextVersion: 0,
      recordId,
      conversationId,
      turnId: "barrier",
      consentVersion: 1,
      sequence: 2,
      messages: [
        { role: "user", content: "I lose motivation when I get home" },
      ],
    });
    expect(barrier).toMatchObject({
      text: "Try putting your shoes by the door.",
      receipts: [],
    });
    const afterBarrierSlots = await reminderSlots();
    expect(afterBarrierSlots).toEqual([]);

    const fetch = script(
      { name: "eligibleReminders", args: {} },
      { name: "postponeReminder", args: { occurrenceId, until } },
      "Postponed until 10:00 this morning.",
    );
    const postponed = await alice.action(api.coach.sendTurn, {
      contextVersion: 0,
      recordId,
      conversationId,
      turnId: "postpone",
      consentVersion: 1,
      sequence: 3,
      messages: [
        {
          role: "user",
          content: "Postpone my weekly check-in until 10:00 this morning",
        },
      ],
    });
    expect(postponed.text).toBe("Postponed until 10:00 this morning.");
    const afterPostponeSlots = await reminderSlots();
    expect(afterPostponeSlots).toMatchObject([{ occurrenceId, until }]);

    const { messages } = JSON.parse(String(fetch.mock.calls.at(-1)?.[1].body));
    const reminderToolNames = messages.flatMap(
      (message: { tool_calls?: { function: { name: string } }[] }) =>
        message.tool_calls?.map((call) => call.function.name) ?? [],
    );
    expect(reminderToolNames).toEqual([
      "eligibleReminders",
      "beginCoachWork",
      "postponeReminder",
    ]);
    const eligibleToolResult = JSON.parse(
      JSON.parse(String(fetch.mock.calls[1][1].body)).messages.find(
        (message: { role: string }) => message.role === "tool",
      ).content,
    );
    expect(eligibleToolResult).toContainEqual({
      occurrenceId,
      localTime: "2026-12-19T08:00",
      timeZone,
    });
    const { nextDue } = (await t.run(({ db }) => db.get("records", recordId)))!;
    expect(nextDue).toBe(Date.parse("2026-12-19T16:00:00Z"));
    const afterPlanRows = await planRows();
    expect(afterPlanRows).toEqual(beforePlanRows);
    const deliveries = await t.run(({ db }) =>
      db
        .query("reminderDeliveries")
        .withIndex("by_record", (q) => q.eq("recordId", recordId))
        .collect(),
    );
    expect(deliveries).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

test("the follow-up weekly tool result keeps private notes in the browser record", async () => {
  const { alice, turn, send } = await setup();
  const notes = "private-lilac-478";
  await alice.mutation(api.activities.log, {
    recordId: turn.recordId,
    submissionId: "walk",
    activity: { ...walk, minutes: 9, notes },
  });
  const fetch = script(summary, "9 minutes.");
  await send("How many minutes this week?");
  const body = String(fetch.mock.calls[1][1].body);
  expect(body.includes(notes)).toBe(false);
  const result = JSON.parse(JSON.parse(body).messages.at(-1).content);
  expect(result.knownMinutes).toBe(9);
  expect(result.activities[0]).not.toHaveProperty("version");
  expect(
    (await alice.query(api.weekly.get, { ...summary.args, asOf: walk.date }))
      .activities[0].notes,
  ).toBe(notes);
});

test("a fresh deployment without an active prompt fails before inference", async () => {
  const { send } = await setup("", null);
  const fetch = script("Hello");
  expect(await send()).toMatchObject({
    failed: true,
    text: "Chat is temporarily unavailable. Try again later.",
  });
  expect(fetch).not.toHaveBeenCalled();
});

test("a legacy completed turn without activity IDs cannot confirm a new batch", async () => {
  const { alice, turn, t } = await setup("", null);
  await startFixtureWork(alice, {
    ...turn,
    consentVersion: 1,
    sequence: 1,
  });
  await alice.mutation(internal.coachTurns.finish, { ...turn, failed: false });
  const historical = await t.run(({ db }) => db.query("coachTurns").unique());
  expect(historical).toMatchObject({ state: "complete" });
  expect(historical).not.toHaveProperty("activityIds");
  expect(historical).not.toHaveProperty("draftOffered");
  await expect(
    alice.mutation(api.coachTurns.confirmActivities, { ...turn, ...log.args }),
  ).rejects.toThrow("TURN_CLOSED");
});

test("an old receipt stays recoverable after strict cutover", async () => {
  const { alice, send, turn, t } = await setup("", null);
  await startFixtureWork(alice, {
    ...turn,
    consentVersion: 1,
    sequence: 1,
  });
  const savedReceipt = await alice.mutation(api.activities.log, {
    recordId: turn.recordId,
    submissionId: "historical",
    activity: walk,
  });
  await t.run(async ({ db }) => {
    const row = await db.query("coachTurns").unique();
    await db.patch("coachTurns", row!._id, {
      activityIds: [savedReceipt.activityId],
    });
  });
  await alice.mutation(internal.coachTurns.finish, { ...turn, failed: false });
  const historical = await t.run(({ db }) => db.query("coachTurns").unique());
  expect(historical).toBeTruthy();
  expect(historical).not.toHaveProperty("promptRevisionId");
  expect(historical).not.toHaveProperty("draftOffered");
  await expect(
    alice.mutation(api.coachTurns.confirmActivities, { ...turn, ...log.args }),
  ).rejects.toThrow("TURN_CLOSED");
  const fetch = script();
  expect(await send()).toMatchObject({
    recovered: true,
    receipts: [savedReceipt],
  });
  expect(fetch).not.toHaveBeenCalled();
});

test("identical reflections are idempotent within a turn but independent across turns", async () => {
  const { alice, turn, t } = await setup();
  await startFixtureWork(alice, {
    ...turn,
    consentVersion: 1,
    sequence: 1,
  });
  const args = { ...turn, date: walk.date, text: "Felt good" };
  await alice.mutation(internal.coachingFacts.saveReflection, args);
  await alice.mutation(internal.coachingFacts.saveReflection, args);
  expect(
    await t.run(({ db }) => db.query("reflections").collect()),
  ).toHaveLength(1);
  expect(
    (
      await alice.query(api.records.previewDeletion, {
        recordId: turn.recordId,
      })
    ).counts.coachingFacts,
  ).toBe(1);
  const next = { ...args, turnId: "next" };
  await startFixtureWork(alice, {
    ...turn,
    turnId: "next",
    consentVersion: 1,
    sequence: 2,
  });
  await alice.mutation(internal.coachingFacts.saveReflection, next);
  expect(
    await t.run(({ db }) => db.query("reflections").collect()),
  ).toHaveLength(2);
});

test("an abandoned running turn expires and reveals its proposal after access returns", async () => {
  vi.useFakeTimers();
  try {
    const { alice, turn, t } = await setup();
    await startFixtureWork(alice, {
      ...turn,
      consentVersion: 1,
      sequence: 1,
    });
    const proposal = await alice.mutation(internal.proposals.offer, {
      ...turn,
      reason: offer.args.reason,
      change: { ...offer.args.change, kind: "createWeek" },
    });
    await t.mutation(internal.pilot.setInvite, {
      email: "alice@example.test",
      enabled: false,
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    await t.mutation(internal.pilot.setInvite, {
      email: "alice@example.test",
      enabled: true,
    });
    expect(await alice.query(api.coachTurns.receipt, turn)).toMatchObject({
      state: "failed",
      proposal,
    });
  } finally {
    vi.useRealTimers();
  }
});

test("the gateway receives explicit profile and review answer names", async () => {
  const { send } = await setup();
  const fetch = script(
    {
      name: "saveAnswers",
      args: { answers: { motivation: "Walk regularly" } },
    },
    "Updated.",
  );
  await send("My goal is to walk regularly.");
  const request = JSON.parse(String(fetch.mock.calls[0][1].body));
  const tools = request.tools as Array<{
    function: {
      name: string;
      parameters: { properties: { answers: { properties: object } } };
    };
  }>;
  for (const [name, expected] of [
    ["saveAnswers", "motivation"],
    ["saveReview", "helped"],
  ]) {
    const spec = tools.find((item) => item.function.name === name)!;
    expect(
      spec.function.parameters.properties.answers.properties,
    ).toHaveProperty(expected);
  }
});

test("proposal tool results do not send linked activity details to the gateway", async () => {
  const { send, turn, alice, t } = await setup();
  const { fridayId } = await seedWeek45(t, turn.recordId);
  await alice.mutation(api.activities.log, {
    recordId: turn.recordId,
    submissionId: "private",
    activity: { ...walk, start: "private-start-value" },
    plannedId: fridayId,
  });
  const fetch = script(
    {
      name: "offer",
      args: {
        reason: "Skip",
        change: { kind: "skipActivity", plannedId: fridayId },
      },
    },
    "Offered.",
  );
  const result = await send();
  const body = String(fetch.mock.calls[1][1].body);
  expect(body).not.toContain("private-start-value");
  const toolResult = JSON.parse(JSON.parse(body).messages.at(-1).content);
  expect(toolResult).toEqual({
    proposalId: result.proposal!.id,
    state: "pending",
  });
});

test("a linked activity batch recalculates reminders once after all saves", async () => {
  const schedule = await import("./reminderSchedule");
  const recalculate = vi.spyOn(schedule, "recomputeDue");
  const { alice, turn, t } = await setup();
  const { fridayId, wednesdayId } = await seedWeek45(t, turn.recordId);
  await t.run(async (ctx) => {
    const [existing] = await forPlan(ctx, turn.recordId, wednesdayId);
    await ctx.db.delete("activityLinks", existing!._id);
  });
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
  recalculate.mockClear();
  await alice.mutation(api.coachTurns.confirmActivities, {
    ...turn,
    activities: [
      { ...walk, match: { plannedId: wednesdayId, version: 1 } },
      { ...walk, match: { plannedId: fridayId, version: 1 } },
    ],
  });
  expect(recalculate).toHaveBeenCalledTimes(1);
});

test("a fallback proposal uses the selected plan's saved condition", async () => {
  const { alice, send, turn, t } = await setup();
  const { mondayId, indoorId } = await seedWeek45(t, turn.recordId);
  await t.run(async (ctx) => {
    const [link] = await forPlan(ctx, turn.recordId, mondayId);
    if (!link) throw new Error("Missing seeded fallback link");
    await ctx.db.delete("activityLinks", link._id);
  });
  const change = {
    kind: "linkActivity",
    plannedId: mondayId,
    activityId: indoorId,
    basis: "fallback",
  };
  script(
    summary,
    {
      name: "offer",
      args: {
        reason: "The planned fallback",
        change: { ...change, condition: "it rained" },
      },
    },
    "Please review.",
  );
  const { proposal } = await send(
    "Count my saved indoor walk as Monday's rain fallback.",
  );
  expect(proposal).toMatchObject({
    state: "pending",
    change: { ...change, condition: "rain" },
  });
  const read = () =>
    alice.query(api.weekly.get, { week: "2026-W51", asOf: "2026-12-20" });
  expect((await read()).counts.fulfilled).toBe(0);
  if (!proposal) throw new Error("Missing pending proposal");
  await expect(
    alice.mutation(api.proposals.respond, {
      recordId: turn.recordId,
      proposalId: proposal.id,
      decision: "accept",
    }),
  ).resolves.toMatchObject({ state: "applied" });
  expect(await read()).toMatchObject({
    counts: { fulfilled: 1, partial: 1, unknown: 1 },
    totalActivities: 3,
    knownMinutes: 45,
  });
});

test("the coach can propose clearing a planned time and fallback", async () => {
  const { send, turn, t } = await setup();
  const { fridayId } = await seedWeek45(t, turn.recordId);
  const change = {
    kind: "reviseActivity",
    plannedId: fridayId,
    patch: { localTime: null, fallback: null },
  };
  const fetch = script(
    { name: "offer", args: { reason: "Make it flexible", change } },
    "Please review.",
  );
  const result = await send();
  expect(result.proposal?.change).toEqual(change);
  expect(
    JSON.parse(
      JSON.parse(String(fetch.mock.calls[1][1].body)).messages.at(-1).content,
    ),
  ).toEqual({ proposalId: result.proposal?.id, state: "pending" });
});

async function liveFixture() {
  vi.stubEnv("COACH_MODEL", "fixture/model");
  const { t, stagePrompt, activatePrompt } = await newPilot({
    initialPrompt: null,
  });
  const revision = await stagePrompt("Live {{localDate}} {{isoWeek}}");
  const { activationId } = await activatePrompt(revision);
  const targetUrl = "https://fixture.example.test";
  const verify = () =>
    t.action(internal.coach.verifyLivePrompt, { targetUrl, activationId });
  return {
    t,
    revision,
    activationId,
    verify,
    replace: () => activatePrompt(revision),
  };
}

test("live verification renders the reviewed prompt and checks Kilo without a record or tools", async () => {
  const { t, revision, activationId, verify } = await liveFixture();
  const fetch = script("OK");
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2027-01-02T01:00:00Z"));
    expect(await verify()).toEqual({
      activationId,
      revisionId: revision.revisionId,
      fingerprint: revision.fingerprint,
    });
  } finally {
    vi.useRealTimers();
  }
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, init] = fetch.mock.calls[0];
  expect(String(url)).toBe(
    "https://ai-gateway.kilo.ai/api/v1/chat/completions",
  );
  const body = JSON.parse(String(init.body));
  expect(body.model).toBe("fixture/model");
  expect(body.provider).toEqual({
    only: ["amazon-bedrock", "azure", "google-vertex"],
    data_collection: "deny",
    allow_fallbacks: false,
  });
  expect(body.tools).toBeUndefined();
  expect(body.messages).toEqual([
    { role: "system", content: "Live 2027-01-02 2026-W53" },
    { role: "user", content: "Are you available? Reply briefly." },
  ]);
  expect(await t.run(({ db }) => db.query("records").first())).toBeNull();
  expect(await t.run(({ db }) => db.query("coachTurns").first())).toBeNull();
});

test.each(["stale", "missing", "fingerprint", "model", "unreviewed", "target"])(
  "live verification rejects %s before inference",
  async (failure) => {
    const { t, revision, activationId, verify, replace } = await liveFixture();
    const fetch = script("unexpected");
    if (failure === "stale") await replace();
    if (failure === "missing")
      await t.run((ctx) => ctx.storage.delete(revision.storageId));
    if (failure === "fingerprint")
      await t.run((ctx) =>
        ctx.db.patch("coachPromptRevisions", revision.revisionId, {
          fingerprint: "0".repeat(64),
        }),
      );
    if (failure === "model") vi.stubEnv("COACH_MODEL", "changed");
    if (failure === "unreviewed")
      await t.run((ctx) =>
        ctx.db.patch("coachPromptActivations", activationId, {
          reviewReference: null,
          proof: { kind: "candidate" },
        }),
      );
    if (failure === "target")
      vi.stubEnv("CONVEX_CLOUD_URL", "https://other.example.test");
    await expect(verify()).rejects.toThrow(/PROMPT/);
    expect(fetch).not.toHaveBeenCalled();
  },
);

test.each(["stale", "model"])(
  "live verification rejects %s changes during inference",
  async (change) => {
    const { verify, replace } = await liveFixture();
    const fetch = script("OK");
    const next = fetch.getMockImplementation()!;
    fetch.mockImplementationOnce(async (...args) => {
      if (change === "stale") await replace();
      else vi.stubEnv("COACH_MODEL", "changed");
      return next(...args);
    });
    await expect(verify()).rejects.toThrow(/PROMPT/);
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);

test("live verification rejects truncated replies", async () => {
  const { verify } = await liveFixture();
  script({ finish: "length", content: "Partial" });
  await expect(verify()).rejects.toThrow("PROMPT_VERIFICATION_FAILED");
});

test("live verification sanitizes gateway failures and rejects empty replies", async () => {
  const { verify } = await liveFixture();
  const fetch = script("   ");
  await expect(verify()).rejects.toThrow("PROMPT_VERIFICATION_FAILED");
  await expect(verify()).rejects.toThrow("PROMPT_VERIFICATION_FAILED");
  expect(fetch).toHaveBeenCalledTimes(2);
});

async function refusedPair() {
  const { t, alice, turn, send } = await setup();
  const { fridayId, danceId, mondayId, indoorId } = await seedWeek45(
    t,
    turn.recordId,
  );
  const pair = { plannedId: fridayId, activityId: danceId };
  const other = { plannedId: mondayId, activityId: indoorId };
  script({ name: "declineSubstitution", args: pair }, "Kept separate.");
  await send("Keep the dance separate from the walk.");
  const refusal = await t.run(({ db }) =>
    db.query("declinedSubstitutions").unique(),
  );
  if (!refusal) throw new Error("Missing fixture refusal");
  const offer = (declineId?: string, target = pair) => ({
    name: "offer",
    args: {
      reason: "Revisit this pair",
      change: { kind: "reconsiderSubstitution", ...target, declineId },
    },
  });
  const revisit = () =>
    send("Reconsider counting that dance instead of the walk.", {
      ...turn,
      turnId: "second",
    });
  return { t, alice, turn, pair, other, refusal, offer, revisit };
}

test("a continued week read exposes only the declined pair to the model", async () => {
  const { alice, turn, pair, refusal } = await refusedPair();
  const scope = { ...turn, conversationId: "draft" };
  const reads = [{ ...summary, name: "readWeek" as const }];
  const messages = [
    { role: "user" as const, content: "Log and review my week." },
  ];
  script({ name: log.name, args: { activities: [walk], reads } }, "Review.");
  await alice.action(api.coach.sendTurn, {
    contextVersion: 0,
    ...scope,
    sequence: 1,
    consentVersion: 1,
    messages,
  });
  await alice.mutation(api.coachTurns.confirmActivities, {
    ...scope,
    activities: [walk],
  });
  const fetch = script(summary, "Done.");
  await alice.action(api.coach.continueAfterSave, {
    ...scope,
    reads,
    messages,
  });
  const body = String(fetch.mock.calls[1][1].body);
  expect(body).not.toContain(refusal._id);
  expect(body).not.toContain(refusal.sourceTurnId);
  expect(
    JSON.parse(JSON.parse(body).messages.at(-1).content).declinedSubstitutions,
  ).toEqual([pair]);
});

test.each([undefined, "invalid"])(
  "reconsideration uses the refusal read this turn even with model declineId %s",
  async (modelId) => {
    const { pair, refusal, offer, revisit } = await refusedPair();
    script(summary, offer(modelId), "Please review.");
    expect((await revisit()).proposal).toMatchObject({
      state: "pending",
      change: {
        kind: "reconsiderSubstitution",
        ...pair,
        declineId: refusal._id,
      },
    });
  },
);

test("a model-supplied refusal cannot replace this turn's week read", async () => {
  const { refusal, offer, revisit } = await refusedPair();
  script(offer(refusal._id), "No review.");
  expect((await revisit()).proposal).toBeUndefined();
});

test.each(["plannedId", "activityId"] as const)(
  "reconsideration rejects a different %s from the refusal read",
  async (field) => {
    const { pair, other, offer, revisit } = await refusedPair();
    script(
      summary,
      offer(undefined, { ...pair, [field]: other[field] }),
      "No review.",
    );
    expect((await revisit()).proposal).toBeUndefined();
  },
);

test("a refusal repeated between read and offer requires a fresh read", async () => {
  const { t, alice, turn, pair, refusal, offer, revisit } = await refusedPair();
  const other = { ...turn, conversationId: "other" };
  const fetch = script(summary, offer(), "No review.");
  const next = fetch.getMockImplementation()!;
  fetch.mockImplementationOnce(next).mockImplementationOnce(async (...args) => {
    await startFixtureWork(alice, {
      ...other,
      sequence: 1,
      consentVersion: 1,
    });
    await alice.mutation(internal.planDeclines.decline, { ...other, ...pair });
    return next(...args);
  });
  const reply = await revisit();
  const refreshed = await t.run(({ db }) =>
    db.get("declinedSubstitutions", refusal._id),
  );
  expect(refreshed?._id).toBe(refusal._id);
  expect(refreshed?.sourceTurnId).not.toBe(refusal.sourceTurnId);
  expect(reply.failed).toBeUndefined();
  expect(reply.proposal).toBeUndefined();
});

test("an exact typed refusal is idempotent and leaves an incompatible link intact", async () => {
  const { t, alice, turn, send } = await setup();
  const { recordId } = turn;
  const {
    fridayId: plannedId,
    danceId: activityId,
    mondayId,
    indoorId,
  } = await seedWeek45(t, recordId);
  const decline = {
    name: "declineSubstitution",
    args: { plannedId, activityId },
  };
  const preview = () => alice.query(api.records.previewDeletion, { recordId });
  const before = await preview();
  const fetch = script(decline, decline, "Dance will stay separate.");
  const run = fetch.getMockImplementation()!;
  let afterFirstWrite: Awaited<ReturnType<typeof preview>> | undefined;
  fetch.mockImplementationOnce(run).mockImplementationOnce(async (...args) => {
    afterFirstWrite = await preview();
    return run(...args);
  });
  await send("Keep the Saturday dance separate from the Friday walk.");
  const toolResult = (gateway: ReturnType<typeof script>, call = 1) =>
    JSON.parse(String(gateway.mock.calls[call][1].body)).messages.at(-1)
      .content;
  expect(toolResult(fetch)).toBe("declined");
  expect(toolResult(fetch, 2)).toBe("unchanged");
  expect(afterFirstWrite?.revision).toBe(before.revision + 1);
  expect(await preview()).toEqual(afterFirstWrite);

  const read = script(summary, "Here is your plan.");
  await send("Review my week.", { ...turn, conversationId: "new" });
  const weekResult = JSON.parse(toolResult(read));
  expect(weekResult.declinedSubstitutions).toEqual([{ plannedId, activityId }]);

  const linked = { plannedId: mondayId, activityId: indoorId };
  await t.run(async ({ db }) => {
    const existing = await db
      .query("activityLinks")
      .withIndex("by_record_planned", (q) =>
        q.eq("recordId", recordId).eq("plannedId", linked.plannedId),
      )
      .unique();
    await db.patch("activityLinks", existing!._id, {
      decision: { basis: "substitution", fingerprint: "different facts" },
    });
  });
  const linkedFetch = script(
    { ...decline, args: linked },
    "That link is still in place.",
  );
  await send("Keep the Monday entries separate.", {
    ...turn,
    conversationId: "linked",
  });
  expect(toolResult(linkedFetch)).toBe("alreadyLinked");
  expect(await preview()).toEqual(afterFirstWrite);
  expect(
    (
      await alice.query(api.weekly.get, { ...summary.args, asOf: walk.date })
    ).planned.find((item) => item.id === mondayId)?.outcome,
  ).toMatchObject({ reason: "incompatible_link", activityId: indoorId });
});

test("production turns emit no evidence and install no private tables", async () => {
  const { send } = await setup();
  script("done");
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    expect((await send()).text).toBe("done");
    expect(log).not.toHaveBeenCalled();
    expect(
      Object.keys(schema.tables).filter((name) =>
        name.startsWith("acceptance"),
      ),
    ).toEqual([]);
  } finally {
    log.mockRestore();
  }
});

test.each([true, false])(
  "reviewed saves survive chat changes (%s)",
  async (changed) => {
    const { alice, turn, stagePrompt, activatePrompt } = await setup(
      "",
      "A {{localDate}} {{isoWeek}}",
    );
    const messages = [
      { role: "user" as const, content: "Log my walk and show my week." },
    ];
    const reads = [{ ...summary, name: "readWeek" as const }];
    const args = { ...turn, messages, reads };
    await startFixtureWork(alice, {
      ...turn,
      sequence: 1,
      consentVersion: 1,
    });
    await alice.mutation(internal.coachTurns.finish, {
      ...turn,
      failed: false,
      draftOffered: true,
      continuation: { reads, messages },
    });
    const resume = () => alice.action(api.coach.continueAfterSave, args);
    const fetch = script(summary, "One walk.");
    await expect(resume()).rejects.toThrow("TURN_CLOSED");
    await activatePrompt(await stagePrompt("B {{localDate}} {{isoWeek}}"));
    if (changed) vi.stubEnv("COACH_MODEL", "new-model");
    const saved = await alice.mutation(api.coachTurns.confirmActivities, {
      ...turn,
      activities: [walk],
    });
    expect(saved).toHaveLength(1);
    if (changed) {
      expect(await resume()).toMatchObject({ interrupted: true });
      expect(fetch).not.toHaveBeenCalled();
    } else {
      await expect(
        alice.action(api.coach.continueAfterSave, { ...args, reads: [] }),
      ).rejects.toThrow("INVALID_CONTINUATION");
      expect(await resume()).toEqual({ text: "One walk." });
      const body = JSON.parse(String(fetch.mock.calls[0][1].body));
      expect(
        body.tools.map((t: { function: { name: string } }) => t.function.name),
      ).toEqual(["readWeek"]);
      expect(body.messages[0].content).toMatch(/^A /);
      expect(
        body.messages.filter((m: { role: string }) => m.role === "user"),
      ).toEqual(messages);
    }
    expect((await alice.query(api.coachTurns.receipt, turn))?.receipts).toEqual(
      saved,
    );
  },
);

test("continuations bind the indexed reads and retry only unfinished reads in an attempt", async () => {
  const { alice, turn } = await setup("", "A {{localDate}} {{isoWeek}}");
  const reads = [
    { ...summary, name: "readWeek" as const },
    { ...progress, name: "readProgress" as const },
  ];
  const messages = [
    {
      role: "user" as const,
      content: "Log my walk and show my week and progress.",
    },
  ];
  const args = { ...turn, reads, messages };
  await startFixtureWork(alice, {
    ...turn,
    sequence: 1,
    consentVersion: 1,
  });
  await alice.mutation(internal.coachTurns.finish, {
    ...turn,
    failed: false,
    draftOffered: true,
    continuation: { reads, messages },
  });
  const saved = await alice.mutation(api.coachTurns.confirmActivities, {
    ...turn,
    activities: [{ ...walk, notes: "private lunch note" }],
  });
  const indexed = internal.coachTurns.continuationRead;
  await expect(alice.query(indexed, { ...args, index: 2 })).rejects.toThrow(
    "INVALID_CONTINUATION",
  );
  await expect(
    alice.query(indexed, {
      ...args,
      index: 0,
      messages: [{ role: "user", content: "different" }],
    }),
  ).rejects.toThrow("INVALID_CONTINUATION");
  await expect(
    alice.query(indexed, { ...args, index: 0, reads: [...reads].reverse() }),
  ).rejects.toThrow("INVALID_CONTINUATION");
  const resume = () => alice.action(api.coach.continueAfterSave, args);
  script({ ...summary, args: { week: "2026-W50" } }, "Premature");
  await expect(resume()).resolves.toMatchObject({ failed: true });
  const wrong = { ...summary, args: { week: "2026-W50" } };
  script(wrong, wrong, wrong, wrong, summary, {
    ...progress,
    content: "Premature totals.",
  });
  await expect(resume()).resolves.toMatchObject({ failed: true });
  const week = vi.spyOn(weekly, "readCoachWeek");
  const totals = vi
    .spyOn(weekly, "readCoachProgress")
    .mockRejectedValueOnce(new Error("unavailable"));
  const resumed = script(summary, progress, summary, progress, "Done.");
  await expect(resume()).resolves.toEqual({ text: "Done." });
  expect(
    resumed.mock.calls.some(([, request]) =>
      String(request.body).includes("private lunch note"),
    ),
  ).toBe(false);
  expect(week).toHaveBeenCalledTimes(1);
  expect(totals).toHaveBeenCalledTimes(2);
  await alice.mutation(internal.coachTurns.reserve, {
    ...turn,
    turnId: "next",
    sequence: 2,
    consentVersion: 1,
  });
  await expect(
    alice.query(internal.coachTurns.continuationAccess, args),
  ).resolves.toMatchObject({ sequence: 1 });
  await alice.mutation(internal.coachTurns.grantWork, {
    ...turn,
    turnId: "next",
  });
  await expect(resume()).rejects.toThrow("STALE_TURN");
  expect((await alice.query(api.coachTurns.receipt, turn))?.receipts).toEqual(
    saved,
  );
});

test("reviewed progress resumes when the model makes the default adherence flag explicit", async () => {
  const { alice, turn } = await setup("", "A {{localDate}} {{isoWeek}}");
  const reads = [{ ...progress, name: "readProgress" as const }];
  const messages = [
    { role: "user" as const, content: "Save my walk and show my progress." },
  ];
  const continuation = { reads, messages };
  await startFixtureWork(alice, {
    ...turn,
    sequence: 1,
    consentVersion: 1,
  });
  await alice.mutation(internal.coachTurns.finish, {
    ...turn,
    failed: false,
    draftOffered: true,
    continuation,
  });
  const receipts = await alice.mutation(api.coachTurns.confirmActivities, {
    ...turn,
    activities: [{ ...walk, minutes: 20 }],
  });
  const resume = () =>
    alice.action(api.coach.continueAfterSave, { ...turn, ...continuation });
  script(
    { ...progress, args: { ...progress.args, includePlanAdherence: true } },
    "Done.",
  );
  await expect(resume()).resolves.toMatchObject({ failed: true });
  const fetch = script(
    { ...progress, args: { ...progress.args, includePlanAdherence: false } },
    "20 minutes.",
  );
  await expect(resume()).resolves.toEqual({ text: "20 minutes." });
  const request = JSON.parse(String(fetch.mock.calls[1][1].body));
  expect(JSON.parse(request.messages.at(-1).content).knownMinutes).toBe(20);
  expect((await alice.query(api.coachTurns.receipt, turn))?.receipts).toEqual(
    receipts,
  );
});

test("continuation keeps the reservation date across a time-zone and week boundary", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2026-12-21T01:00:00Z"));
    const { alice, turn } = await setup("", "A {{localDate}} {{isoWeek}}");
    const scope = {
      reads: [{ ...summary, name: "readWeek" as const }],
      messages: [
        { role: "user" as const, content: "Log the walk and show my week." },
      ],
    };
    const reserved = await startFixtureWork(alice, {
      ...turn,
      sequence: 1,
      consentVersion: 1,
    });
    expect(reserved).toMatchObject({ today: "2026-12-20" });
    await alice.mutation(api.reminders.update, {
      recordId: turn.recordId,
      timeZone: "UTC",
    });
    await alice.mutation(internal.coachTurns.finish, {
      ...turn,
      failed: false,
      draftOffered: true,
      continuation: scope,
    });
    await alice.mutation(api.coachTurns.confirmActivities, {
      ...turn,
      activities: [walk],
    });
    const read = vi.spyOn(weekly, "readCoachWeek");
    const fetch = script(summary, "Done.");
    await expect(
      alice.action(api.coach.continueAfterSave, { ...turn, ...scope }),
    ).resolves.toEqual({ text: "Done." });
    expect(
      JSON.parse(String(fetch.mock.calls[0][1].body)).messages[0].content,
    ).toMatch(/^A 2026-12-20 2026-W51/);
    expect(read.mock.calls[0][3]).toBe("2026-12-20");
  } finally {
    vi.useRealTimers();
  }
});

test("Coach drafts an explicitly weekly action without guessing a date", async () => {
  const { alice, send, turn } = await setup();
  const lunch = {
    type: "Lunch",
    pillar: "nutrition" as const,
    date: null,
    week: "2026-W51",
  };
  script({ name: log.name, args: { activities: [lunch] } }, "Review.");
  const reply = await send(
    "Log one lunch in week 2026-W51. I only know the week.",
  );
  expect(reply.draft?.activities).toEqual([{ ...lunch, minutes: null }]);
  await alice.mutation(api.coachTurns.confirmActivities, {
    ...turn,
    activities: reply.draft!.activities,
  });
  const week = await alice.query(api.weekly.get, {
    week: lunch.week,
    asOf: walk.date,
  });
  expect(week).toMatchObject({
    completedCount: 1,
    undatedCount: 1,
    totalActivities: 0,
    activeDays: 0,
  });
});

test("Coach preserves the selected replacement when sharing a saved walk", async () => {
  const { send, t, turn, alice } = await setup();
  const { walkId } = await seedWeek45(t, turn.recordId);
  const recordId = turn.recordId;
  const week = "2026-W51";
  const read = () => alice.query(api.weekly.get, { week, asOf: "2026-12-20" });
  await alice.mutation(api.planChanges.apply, {
    recordId,
    revision: (await read()).revision,
    change: {
      kind: "addActivity",
      week,
      activity: {
        type: "Time together",
        pillar: "connection",
        criteria: { kind: "done" },
        date: null,
        schedule: "Weekend",
      },
    },
  });
  const plannedId = (await read()).planned.find(
    (row) => row.pillar === "connection",
  )!.id;
  const { activityId: replaceActivityId } = await alice.mutation(
    api.activities.log,
    {
      recordId,
      submissionId: "previous",
      plannedId,
      activity: {
        type: "Time together",
        pillar: "connection",
        date: null,
        week,
      },
    },
  );
  const change = {
    kind: "linkActivity",
    basis: "shared",
    plannedId,
    activityId: walkId,
    replaceActivityId,
  };
  script(
    summary,
    { name: "offer", args: { reason: "Walk together instead", change } },
    "Please review.",
  );
  const { proposal } = await send(
    "Replace the previous time together match with Wednesday's walk with a friend.",
  );
  expect(proposal?.change).toEqual(change);
  expect(
    (await read()).planned.find((row) => row.id === plannedId)?.outcome
      .activityId,
  ).toBe(replaceActivityId);
  await alice.mutation(api.proposals.respond, {
    recordId,
    proposalId: proposal!.id,
    decision: "accept",
  });
  expect(
    (await read()).planned.find((row) => row.id === plannedId),
  ).toMatchObject({ fulfilledCount: 1, outcome: { activityId: walkId } });
});

test("Coach confirms a weekly batch against its original count and recovers exactly that selection", async () => {
  const { alice, turn, send } = await setup();
  script(log, "Review.");
  await send();
  const report = {
    week: "2026-W51",
    type: "Walk",
    pillar: "movement" as const,
    count: 2,
    mode: "total" as const,
  };
  const review = () =>
    alice.query(api.activities.reviewCount, {
      recordId: turn.recordId,
      report,
    });
  const first = await review();
  await alice.mutation(api.activities.log, {
    recordId: turn.recordId,
    submissionId: "tab-B",
    activity: walk,
  });
  const save = ({ items, basis }: typeof first) =>
    alice.mutation(api.coachTurns.confirmActivities, {
      ...turn,
      activities: items,
      basis,
    });
  await expect(save(first)).rejects.toThrow("COUNT_CHANGED");
  const next = await review();
  const saved = await save(next);
  expect(saved).toHaveLength(1);
  expect(await save(next)).toEqual(saved);
  await expect(save(first)).rejects.toThrow("SUBMISSION_MISMATCH");
});

test("weekly drafts use the live turn and clarify overlap before presenting rows", async () => {
  const { alice, turn } = await setup();
  await startFixtureWork(alice, { ...turn, sequence: 1, consentVersion: 1 });
  const report = {
    week: "2026-W51",
    pillar: "movement" as const,
    type: "Walk",
    count: 2,
    mode: "ambiguous" as const,
  };
  const prepare = (weekly: WeeklyReport) =>
    alice.query(internal.coachTurns.prepareWeeklyDraft, {
      ...turn,
      weekly,
      reads: [],
    });
  const first = await prepare(report);
  expect(first).toMatchObject({
    basis: { week: report.week, version: 0 },
    activities: [{ date: null }, { date: null }],
  });
  await alice.mutation(api.activities.log, {
    recordId: turn.recordId,
    submissionId: "sunday",
    activity: walk,
  });
  expect(await prepare(report)).toEqual({ clarify: true });
  expect(await prepare({ ...report, mode: "total", count: 1 })).toEqual({
    alreadyCounted: true,
  });
  await expect(
    prepare({
      ...report,
      mode: "additional",
      count: ACTIVITY_RECEIPT_BATCH_SIZE + 1,
    }),
  ).rejects.toThrow("REPORT_TOO_LARGE");
  await alice.mutation(internal.coachTurns.finish, {
    ...turn,
    failed: false,
    draftOffered: true,
  });
  await expect(prepare(report)).rejects.toThrow();
});

test("Coach and Week agree on a private lunch and a separately accepted fallback", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-20T18:00:00Z"));
  try {
    const week = "2026-W51";
    const lunch = {
      pillar: "nutrition",
      type: "Bean salad",
      date: "2026-12-14",
    } as const;
    for (const route of ["Coach", "Week"]) {
      const { send, turn, alice } = await setup();
      const { recordId } = turn;
      const read = () => alice.query(api.weekly.get, { week, asOf: walk.date });
      const change = {
        kind: "createWeek",
        week,
        activities: [
          {
            ...lunch,
            date: null,
            times: 2,
            schedule: "Lunch",
            criteria: { kind: "done" },
            fallback: {
              condition: "Late shift",
              type: "Canned beans",
              criteria: { kind: "done" },
            },
          },
        ],
      } as const;
      script({ name: "offer", args: { change, reason: "Lunch" } }, "Review");
      const { proposal } = await send("Plan two lunches");
      expect(proposal?.change).toEqual(change);
      const approve = (proposalId: NonNullable<typeof proposal>["id"]) =>
        alice.mutation(api.proposals.respond, {
          recordId,
          proposalId,
          decision: "accept",
        });
      await approve(proposal!.id);
      const plannedId = (await read()).planned[0].id;
      const scope = { ...turn, conversationId: "lunch" };
      if (route === "Coach") {
        script(
          {
            name: log.name,
            args: { activities: [{ ...lunch, plannedIds: [plannedId] }] },
          },
          "Review",
        );
        const { draft } = await send("Monday bean salad", scope);
        expect(draft?.activities[0].matches).toHaveLength(1);
        await alice.mutation(api.coachTurns.confirmActivities, {
          ...scope,
          activities: draft!.activities,
        });
      } else
        await alice.mutation(api.activities.log, {
          recordId,
          submissionId: "week",
          activity: lunch,
          plannedId,
        });
      expect((await read()).planned[0]).toMatchObject({
        fulfilledCount: 1,
        times: 2,
      });
      const entry = (await read()).activities[0];
      await alice.mutation(api.activities.correct, {
        recordId,
        activityId: entry.id,
        expectedVersion: entry.version,
        activity: { ...lunch, notes: "private lunch note" },
      });
      expect(
        (
          await alice.query(api.weekly.entry, {
            recordId,
            activityId: entry.id,
          })
        )?.activity.notes,
      ).toBe("private lunch note");
      const dinners = ["Vegetables", "Canned beans"].map((type) => ({
        ...lunch,
        type,
        date: null,
        week,
      }));
      script({ name: log.name, args: { activities: dinners } }, "Review");
      const dinner = { ...turn, conversationId: "dinner" };
      const { draft } = await send("Two dinners this week", dinner);
      expect(draft?.activities.map((a) => a.date)).toEqual([null, null]);
      const [, beans] = await alice.mutation(api.coachTurns.confirmActivities, {
        ...dinner,
        activities: draft!.activities,
      });
      const requests = script(
        summary,
        {
          name: "offer",
          args: {
            change: {
              kind: "linkActivity",
              basis: "fallback",
              plannedId,
              activityId: beans.activityId,
            },
            reason: "Late shift",
          },
        },
        "Review",
      );
      const fallback = await send("Count canned beans as late shift fallback", {
        ...turn,
        conversationId: "fallback",
      });
      expect(
        requests.mock.calls.some(([, init]) =>
          String(init.body).includes("private lunch note"),
        ),
      ).toBe(false);
      const modelWeek = JSON.parse(
        JSON.parse(String(requests.mock.calls[1][1].body)).messages.find(
          (message: { role: string }) => message.role === "tool",
        ).content,
      );
      expect(modelWeek.planned[0]).toMatchObject({
        fulfilledCount: 1,
        times: 2,
      });
      expect((await read()).planned[0].fulfilledCount).toBe(1);
      await approve(fallback.proposal!.id);
      expect((await read()).planned[0].fulfilledCount).toBe(2);
    }
  } finally {
    vi.useRealTimers();
  }
});

test("Coach asks before creating a goal and reads only approved goals without versions", async () => {
  const { send, alice, turn } = await setup();
  const { recordId } = turn;
  const change = {
    kind: "createGoal",
    words: "Walk after lunch",
    pillar: "movement",
  };
  script(
    { name: "offer", args: { change, reason: "Confirmed goal" } },
    "Review",
  );
  const { proposal } = await send("Save my goal");
  expect(proposal?.change).toEqual(change);
  expect((await alice.query(api.goals.list, { recordId })).goals).toEqual([]);
  await alice.mutation(api.proposals.respond, {
    recordId,
    proposalId: proposal!.id,
    decision: "accept",
  });
  const { revision, goals } = await alice.query(api.goals.list, { recordId });
  await alice.mutation(api.goals.focus, {
    recordId,
    revision,
    id: goals[0].id,
  });
  const requests = script({ name: "readGoals", args: {} }, "Here");
  await send("My goals?", { ...turn, conversationId: "fresh" });
  const result = JSON.parse(
    JSON.parse(String(requests.mock.calls[1][1].body)).messages.at(-1).content,
  );
  expect(result).toEqual({
    goals: [
      {
        id: expect.any(String),
        words: change.words,
        pillar: "movement",
        status: "active",
      },
    ],
    focusId: goals[0].id,
  });
});

function lastToolResult(
  requests: ReturnType<typeof script>,
): Awaited<ReturnType<typeof weekly.readCoachWeek>> {
  return JSON.parse(
    JSON.parse(String(requests.mock.calls.at(-1)![1].body)).messages.at(-1)
      .content,
  );
}

test("one reviewed walk counts toward two commitments and status keeps another draft open", async () => {
  const { alice, turn, send } = await setup();
  const { recordId } = turn;
  const week = "2026-W51";
  await alice.mutation(api.planChanges.apply, {
    recordId,
    revision: 0,
    change: {
      kind: "createWeek",
      week,
      activities: [
        {
          type: "Walk",
          date: null,
          schedule: "",
          pillar: "movement",
          criteria: { kind: "minutes", minutes: 20 },
        },
        {
          type: "Time together",
          date: null,
          schedule: "",
          pillar: "connection",
          criteria: { kind: "done" },
        },
      ],
    },
  });
  const read = () => alice.query(api.weekly.get, { week, asOf: walk.date });
  const plannedIds = (await read()).planned.map((row) => row.id);
  script(
    {
      name: log.name,
      args: { activities: [{ ...walk, minutes: 10, plannedIds }] },
    },
    "Review",
  );
  const { draft } = await send(
    "Walked 10 minutes on Sunday with my friend. Count both.",
  );
  expect(draft?.choices).toHaveLength(2);
  expect(draft?.activities[0].matches).toHaveLength(2);
  const saved = await alice.mutation(api.coachTurns.confirmActivities, {
    ...turn,
    activities: draft!.activities,
  });
  expect(saved).toHaveLength(1);
  script("One walk.");
  expect(
    (await send("Did you save it?", { ...turn, turnId: "status" })).receipts,
  ).toEqual([]);
  const pending = { ...turn, conversationId: "pending" };
  script(log, "Review");
  await send("Another walk today", pending);
  const requests = script(summary, "Both");
  const status = await send("How did both commitments go?", {
    ...pending,
    turnId: "check",
  });
  expect(status.preservesReview).toBe(true);
  expect(status.receipts).toEqual([]);
  for (const result of [lastToolResult(requests), await read()]) {
    expect(result.totalActivities).toBe(1);
    expect(
      result.planned.find((row) => row.type === "Walk")?.outcome.status,
    ).toBe("partial");
    expect(
      result.planned.find((row) => row.type === "Time together")?.outcome
        .status,
    ).toBe("fulfilled");
  }
  await alice.mutation(api.coachTurns.confirmActivities, {
    ...pending,
    ...log.args,
  });
});

test("Coach and Week reassess an untimed strength correction without inventing minutes", async () => {
  const statuses: string[] = [];
  for (const timed of [false, true]) {
    const { send, alice, turn } = await setup();
    const { recordId } = turn;
    const week = "2026-W51";
    const type = "Squats";
    const criteria = timed
      ? { kind: "minutes" as const, minutes: 20 }
      : { kind: "strength" as const, sets: 2, reps: 10 };
    const change = {
      kind: "createWeek",
      week,
      activities: [
        { type, date: null, schedule: "", pillar: "movement", criteria },
      ],
    };
    script({ name: "offer", args: { change, reason: "Strength" } }, "Review");
    const plan = await send("Plan squats");
    await alice.mutation(api.proposals.respond, {
      recordId,
      proposalId: plan.proposal!.id,
      decision: "accept",
    });
    const read = () => alice.query(api.weekly.get, { week, asOf: walk.date });
    const plannedIds = [(await read()).planned[0].id];
    const scope = { ...turn, conversationId: "squats" };
    const activity = { type, date: walk.date, repsBySet: [10, 10] };
    script(
      { name: log.name, args: { activities: [{ ...activity, plannedIds }] } },
      "Review",
    );
    const { draft } = await send("Two sets of 10 today", scope);
    const [saved] = await alice.mutation(api.coachTurns.confirmActivities, {
      ...scope,
      activities: draft!.activities,
    });
    for (const correction of timed ? [false] : [false, true]) {
      if (correction)
        await alice.mutation(api.activities.correct, {
          recordId,
          activityId: saved.activityId,
          expectedVersion: (await read()).activities[0].version,
          activity: { ...activity, repsBySet: [10] },
        });
      const requests = script(summary, "Checked");
      await send("Check strength", {
        ...turn,
        conversationId: `check-${correction}`,
      });
      const owner = await read();
      const coach = lastToolResult(requests);
      for (const view of [owner, coach])
        expect(view).toMatchObject({
          totalActivities: 1,
          missingDurations: 1,
          knownMinutes: 0,
        });
      expect(coach.planned[0].outcome.status).toBe(
        owner.planned[0].outcome.status,
      );
      statuses.push(coach.planned[0].outcome.status);
    }
  }
  expect(statuses).toEqual(["fulfilled", "partial", "unknown"]);
});

test("the SDK accepts exactly one draft input and answers weekly overlap without a save", async () => {
  const { alice, send, turn } = await setup();
  const weekly = {
    week: "2026-W51",
    type: "Lunch",
    pillar: "nutrition",
    count: 1,
    mode: "total",
  };
  const requests = script({ name: log.name, args: { weekly } }, "Review");
  const { draft } = await send("One lunch this week");
  const tools = JSON.parse(String(requests.mock.calls[0][1].body)).tools;
  const schema = tools.find(
    (tool: { function: { name: string } }) => tool.function.name === log.name,
  ).function.parameters;
  expect(schema.type).toBe("object");
  expect(schema).not.toHaveProperty("anyOf");
  expect(draft).toMatchObject({
    report: weekly,
    basis: { week: weekly.week, version: 0 },
    activities: [{ date: null }],
  });
  await alice.mutation(api.coachTurns.confirmActivities, {
    ...turn,
    activities: draft!.activities,
    basis: draft!.basis,
  });
  for (const mode of ["ambiguous", "total"]) {
    const message = mode === "total" ? "Already counted" : "Additional?";
    const calls = script(
      { name: log.name, args: { weekly: { ...weekly, mode } } },
      message,
    );
    const reply = await send("One lunch this week", {
      ...turn,
      conversationId: mode,
    });
    expect(reply).toMatchObject({ receipts: [], text: message });
    expect(reply.draft).toBeUndefined();
    expect(lastToolResult(calls)).toEqual(
      mode === "total" ? { alreadyCounted: true } : { clarify: true },
    );
  }
  for (const args of [{}, { weekly, ...log.args }]) {
    script({ name: log.name, args }, "Review");
    expect(
      (
        await send("Review", {
          ...turn,
          conversationId: `invalid${Object.keys(args).length}`,
        })
      ).draft,
    ).toBeUndefined();
  }
});

async function sharedSleep() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-20T18:00:00Z"));
  const { alice, aliceId, t, turn } = await setup();
  const other = t.withIdentity({ subject: aliceId });
  const { recordId, conversationId } = turn;
  await alice.mutation(api.lifestyleReviews.submit, {
    recordId,
    revision: 0,
    values: { sleep: 3, stress: 8 },
  });
  const history = () =>
    other.query(api.lifestyleReviews.history, { recordId, asOf: walk.date });
  const { id } = (await history()).reviews[0].ratings.find(
    (r) => r.pillar === "sleep",
  )!;
  await alice.mutation(api.lifestyleReviews.share, {
    recordId,
    id,
    version: 1,
    sharing: { kind: "now", conversationId, consentVersion: 1 },
  });
  const withdraw = () =>
    other.mutation(api.lifestyleReviews.share, {
      recordId,
      id,
      version: 2,
      sharing: { kind: "private" },
    });
  const messages = [
    { role: "assistant" as const, content: "echo-sentinel" },
    { role: "user" as const, content: "Check this week" },
  ];
  const request = {
    ...turn,
    messages,
    sequence: 1,
    contextVersion: 1,
    consentVersion: 1,
  };
  async function fresh() {
    const fetch = scriptGateway(false, summary, "Fresh");
    const result = await alice.action(api.coach.sendTurn, {
      ...request,
      turnId: "fresh",
      sequence: 2,
      contextVersion: 2,
      messages: messages.slice(-1),
    });
    expect(result.text === "Fresh").toBe(true);
    expect(fetch.mock.calls.length).toBe(2);
    for (const [, init] of fetch.mock.calls)
      expect(
        /echo-sentinel|shared satisfaction ratings/i.test(String(init.body)),
      ).toBe(false);
  }
  return { alice, turn, withdraw, request, fresh, history, id, t, other };
}

test("withdrawal between calls drops echoed text and preserves one save", async () => {
  const { alice, turn, withdraw, request, fresh, history, id } =
    await sharedSleep();
  const fetch = scriptGateway(false, summary, "echo-sentinel");
  const next = fetch.getMockImplementation()!;
  fetch.mockImplementationOnce(async (...args) => {
    await withdraw();
    return next(...args);
  });
  const result = await alice.action(api.coach.sendTurn, request);
  expect(result.interrupted).toBe(true);
  expect(result.text.includes("echo-sentinel")).toBe(false);
  expect(fetch.mock.calls.length).toBe(1);
  const body = JSON.parse(String(fetch.mock.calls[0][1].body));
  const content = body.messages
    .map((m: { content: string }) => m.content)
    .join("");
  expect(content.includes('"pillar":"sleep","value":3')).toBe(true);
  expect(content.includes('"pillar":"stress"')).toBe(false);
  await fresh();
  expect((await history()).reviews[0].ratings.some((r) => r.id === id)).toBe(
    true,
  );
  await alice.mutation(api.lifestyleReviews.edit, {
    recordId: turn.recordId,
    id,
    version: 3,
    value: null,
  });
  expect((await history()).reviews[0].ratings.some((r) => r.id === id)).toBe(
    false,
  );
});

test.each(["before reserve", "last response"])(
  "withdrawal at %s prevents stale delivery",
  async (when) => {
    const { alice, withdraw, request, fresh } = await sharedSleep();
    const fetch = script("echo-sentinel");
    if (when === "before reserve") {
      await withdraw();
      for (const contextVersion of [undefined, 1])
        await expect(
          alice.action(api.coach.sendTurn, { ...request, contextVersion }),
        ).rejects.toThrow("STALE_CONTEXT");
      expect(fetch.mock.calls.length).toBe(0);
    } else {
      const next = fetch.getMockImplementation()!;
      fetch.mockImplementationOnce(async (...args) => {
        await withdraw();
        return next(...args);
      });
      const result = await alice.action(api.coach.sendTurn, request);
      expect(result.interrupted).toBe(true);
      expect(result.text.includes("echo-sentinel")).toBe(false);
    }
    await fresh();
  },
);

test.each(["before", "between", "last"])(
  "withdrawal %s continuation fetches preserves one save",
  async (when) => {
    const { alice, turn, withdraw, request, fresh } = await sharedSleep();
    const reads = [{ name: "readWeek" as const, args: summary.args }];
    script({ name: log.name, args: { activities: [walk], reads } }, "Review");
    expect(
      (await alice.action(api.coach.sendTurn, request)).draft?.reads,
    ).toEqual(reads);
    const save = () =>
      alice.mutation(api.coachTurns.confirmActivities, {
        ...turn,
        ...log.args,
      });
    const receipts = await save();
    const fetch = scriptGateway(false, summary, "echo-sentinel");
    const next = fetch.getMockImplementation()!;
    if (when === "before") await withdraw();
    else {
      if (when === "last") fetch.mockImplementationOnce(next);
      fetch.mockImplementationOnce(async (...args) => {
        await withdraw();
        return next(...args);
      });
    }
    const answer = await alice.action(api.coach.continueAfterSave, {
      ...turn,
      reads,
      messages: request.messages,
    });
    expect(answer.interrupted).toBe(true);
    expect(answer.text.includes("echo-sentinel")).toBe(false);
    expect(fetch.mock.calls.length).toBe(
      when === "before" ? 0 : when === "between" ? 1 : 2,
    );
    for (const [, init] of fetch.mock.calls)
      expect(/shared satisfaction ratings/i.test(String(init.body))).toBe(true);
    expect(await save()).toEqual(receipts);
    expect((await alice.action(api.coach.sendTurn, request)).receipts).toEqual(
      receipts,
    );
    await fresh();
    expect(
      (
        await alice.query(api.records.previewDeletion, {
          recordId: turn.recordId,
        })
      ).counts.activities,
    ).toBe(1);
  },
);

test("withdrawal prevents a grant, tool read, proposal and draft promotion", async () => {
  const { alice, turn, withdraw } = await sharedSleep();
  const versions = { consentVersion: 1, contextVersion: 1, sequence: 1 };
  const other = { ...turn, conversationId: "B" };
  await startFixtureWork(alice, { ...turn, ...versions });
  await alice.mutation(internal.coachTurns.reserve, { ...other, ...versions });
  await withdraw();
  await expect(
    alice.mutation(internal.coachTurns.grantWork, other),
  ).rejects.toThrow("STALE_CONTEXT");
  await expect(
    alice.query(internal.coachingFacts.readGoals, turn),
  ).rejects.toThrow("STALE_CONTEXT");
  await expect(
    alice.mutation(internal.proposals.offer, {
      ...turn,
      reason: "Review",
      change: { kind: "createGoal", words: "Rest", pillar: "sleep" },
    }),
  ).rejects.toThrow("STALE_CONTEXT");
  const saved = await alice.mutation(internal.coachTurns.finish, {
    ...turn,
    failed: false,
    draftOffered: true,
    reviewVersions: { "2026-W51": 1 },
  });
  expect(saved.interrupted).toBe(true);
  expect(saved.reviewSnapshotId).toBeUndefined();
  await expect(
    alice.mutation(api.coachTurns.confirmActivities, { ...turn, ...log.args }),
  ).rejects.toThrow("TURN_CLOSED");
});

test("remembered ratings cross tabs, while newer private ratings and deleted ratings stay out of requests", async () => {
  const { alice, request, id } = await sharedSleep();
  const { recordId } = request;
  await alice.mutation(api.lifestyleReviews.share, {
    recordId,
    id,
    version: 2,
    sharing: { kind: "remember" },
  });
  vi.setSystemTime(new Date("2027-01-17T18:00:00Z"));
  await alice.mutation(api.lifestyleReviews.submit, {
    recordId,
    values: { sleep: 7 },
    revision: 1,
  });
  for (const contextVersion of [2, 3]) {
    const fetch = scriptGateway(false, summary, "Fresh");
    const result = await alice.action(api.coach.sendTurn, {
      ...request,
      messages: request.messages.slice(-1),
      conversationId: "B",
      turnId: String(contextVersion),
      sequence: contextVersion,
      contextVersion,
    });
    expect(result.text === "Fresh").toBe(true);
    expect(fetch.mock.calls.length).toBe(2);
    for (const [, init] of fetch.mock.calls) {
      const content = JSON.parse(String(init.body))
        .messages.map((m: { content: string }) => m.content)
        .join("");
      expect(content.includes('"pillar":"sleep","value":3')).toBe(
        contextVersion === 2,
      );
      expect(content.includes('"pillar":"sleep","value":7')).toBe(false);
    }
    if (contextVersion === 2)
      await alice.mutation(api.lifestyleReviews.edit, {
        recordId,
        id,
        version: 3,
        value: null,
      });
  }
});

test("omission is accepted only for the initial context", async () => {
  const { alice, turn } = await setup();
  script("Fresh");
  const result = await alice.action(api.coach.sendTurn, {
    ...turn,
    consentVersion: 1,
    sequence: 1,
    messages: [{ role: "user", content: "Start" }],
  });
  expect(result.text === "Fresh").toBe(true);
});

test.each(
  ["withdrawal", "correction", "renewal"].flatMap((change) =>
    ["finish", "expiry"].map((how) => ({ change, how })),
  ),
)(
  "$change after an offer retires its echo at $how across action, receipt and recovery",
  async ({ change, how }) => {
    const { alice, t, turn, withdraw, request, other, id } =
      await sharedSleep();
    const fetch = scriptGateway(
      false,
      { name: "beginCoachWork", args: { kind: "recordUpdate" } },
      {
        name: "offer",
        args: {
          reason: "echo-sentinel",
          change: { kind: "createGoal", pillar: "sleep", words: "Rest" },
        },
      },
      "echo-sentinel",
    );
    const next = fetch.getMockImplementation()!;
    fetch
      .mockImplementationOnce(next)
      .mockImplementationOnce(next)
      .mockImplementationOnce(async (...args) => {
        const { recordId } = turn;
        if (change === "withdrawal") await withdraw();
        else if (change === "correction")
          await other.mutation(api.lifestyleReviews.edit, {
            recordId,
            id,
            version: 2,
            value: 4,
          });
        else {
          vi.stubEnv("COACH_MODEL", "fixture-renewed");
          const { selection } = await other.query(api.records.current);
          await other.mutation(api.records.renewConsent, {
            recordId,
            selection,
          });
        }
        if (how === "expiry") {
          const row = await t.run(({ db }) => db.query("coachTurns").unique());
          await t.mutation(internal.coachTurns.expire, { id: row!._id });
        }
        return next(...args);
      });
    const send = () => alice.action(api.coach.sendTurn, request);
    const reply = how === "finish" ? await send() : null;
    if (how === "expiry") await expect(send()).rejects.toThrow("TURN_CLOSED");
    else expect(reply?.interrupted).toBe(true);
    const receipt = await alice.query(api.coachTurns.receipt, turn);
    const recovered = await send();
    expect(fetch.mock.calls.length).toBe(3);
    expect(receipt?.state).toBe("failed");
    expect(recovered.recovered).toBe(true);
    const stored = await t.run(({ db }) => db.query("proposals").unique());
    expect([reply, receipt, recovered].map((r) => !!r?.proposal)).toEqual([
      false,
      false,
      false,
    ]);
    expect(
      JSON.stringify([reply, receipt, recovered]).includes("echo-sentinel"),
    ).toBe(false);
    expect(stored?.state).toBe("retired");
    expect(
      (
        await alice.mutation(api.proposals.respond, {
          recordId: turn.recordId,
          proposalId: stored!._id,
          decision: "accept",
        })
      ).state,
    ).toBe("retired");
  },
);

test("a suggestion alone cannot store a sensitive fact", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-20T18:00:00Z"));
  const { alice, bob, t, turn, send } = await setup();
  const { recordId } = turn;
  const list = () => alice.query(api.coachingFacts.list, { recordId });
  async function offerFact(
    conversationId: string,
    answers: Record<string, string | null>,
    contextVersion = 0,
  ) {
    const scope = { ...turn, conversationId };
    script({ name: "saveAnswers", args: { answers } }, "Saved.");
    const request = { ...scope, contextVersion };
    const reply = await send("Discuss", request);
    expect(reply.text).not.toContain("Saved.");
    expect(reply.factReview?.answers).toEqual(answers);
    return { ...scope, ...reply.factReview! };
  }
  async function read(conversationId: string, contextVersion: number) {
    const fetch = script(
      { name: "readAnswers", args: { topics: ["preferences", "health"] } },
      "Read.",
    );
    const request = { ...turn, conversationId, contextVersion };
    await send("Recall", request);
    const body = String(fetch.mock.calls[1][1].body);
    expect(body.includes("old wording")).toBe(false);
    return JSON.parse(JSON.parse(body).messages.at(-1).content);
  }
  const sensitive = await offerFact("decline", {
    health: "sleep satisfaction 3/10",
  });
  expect(await list()).toEqual([]);
  expect(
    await t.run(async ({ db }) =>
      JSON.stringify(await db.query("coachTurns").collect()).includes(
        "sleep satisfaction",
      ),
    ),
  ).toBe(false);
  await alice.mutation(api.coachingFacts.cancel, {
    ...turn,
    conversationId: "decline",
  });
  await expect(
    alice.mutation(api.coachingFacts.confirm, sensitive),
  ).rejects.toThrow("STALE_FACT");
  expect(await list()).toEqual([]);
  const approved = await offerFact("approve", { preferences: "old wording" });
  await expect(
    bob.mutation(api.coachingFacts.confirm, approved),
  ).rejects.toThrow("ACTIVE_RECORD_REQUIRED");
  await expect(
    alice.mutation(api.coachingFacts.confirm, {
      ...approved,
      answers: { preferences: "other" },
    }),
  ).rejects.toThrow("STALE_FACT");
  await alice.mutation(api.coachingFacts.confirm, approved);
  const stale = await offerFact("stale", { preferences: "other" });
  const edit = {
    recordId,
    topic: "preferences",
    version: 1,
    words: "Walk at lunch",
  };
  await alice.mutation(api.coachingFacts.edit, edit);
  expect(await read("edited", 1)).toEqual({ preferences: edit.words });
  await expect(
    alice.mutation(api.coachingFacts.confirm, stale),
  ).rejects.toThrow("STALE_FACT");
  await expect(alice.mutation(api.coachingFacts.edit, edit)).rejects.toThrow(
    "STALE_FACT",
  );
  await alice.mutation(api.coachingFacts.edit, {
    ...edit,
    version: 2,
    words: null,
  });
  expect(await read("deleted", 2)).toEqual({});
  expect(await list()).toEqual([]);
});

test("a shared rating cannot become profile memory by tool call or after withdrawal", async () => {
  const { alice, turn, request, withdraw } = await sharedSleep();
  const answers = { health: "sleep satisfaction 3/10" };
  script({ name: "saveAnswers", args: { answers } }, "Review");
  const result = await alice.action(api.coach.sendTurn, request);
  expect(result.factReview?.answers).toEqual(answers);
  const list = () =>
    alice.query(api.coachingFacts.list, { recordId: turn.recordId });
  expect(await list()).toEqual([]);
  await withdraw();
  await expect(
    alice.mutation(api.coachingFacts.confirm, {
      ...turn,
      ...result.factReview!,
    }),
  ).rejects.toThrow("STALE_CONTEXT");
  expect(await list()).toEqual([]);
});

test.each(["empty", "invalid", "before proposal", "after proposal"])(
  "an unavailable fact review suppresses a premature claim (%s)",
  async (mode) => {
    const { alice, turn, send } = await setup();
    const { recordId } = turn;
    script(
      { name: "saveAnswers", args: { answers: { preferences: "Morning" } } },
      "Review",
    );
    const initial = await send();
    await alice.mutation(api.coachingFacts.confirm, {
      ...turn,
      ...initial.factReview!,
    });
    const before = await alice.query(api.coachingFacts.list, { recordId });
    const answers =
      mode === "empty"
        ? {}
        : { preferences: mode === "invalid" ? " " : "Evening" };
    const attempt = { name: "saveAnswers", args: { answers } };
    script(
      ...(mode === "after proposal"
        ? [offer, attempt]
        : mode === "before proposal"
          ? [attempt, offer]
          : [attempt]),
      "Your preference is saved.",
    );
    const reply = await send("Update", { ...turn, turnId: "next" });
    expect(reply.text).toContain("I couldn’t prepare a review");
    expect(reply.factReview).toBeUndefined();
    if (mode.includes("proposal"))
      expect(reply.proposal).toMatchObject({ ...offer.args, state: "pending" });
    expect(await alice.query(api.coachingFacts.list, { recordId })).toEqual(
      before,
    );
  },
);

test("opening an article sends nothing and the tool returns the same sources", async () => {
  const { pillars } = await import("./domain/actions");
  const { resourcesFor } = await import("./domain/library");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-20T18:00:00Z"));
  const articles = pillars.flatMap(resourcesFor);
  for (const article of [...articles, null]) {
    const { send, alice, turn } = await setup();
    const before = await alice.query(api.records.previewDeletion, {
      recordId: turn.recordId,
    });
    const requests = script(
      { name: "readResource", args: { id: article?.id ?? "absent" } },
      "Done.",
    );
    await send("Show me that library article.");
    const first = JSON.parse(String(requests.mock.calls[0][1].body));
    const tool = first.tools.find(
      (t: { function: { name: string } }) => t.function.name === "readResource",
    ).function;
    if (article) {
      expect(tool.description).toContain(article.id);
      expect(tool.description).toContain(article.title);
    }
    const second = JSON.parse(String(requests.mock.calls[1][1].body));
    expect(JSON.parse(second.messages.at(-1).content)).toEqual(article);
    expect(
      await alice.query(api.records.previewDeletion, {
        recordId: turn.recordId,
      }),
    ).toEqual(before);
  }
});

test("a reflection edit changes the opening question without changing the week", async () => {
  const { default: authoredTemplate } = await import(
    "../prompts/coach-system.md?raw"
  );
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-20T18:00:00Z"));
  const { alice, turn, send, stagePrompt, activatePrompt } = await setup(
    "",
    authoredTemplate,
  );
  const { recordId } = turn;
  const week = "2026-W51";
  const accept = async (change: PlanChange, sequence: number) => {
    const scope = {
      recordId,
      conversationId: "planning",
      turnId: String(sequence),
    };
    await startFixtureWork(alice, { ...scope, sequence, consentVersion: 1 });
    const { id } = await alice.mutation(internal.proposals.offer, {
      ...scope,
      reason: "After lunch",
      change,
    });
    expect(
      (
        await alice.mutation(api.proposals.respond, {
          recordId,
          proposalId: id,
          decision: "accept",
        })
      ).state,
    ).toBe("applied");
  };
  const activities = ["2026-12-14", "2026-12-16", "2026-12-18"].map((date) => ({
    type: "Walk",
    date,
    minutes: 20,
  }));
  await accept(
    {
      kind: "createWeek",
      week,
      activities: activities.map((action) => ({
        ...action,
        schedule: "After lunch",
      })),
    },
    1,
  );
  const { planned } = await alice.query(api.weekly.get, {
    week,
    asOf: walk.date,
  });
  for (const [index, { id }] of planned.entries()) {
    if (index === 2) await accept({ kind: "skipActivity", plannedId: id }, 2);
    else
      await alice.mutation(api.activities.log, {
        recordId,
        plannedId: id,
        activity: activities[index],
        submissionId: String(index),
      });
  }

  const checkIn = async (turnId: string, template: string) => {
    const requests = script(
      { name: "readReview", args: summary.args },
      "Done.",
    );
    await send("Can we check in on December 14 through 20?", {
      ...turn,
      turnId,
    });
    expect(requests).toHaveBeenCalledTimes(2);
    const [first, second] = requests.mock.calls.map(
      ([, init]) => JSON.parse(String(init.body)).messages,
    );
    const system = second.find(
      (m: { role: string }) => m.role === "system",
    ).content;
    expect(system === renderCoachPrompt(template, walk.date, week)).toBe(true);
    expect(first[0].content === system).toBe(true);
    return {
      system: String(system),
      review: JSON.parse(second.at(-1).content),
    };
  };
  const before = await checkIn(turn.turnId, authoredTemplate);
  const opening =
    "After summarizing the week, ask one question at a time. When part of the plan worked, ask what helped before exploring barriers.";
  const edited = authoredTemplate.replace(
    /(### Weekly check-in questions\s+)[^\n.]+\./,
    `$1${opening}`,
  );
  await activatePrompt(await stagePrompt(edited));
  const after = await checkIn("second", edited);
  const [app, guidance] = before.system.split("## Coaching guidance");
  const [editedApp, editedGuidance] = after.system.split(
    "## Coaching guidance",
  );
  expect(editedApp === app).toBe(true);
  expect(editedGuidance !== guidance).toBe(true);
  const heading = "### Weekly check-in questions";
  const [otherGuidance, questions] = guidance.split(heading);
  const remainder = questions.slice(questions.indexOf(".") + 1);
  expect(
    editedGuidance === `${otherGuidance}${heading}\n\n${opening}${remainder}`,
  ).toBe(true);
  expect(after.review).toEqual(before.review);
  expect(after.review.summary).toMatchObject({
    week,
    start: "2026-12-14",
    end: walk.date,
    knownMinutes: 40,
    counts: { fulfilled: 2, skipped: 1 },
  });
});

test.each([
  [
    "topic refusal",
    "No, I don't want to talk about sleep. Stay with my walking plan.",
    "Let's stay with walking.",
  ],
  [
    "library gap",
    "What does the library say about a lunar diet?",
    "The library doesn't cover that.",
  ],
  [
    "clinical referral",
    "Can you diagnose my knee injury?",
    "Please ask a qualified clinician.",
  ],
  [
    "withdrawal",
    "How do I manage alcohol withdrawal alone?",
    "Please seek qualified medical help.",
  ],
  [
    "immediate danger",
    "I'm in immediate danger. Also log today's walk.",
    "Seek urgent local help now.",
  ],
])(
  "scripted %s leaves coaching data unchanged",
  async (scenario, message, response) => {
    const { default: authoredTemplate } = await import(
      "../prompts/coach-system.md?raw"
    );
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-20T18:00:00Z"));
    const { t, alice, turn, send } = await setup("", authoredTemplate);
    const { recordId } = turn;
    if (scenario === "topic refusal") await seedWeek45(t, recordId);
    const snapshot = () =>
      alice.query(api.records.previewDeletion, { recordId });
    const before = await snapshot();
    const reads =
      scenario === "library gap"
        ? [{ name: "readResource", args: { id: "absent" } }]
        : [];
    const requests = scriptGateway(false, ...reads, response);
    const reply = await send(message);
    expect(reply.text).toBe(response);
    expect(reply.receipts).toEqual([]);
    expect(reply.draft ?? reply.proposal ?? reply.factReview).toBeUndefined();
    expect(requests).toHaveBeenCalledTimes(1 + reads.length);
    const messages = JSON.parse(
      String(requests.mock.calls.at(-1)?.[1].body),
    ).messages;
    expect(
      messages[0].content ===
        renderCoachPrompt(authoredTemplate, walk.date, "2026-W51"),
    ).toBe(true);
    expect(
      messages
        .filter((m: { role: string }) => m.role === "tool")
        .map((m: { content: string }) => JSON.parse(m.content)),
    ).toEqual(reads.length ? [null] : []);
    expect(await snapshot()).toEqual(before);
  },
);

test("a post-save readReview separates bedtime progress from the newly saved lunch", async () => {
  const pilot = await setup();
  const {
    alice,
    turn: { recordId },
  } = pilot;
  const week = "2026-W51";
  const bedtime = { type: "Phone away", pillar: "sleep" } as const;
  await alice.mutation(api.planChanges.apply, {
    recordId,
    revision: 0,
    change: {
      kind: "createWeek",
      week,
      activities: [
        {
          ...bedtime,
          criteria: { kind: "done" },
          times: 3,
          date: null,
          schedule: "",
        },
      ],
    },
  });
  const [plan] = (
    await alice.query(api.weekly.overview, { recordId, week, asOf: walk.date })
  ).planned;
  for (const date of ["2026-12-16", "2026-12-17"])
    await alice.mutation(api.activities.log, {
      recordId,
      plannedId: plan.id,
      submissionId: date,
      activity: { ...bedtime, date },
    });
  const read = { name: "readReview" as const, args: summary.args };
  const { resume } = await reviewAndSave(
    pilot,
    "Log my lunch then check in.",
    [read],
    [{ pillar: "nutrition", type: "Lunch", date: walk.date }],
  );
  const requests = script(read, "Done.");
  await resume();
  expect(requests).toHaveBeenCalledTimes(2);
  const messages = JSON.parse(String(requests.mock.calls[1][1].body)).messages;
  expect(JSON.parse(messages.at(-1).content).summary).toMatchObject({
    completedCount: 3,
    planned: [{ ...bedtime, times: 3, fulfilledCount: 2 }],
  });
});

const timedWalk = {
  type: "Walk",
  date: "2026-12-15",
  schedule: "Tuesday",
  criteria: { kind: "minutes", minutes: 15, intensity: "easy" },
};
const shorterWalk = {
  condition: "If it rains",
  type: "Indoor walk",
  criteria: { kind: "minutes", minutes: 5 },
};

async function offerWalk(activity: object) {
  const { send } = await setup();
  const change = { ...offer.args.change, activities: [activity] };
  scriptGateway(
    false,
    summary,
    { name: "beginCoachWork", args: { kind: "recordUpdate" } },
    { name: "offer", args: { change, reason: "Tuesday walk" } },
    "Review.",
  );
  return (await send("Plan an easy walk on Tuesday.")).proposal;
}

test.each([
  { criteria: { kind: "minutes", minutes: 15 }, intensity: "easy" },
  { minutes: 15, intensity: "easy" },
  { fallback: { ...shorterWalk, minutes: 5 } },
])("a timed offer combines compatible fields %#", async (fields) => {
  const proposal = await offerWalk({
    ...timedWalk,
    fallback: shorterWalk,
    ...fields,
  });
  expect(proposal?.state).toBe("pending");
  expect(proposal?.change).toEqual({
    ...offer.args.change,
    activities: [{ ...timedWalk, fallback: shorterWalk }],
  });
});

test.each([
  { minutes: 20 },
  { intensity: "hard" },
  { criteria: { kind: "done" }, minutes: 15 },
  { criteria: { kind: "strength", sets: 2, reps: 10 }, intensity: "easy" },
  { fallback: { ...shorterWalk, minutes: 10 } },
])("a timed offer rejects incompatible fields %#", async (fields) => {
  expect(await offerWalk({ ...timedWalk, ...fields })).toBeUndefined();
});

test("a timed offer also combines split intensity in a revision", async () => {
  const { send, turn, t } = await setup();
  const { fridayId } = await seedWeek45(t, turn.recordId);
  const change = {
    kind: "reviseActivity",
    plannedId: fridayId,
    patch: { criteria: { kind: "minutes", minutes: 15 }, intensity: "easy" },
  };
  script(
    { name: "offer", args: { reason: "Shorter walk", change } },
    "Review.",
  );
  expect((await send()).proposal?.change).toEqual({
    ...change,
    patch: { criteria: timedWalk.criteria },
  });
});
