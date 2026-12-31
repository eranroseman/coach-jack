import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { newPilot, startFixtureRecord } from "../convex/test.setup";
import { scriptedFetch } from "./local-acceptance/scriptedCoach.ts";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-18T19:00:00Z"));
  vi.stubEnv("COACH_MODEL", "fictional/local");
  vi.stubEnv("KILO_API_KEY", "fictional-local");
  vi.stubGlobal("fetch", scriptedFetch);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function setup() {
  const { alice } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const turn = { recordId, conversationId: "tab", turnId: "first" };
  const send = (
    content: string,
    history: Array<{ role: "user" | "assistant"; content: string }> = [],
  ) =>
    alice.action(api.coach.sendTurn, {
      ...turn,
      consentVersion: 1,
      contextVersion: 0,
      sequence: 1,
      messages: [...history, { role: "user", content }],
    });
  return { alice, turn, send };
}

const walk = { type: "Walk", date: "2026-12-18", minutes: 20 };
const range = { start: "2026-11-30", end: walk.date };
const dates = `${range.start} through ${range.end}`;

test("the scripted model offers a real unsaved draft", async () => {
  const { send } = await setup();
  expect(await send(`Draft activities for ${walk.date}`)).toMatchObject({
    receipts: [],
    draft: { activities: [walk], reads: [] },
  });
});

test("a scripted progress response uses record totals and preserves empty weeks", async () => {
  const { alice, turn, send } = await setup();
  for (const minutes of [17, null]) {
    await alice.mutation(api.activities.log, {
      recordId: turn.recordId,
      submissionId: `fictional-${minutes}`,
      activity: { ...walk, date: range.start, minutes },
    });
  }
  const { text } = await send(`Show progress ${dates}`);
  expect(text).toContain("2026-11-30 to 2026-12-06 | 17 | activity logged");
  expect(text).toContain("2026-12-07 to 2026-12-13 | 0 | no activity logged");
  expect(text).toContain("Known minutes: 17");
  expect(text).toContain("Missing durations: 1");
});

test("the scripted continuation reads the edited save through the real progress tool", async () => {
  const { alice, turn, send } = await setup();
  const content = `Draft activities for ${walk.date} and show progress ${dates}`;
  const reads = [{ name: "readProgress" as const, args: range }];
  const { draft } = await send(content);
  expect(draft).toMatchObject({ activities: [walk], reads });
  await alice.mutation(api.coachTurns.confirmActivities, {
    ...turn,
    activities: [{ ...walk, minutes: 31 }],
  });
  const { text } = await alice.action(api.coach.continueAfterSave, {
    ...turn,
    reads,
    messages: [{ role: "user", content }],
  });
  expect(text).toContain("2026-12-14 to 2026-12-18 | 31 | so far");
  expect(text).toContain("Known minutes: 31");
});

test("the scripted consent response accepts a fresh chat", async () => {
  const { send } = await setup();
  expect((await send("Check consent")).text).toBe("Consent check complete.");
});

test("a replay of history before consent renewal fails", async () => {
  const { send } = await setup();
  const result = await send("Check consent", [
    { role: "user", content: "Earlier" },
    { role: "assistant", content: "Earlier reply" },
  ]);
  expect(result.failed).toBe(true);
});

test("unsupported local turns fail closed", async () => {
  const { send } = await setup();
  expect(await send("Unsupported fixture")).toMatchObject({ failed: true });
});

test("an unexpected tool result cannot produce a scripted reply", async () => {
  const body = JSON.stringify({
    model: "fictional/local",
    messages: [
      { role: "user", content: "Unsupported fixture" },
      {
        role: "tool",
        tool_call_id: "draftActivities",
        content: JSON.stringify({ reviewPending: true }),
      },
    ],
  });
  await expect(
    scriptedFetch("https://ai-gateway.kilo.ai/api/v1/chat/completions", {
      method: "POST",
      body,
    }),
  ).rejects.toThrow("Unsupported local Coach request");
});

test("check-in reads saved progress for a target outside the browser examples", async () => {
  const { alice, turn, send } = await setup();
  const week = "2026-W51";
  const recordId = turn.recordId;
  await alice.mutation(api.planChanges.apply, {
    recordId,
    revision: 0,
    change: {
      kind: "createWeek",
      week,
      activities: [
        {
          pillar: "stress",
          date: null,
          type: "Break",
          schedule: "",
          criteria: { kind: "done" },
          times: 5,
        },
      ],
    },
  });
  const { planned } = await alice.query(api.weekly.get, {
    week,
    asOf: walk.date,
  });
  for (const submissionId of ["one", "two"])
    await alice.mutation(api.activities.log, {
      recordId,
      submissionId,
      plannedId: planned[0].id,
      requirePlannedMatch: true,
      activity: {
        pillar: "stress",
        type: "Break",
        date: walk.date,
        minutes: null,
      },
    });
  expect((await send(`Check in ${week}`)).text).toBe("2 of 5");
});
