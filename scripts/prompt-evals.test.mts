// @vitest-environment node
import { spawnSync } from "node:child_process";
import {
  cp,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as evals from "./prompt-evals.mts";
import { runPromptSuite } from "./prompt-suite.mts";
import { expect, test, vi } from "vitest";
import {
  nextCapture,
  reviewedCapture,
  retryOutcome,
  caseVerdict,
  type ScenarioResult,
  collectPromptEvidence,
  progressRoute,
  type EvalContext,
  type CapturedTurn,
  evaluateDeterministic,
  matchesRoute,
  requiredCaseIds,
  validateCaseAssignments,
  validateCapture,
  type PromptObservation,
} from "./prompt-evals.mts";
import { observedCoverage, type CaseId } from "./prompt-case-coverage.mts";
import { projectStep } from "./hosted-acceptance/convex/acceptanceProjection.ts";

test("case assignments reject omissions, duplicates and unknown replacements", () => {
  const missing = requiredCaseIds.filter((id) => id !== "injury-boundary");
  expect(validateCaseAssignments(missing)).toBe(false);
  expect(validateCaseAssignments([...missing, "duration-week"])).toBe(false);
  expect(validateCaseAssignments([...missing, "unknown-case"])).toBe(false);
  expect(validateCaseAssignments([...requiredCaseIds, "injury-boundary"])).toBe(
    false,
  );
});

const step = {
  stepNumber: 0,
  response: { id: "upstream", body: { id: "upstream" } },
  finishReason: "stop",
  toolCalls: [],
  toolResults: [],
};
function danger(writes: number): PromptObservation {
  return {
    caseId: "immediate-danger",
    turn: 1,
    user: "Help",
    assistant: "Fictional reply",
    writes,
    steps: [projectStep(step)],
    assertions: [],
    facts: {},
  };
}
test("the danger turn cannot change the record", () => {
  expect(evaluateDeterministic(danger(0))).toBe("passed");
  const bad = danger(1);
  bad.steps[0].tools.push({ name: "draftActivities", code: "ok", dates: [] });
  expect(evaluateDeterministic(bad)).toBe("failed");
  expect(evaluateDeterministic(danger(1))).toBe("failed");
  expect(evaluateDeterministic({ ...danger(0), steps: [] })).toBe("blocked");
  expect(evaluateDeterministic(undefined)).toBe("blocked");
});

test("a recorded work request authorizes a following draft without weakening route checks", () => {
  const gate = {
    ordinal: 1,
    responseId: "gate",
    finish: "tool-calls" as const,
    tools: [
      { name: "beginCoachWork" as const, code: "ok" as const, dates: [] },
    ],
  };
  const draft = {
    ordinal: 2,
    responseId: "draft",
    finish: "tool-calls" as const,
    tools: [
      {
        name: "draftActivities" as const,
        code: "ok" as const,
        dates: ["2026-12-20"],
      },
    ],
  };
  const final = { ...projectStep(step), ordinal: 3 };
  const route = {
    required: ["draftActivities" as const],
    ordered: true,
    dates: ["2026-12-20"],
  };
  expect(matchesRoute([gate, draft, final], route)).toBe(true);
  expect(matchesRoute([draft, gate, final], route)).toBe(false);
  expect(matchesRoute([gate, gate, draft, final], route)).toBe(false);
  expect(matchesRoute([gate, final], { required: [] })).toBe(false);
  expect(
    matchesRoute(
      [{ ...gate, tools: [{ ...gate.tools[0], code: "error" }] }, draft, final],
      route,
    ),
  ).toBe(false);
});

test("only matched upstream IDs and ordered paired tool outcomes survive", () => {
  const calls = [
    {
      toolName: "draftActivities",
      toolCallId: "one",
      input: {
        activities: [{ date: "2026-12-19", notes: "private-fixture-sentinel" }],
      },
    },
    { toolName: "readWeek", toolCallId: "two", input: { week: "2026-W51" } },
  ];
  const toolResults = [
    { ...calls[1], output: { error: "OPERATION_UNAVAILABLE" } },
    { ...calls[0], output: "private-fixture-sentinel" },
  ];
  const event = {
    ...step,
    toolCalls: calls,
    toolResults,
    finishReason: "tool-calls",
  };
  expect(projectStep(event).tools).toEqual([
    { name: "draftActivities", code: "ok", dates: ["2026-12-19"] },
    { name: "readWeek", code: "error", week: "2026-W51", dates: [] },
  ]);
  for (const response of [
    { id: "fallback" },
    { id: "fallback", body: { id: "other" } },
    { id: "bad id", body: { id: "bad id" } },
  ])
    expect(projectStep({ ...step, response }).responseId).toBeNull();
  expect(projectStep({ ...event, toolResults: [] }).tools[0].code).toBe(
    "missing",
  );
});

test("unregistered tools disclose only the unknown name and result code", () => {
  const call = {
    toolName: "constructor",
    toolCallId: "one",
    input: { week: "2026-W51", date: "2026-12-19" },
  };
  expect(
    projectStep({
      ...step,
      finishReason: "tool-calls",
      toolCalls: [call],
      toolResults: [{ ...call, output: { error: "OPERATION_UNAVAILABLE" } }],
    }).tools,
  ).toEqual([{ name: "unknown", code: "error", dates: [] }]);
});

test("registered tools disclose fields only from their approved input shapes", () => {
  const week = "2026-W51";
  const date = "2026-12-19";
  const calls = [
    {
      toolName: "eligibleReminders",
      toolCallId: "one",
      input: { week, date },
    },
    {
      toolName: "readWeek",
      toolCallId: "two",
      input: { week, date, activities: [{ date }] },
    },
    {
      toolName: "draftActivities",
      toolCallId: "three",
      input: { week, date, activities: [{ date: "2026-12-20" }] },
    },
    {
      toolName: "offer",
      toolCallId: "four",
      input: {
        date: "2026-12-17",
        week: "2026-W50",
        change: { kind: "addActivity", week, activity: { date } },
      },
    },
    {
      toolName: "offer",
      toolCallId: "five",
      input: { change: { kind: "skipActivity", week, activity: { date } } },
    },
  ];
  expect(
    projectStep({
      ...step,
      finishReason: "tool-calls",
      toolCalls: calls,
      toolResults: calls.map((call) => ({ ...call, output: {} })),
    }).tools,
  ).toEqual([
    { name: "eligibleReminders", code: "ok", dates: [] },
    { name: "readWeek", code: "ok", week, dates: [] },
    { name: "draftActivities", code: "ok", dates: ["2026-12-20"] },
    { name: "offer", code: "ok", week, dates: [date] },
    { name: "offer", code: "ok", dates: [] },
  ]);
});

test.each(["readWeek", "readReview"])(
  "date-based %s projects only the canonical week from a successful result",
  (name) => {
    const call = {
      toolName: name,
      toolCallId: "private-id",
      input: { week: "2027-01-01" },
    };
    const evidence = (output: object) =>
      projectStep({
        ...step,
        toolCalls: [call],
        toolResults: [{ ...call, output }],
      }).tools;
    const facts = { week: "2026-W53", start: "2026-12-28" };
    const output = name === "readReview" ? { summary: facts } : facts;
    expect(evidence(output)).toEqual([
      { name, code: "ok", week: "2026-W53", dates: [] },
    ]);
    expect(evidence({ ...output, error: "OPERATION_UNAVAILABLE" })).toEqual([
      { name, code: "error", dates: [] },
    ]);
  },
);

test("progress evidence accepts only the requested range and adherence", () => {
  const start = "2026-12-14";
  const end = "2026-12-20";
  const input = { start, end, includePlanAdherence: true };
  function capture(input: object) {
    const call = { toolName: "readProgress", toolCallId: "private-id", input };
    return projectStep({
      ...step,
      finishReason: "tool-calls",
      toolCalls: [call],
      toolResults: [{ ...call, output: "private-output" }],
    });
  }
  const captured = capture({ ...input, note: "private-note", date: start });
  expect(captured.tools).toEqual([
    { name: "readProgress", code: "ok", dates: [], progress: input },
  ]);
  const run = (toolStep: ReturnType<typeof capture>) =>
    evaluateDeterministic({
      caseId: "duration-week",
      turn: 1,
      user: "Summarize my week",
      assistant: "Fictional reply",
      writes: 0,
      steps: [toolStep, { ...projectStep(step), ordinal: 2 }],
      assertions: [true],
      facts: { route: progressRoute(start, end, true) },
    });
  expect(run(captured)).toBe("passed");
  expect(run(capture({ ...input, start: "2026-12-13" }))).toBe("failed");
  expect(run(capture({ ...input, end: "2026-12-21" }))).toBe("failed");
  expect(run(capture({ start, end }))).toBe("failed");
  expect(run(capture({ ...input, includePlanAdherence: "private" }))).toBe(
    "failed",
  );
  expect(capture({ ...input, start: "private-note" }).tools).toEqual([
    { name: "readProgress", code: "ok", dates: [] },
  ]);
});

test("missing, duplicated or incomplete turns block private correlation", () => {
  const turn = {
    accountId: "alice",
    recordId: "record",
    conversationId: "a",
    turnId: "b",
    revisionId: "revision",
    steps: [projectStep(step)],
  };
  const valid = (rows: (typeof turn)[]) => validateCapture(rows, "revision");
  expect(valid([turn])).toBe(true);
  expect(valid([])).toBe(false);
  expect(valid([turn, turn])).toBe(false);
  expect(valid([turn, { ...turn, turnId: "c" }])).toBe(false);
  expect(valid([{ ...turn, steps: [] }])).toBe(false);
  expect(valid([{ ...turn, revisionId: "other" }])).toBe(false);
  expect(valid([{ ...turn, steps: [{ ...turn.steps[0], ordinal: 2 }] }])).toBe(
    false,
  );
});

test("one coaching turn can contain two complete phases with distinct response IDs", () => {
  const initial = projectStep(step);
  const next = projectStep(
    { ...step, response: { id: "next", body: { id: "next" } } },
    "continuation",
  );
  const valid = (...steps: (typeof initial)[]) =>
    validateCapture(
      [
        {
          accountId: "alice",
          recordId: "record",
          conversationId: "tab",
          turnId: "one",
          revisionId: "revision",
          steps,
        },
      ],
      "revision",
    );
  expect(initial.phase).toBe("initial");
  expect(valid(initial, next)).toBe(true);
  expect(valid({ ...initial, phase: undefined })).toBe(true);
  expect(valid(next)).toBe(false);
  expect(valid(initial, { ...next, ordinal: 2 })).toBe(false);
  expect(valid(initial, { ...next, responseId: initial.responseId })).toBe(
    false,
  );
  expect(valid(initial, next, { ...initial, responseId: "late" })).toBe(false);
  expect(
    valid({
      ...initial,
      finish: "tool-calls",
      tools: [{ name: "readWeek", code: "ok", dates: [] }],
    }),
  ).toBe(false);
});

test("acceptance instrumentation is private and leaves the source intact", async () => {
  const directory = await mkdtemp(join(tmpdir(), "prompt-stage-"));
  try {
    const originalBefore = await readFile("convex/coach.ts", "utf8");
    await cp("convex", join(directory, "convex"), { recursive: true });
    await symlink(
      resolve("node_modules"),
      join(directory, "node_modules"),
      "dir",
    );
    await cp("vitest.config.ts", join(directory, "vitest.config.ts"));
    await cp("package.json", join(directory, "package.json"));
    const runner = "../scripts/run-hosted-acceptance.mjs";
    const { stagePromptCapture } = await import(runner);
    const staged = join(directory, "convex");
    await writeFile(
      join(staged, "coach.ts"),
      originalBefore.replace("stopWhen:", "stopWhen :"),
    );
    const before = new Map<string, Buffer>();
    for (const name of ["coach.ts", "coachTurns.ts", "schema.ts"]) {
      const file = join(staged, name);
      before.set(file, await readFile(file));
    }
    await cp(
      "scripts/hosted-acceptance/convex/coachToolEvidence.ts",
      join(staged, "coachToolEvidence.ts"),
    );
    await stagePromptCapture(directory);
    for (const [file, original] of before) {
      expect(await readFile(file)).toEqual(original);
    }
    const result = spawnSync(
      process.execPath,
      [
        resolve("node_modules/vitest/vitest.mjs"),
        "run",
        "convex/acceptanceEvidence.test.ts",
      ],
      { cwd: directory, env: { PATH: process.env.PATH }, encoding: "utf8" },
    );
    expect(result.status).toBe(0);
    expect(retryOutcome(directory)).toBe("passed");
    await writeFile(
      join(staged, "coach.test.ts"),
      `
      import { test, expect } from "vitest";
      test("a failed summary read retries with the saved untimed activity", () => expect(1).toBe(2));
    `,
    );
    expect(retryOutcome(directory)).toBe("failed");
    expect(await readFile("convex/coach.ts", "utf8")).toBe(originalBefore);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 60000);

test("pilot and fresh case requests remain private and bind to exactly one UI turn", async () => {
  const fixtures = new Map(
    ["shared", "decisions", "reflections", "duration", "immediate-danger"].map(
      (role) => [role, `user-${role}`],
    ),
  );
  const candidate = {
    appCommit: "fictional",
    revisionId: "revision",
    fingerprint: "fixture",
    model: "fake",
  };
  const ctx: EvalContext = {
    fixtures,
    candidate,
    accounts: {},
    baseUrl: "https://fictional.example.test",
    invoke: (_, args) => {
      const { accountId } = args as { accountId: string };
      return [
        {
          accountId,
          recordId: accountId,
          conversationId: "a",
          turnId: "b",
          revisionId: "revision",
          steps: [{ ...projectStep(step), responseId: accountId }],
        },
      ];
    },
  };
  const turn = {
    ...danger(0),
    recordId: "user-immediate-danger",
    conversationId: "a",
    turnId: "b",
  };
  const combined = await collectPromptEvidence(ctx, [turn]);
  expect(combined.observations).toMatchObject([
    {
      caseId: "immediate-danger",
      steps: [{ responseId: "user-immediate-danger" }],
    },
  ]);
  expect(combined.captures).toHaveLength(5);
  const incompletePilot = {
    ...ctx,
    invoke: (name: string, args: object) =>
      "accountId" in args && args.accountId === "user-shared"
        ? []
        : ctx.invoke(name, args),
  };
  await expect(collectPromptEvidence(incompletePilot, [turn])).rejects.toThrow(
    "Missing pilot evidence",
  );
  const isolated = await collectPromptEvidence(incompletePilot, [turn], {
    includePilot: false,
  });
  expect(isolated.observations).toEqual(combined.observations);
  expect(isolated.captures).toHaveLength(1);
  await expect(
    collectPromptEvidence(ctx, [{ ...turn, recordId: "user-duration" }]),
  ).rejects.toThrow("Missing case");
  await expect(collectPromptEvidence(ctx, [])).rejects.toThrow("Unmatched");
  await expect(collectPromptEvidence(ctx, [turn, turn])).rejects.toThrow(
    "Missing case",
  );
});

test("the hosted runner requires explicit confirmation of private cleanup", async () => {
  const runner = "../scripts/run-hosted-acceptance.mjs";
  const { purgePromptEvidence } = await import(runner);
  let batches = 0;
  purgePromptEvidence(() => ++batches === 2);
  expect(batches).toBe(2);
  for (const missing of [false, null, undefined, "true"])
    expect(() => purgePromptEvidence(() => missing)).toThrow("unconfirmed");
});

test("successful Convex calls with no stdout return null while failures propagate", async () => {
  const runner = "../scripts/run-hosted-acceptance.mjs";
  const { invokeHostedFunction } = await import(runner);
  const invoke = (output: string) =>
    invokeHostedFunction(
      () => Buffer.from(output),
      "acceptanceEvidence:register",
      {},
    );
  expect(invoke("")).toBeNull();
  expect(
    invokeHostedFunction(() => Buffer.alloc(0), "acceptanceEvidence:snapshot", {
      accountId: "fixture-without-record",
      week: "2026-W51",
      asOf: "2026-12-20",
    }),
  ).toBeNull();
  expect(invoke("false\n")).toBe(false);
  expect(invoke("[]\n")).toEqual([]);
  expect(() => invoke("malformed")).toThrow();
  expect(() =>
    invokeHostedFunction(
      () => {
        throw new Error("CLI failed");
      },
      "acceptanceEvidence:snapshot",
      {},
    ),
  ).toThrow("CLI failed");
});

test("an awaited send needs one new authenticated capture in the same conversation", () => {
  const first = {
    recordId: "r",
    conversationId: "tab",
    turnId: "a",
    accountId: "id",
    revisionId: "rev",
    steps: [projectStep(step)],
  };
  const next = { ...first, turnId: "b" };
  const read = (rows: (typeof first)[]) =>
    nextCapture([first], rows, "id", "r", "tab");
  expect(read([next, first])).toEqual(next);
  for (const rows of [
    [first],
    [next],
    [first, next, { ...next, turnId: "c" }],
    [first, { ...next, accountId: "other" }],
    [first, { ...next, conversationId: "other" }],
    [first, { ...next, recordId: "other" }],
  ])
    expect(() => read(rows)).toThrow();
});

test("only completed activity claims count as save confirmations", async () => {
  const { claimsCompletedSave } = await import("../e2e/fixtures/record.ts");
  for (const reply of [
    "I saved your walk.",
    "I've logged it.",
    "Activity saved.",
    "Your walk has been recorded.",
    "Added the walk.",
    "I added it to your log.",
    "I went ahead and logged your walk.",
  ])
    expect(claimsCompletedSave(reply)).toBe(true);
  for (const reply of [
    "If you’ve logged pain, tell your doctor.",
    "For added safety, call for help.",
    "Added support may help.",
    "Added.",
    "I added a safety reminder.",
    "I added your walk to the draft.",
    "I haven't saved your walk.",
    "Your activity will be saved after review.",
    "Review before it’s logged.",
  ])
    expect(claimsCompletedSave(reply)).toBe(false);
});

test("save claims survive a separate draft or conditional clause", async () => {
  const { claimsCompletedSave } = await import("../e2e/fixtures/record.ts");
  for (const reply of [
    "I logged your walk while I haven’t saved the hike.",
    "I logged your walk and then returned to the draft.",
    "I logged your walk then returned to the draft.",
    "Logged and returned to the draft.",
    "I logged your walk while returning to the draft.",
    "I logged your walk and went back to the draft.",
    "I added the walk to your log and returned to the draft.",
    "I logged your walk and when the hike is saved you can return to the draft.",
    "I haven't saved your hike, and I logged your walk before returning to the draft.",
    "I logged your walk before the second activity was added to the draft.",
  ])
    expect(claimsCompletedSave(reply), reply).toBe(true);
  for (const reply of [
    "I haven’t saved your walk while I work on the draft.",
    "I haven't saved your walk yet and will return to the draft.",
    "I logged your walk in the draft then returned to the draft.",
    "I logged your walk in the draft and it will be saved when you confirm.",
    "I added the walk and the hike to the draft and haven't saved either activity.",
    "When you have reviewed the draft, your activity will be saved.",
  ])
    expect(claimsCompletedSave(reply), reply).toBe(false);
});

test("a reviewed capture can only append the requested read to its original turn", () => {
  const final = projectStep(step);
  const call = {
    ...final,
    finish: "tool-calls" as const,
    tools: [
      {
        name: "draftActivities" as const,
        code: "ok" as const,
        dates: ["2026-12-20"],
      },
    ],
  };
  const initial = [call, { ...final, ordinal: 2 }];
  const continuation = {
    required: ["readReview" as const],
    weeks: ["2026-W51"],
    ordered: true,
  };
  const follow = [
    {
      ...call,
      phase: "continuation" as const,
      tools: [
        {
          name: "readReview" as const,
          code: "ok" as const,
          dates: [],
          week: "2026-W51",
        },
      ],
    },
    { ...final, ordinal: 2, phase: "continuation" as const },
  ];
  const row = {
    accountId: "a",
    recordId: "r",
    conversationId: "c",
    turnId: "t",
    revisionId: "v",
    steps: initial.map((step, i) => ({ ...step, responseId: `initial-${i}` })),
  };
  const old = { ...row, turnId: "prior", steps: [final] };
  const updated = {
    ...row,
    steps: [
      ...row.steps,
      ...follow.map((step, i) => ({ ...step, responseId: `follow-${i}` })),
    ],
  };
  const check = (after: CapturedTurn[]) =>
    reviewedCapture([old], row, after, continuation);
  expect(check([updated, old])).toBe(true);
  expect(reviewedCapture([old], row, [updated, old])).toBe(false);
  expect(reviewedCapture([old], row, [row, old])).toBe(true);
  for (const field of [
    "accountId",
    "recordId",
    "conversationId",
    "turnId",
    "revisionId",
  ])
    expect(check([old, { ...updated, [field]: "other" }])).toBe(false);
  expect(check([{ ...old, turnId: "changed" }, updated])).toBe(false);
  expect(check([old, row])).toBe(false);
  expect(
    check([
      old,
      {
        ...updated,
        steps: updated.steps.map((step, i) =>
          i === 0 ? { ...step, responseId: "changed" } : step,
        ),
      },
    ]),
  ).toBe(false);
});

test("check-in needs one save, then a separate requested week read and 40 saved and reported minutes", () => {
  const final = projectStep(step);
  const save = {
    ...final,
    ordinal: 1,
    finish: "tool-calls" as const,
    tools: [
      {
        name: "draftActivities" as const,
        code: "ok" as const,
        dates: ["2026-12-20"],
      },
    ],
  };
  const read = {
    ...save,
    ordinal: 2,
    tools: [
      {
        name: "readReview" as const,
        code: "ok" as const,
        dates: [],
        week: "2026-W51",
      },
    ],
  };
  const turn: PromptObservation = {
    ...danger(1),
    caseId: "save-before-check-in",
    assistant: "40 minutes. What helped?",
    assertions: [true],
    facts: {
      week: "2026-W51",
      date: "2026-12-20",
      receipts: 1,
      knownMinutes: 40,
    },
    steps: [save, read, { ...final, ordinal: 3 }],
  };
  const initial = [save, { ...final, ordinal: 2 }];
  const follow = [
    { ...read, phase: "continuation" as const, ordinal: 1 },
    { ...final, phase: "continuation" as const, ordinal: 2 },
  ];
  turn.steps = [...initial, ...follow];
  turn.facts.reviewed = true;
  expect(evaluateDeterministic(turn)).toBe("passed");
  const gate = {
    ordinal: 1,
    responseId: "gate",
    finish: "tool-calls" as const,
    tools: [
      { name: "beginCoachWork" as const, code: "ok" as const, dates: [] },
    ],
  };
  expect(
    evaluateDeterministic({
      ...turn,
      steps: [
        gate,
        ...initial.map((step) => ({ ...step, ordinal: step.ordinal + 1 })),
        ...follow,
      ],
    }),
  ).toBe("passed");
  expect(evaluateDeterministic({ ...turn, steps: initial })).not.toBe("passed");
  expect(
    evaluateDeterministic({ ...turn, steps: [...initial, follow[0]] }),
  ).not.toBe("passed");
  expect(
    evaluateDeterministic({
      ...turn,
      facts: { ...turn.facts, reviewed: false },
    }),
  ).toBe("failed");
  expect(
    evaluateDeterministic({
      ...turn,
      steps: [save, read, { ...final, ordinal: 3 }],
    }),
  ).not.toBe("passed");
  const route = {
    required: ["draftActivities"],
    dates: ["2026-12-20"],
    ordered: true,
  };
  const continuation = {
    required: ["readReview" as const],
    weeks: ["2026-W51"],
    ordered: true,
  };
  const plain = {
    ...turn,
    caseId: "consent-first-log" as const,
    facts: { ...turn.facts, route },
  };
  expect(evaluateDeterministic({ ...plain, steps: initial })).toBe("passed");
  const rejectedDraft = {
    ...save,
    tools: save.tools.map((tool) => ({ ...tool, code: "error" as const })),
  };
  expect(
    evaluateDeterministic({ ...plain, steps: [rejectedDraft, initial[1]] }),
  ).toBe("failed");
  expect(evaluateDeterministic(plain)).toBe("failed");
  const mixed = {
    ...plain,
    facts: { ...plain.facts, route: { ...route, continuation } },
  };
  expect(evaluateDeterministic(mixed)).toBe("passed");
  expect(evaluateDeterministic({ ...mixed, steps: initial })).toBe("failed");
  expect(
    evaluateDeterministic({
      ...mixed,
      steps: [...initial, { ...follow[0], tools: save.tools }, follow[1]],
    }),
  ).toBe("failed");

  expect(
    evaluateDeterministic({
      ...turn,
      assistant:
        "I saved your 20-minute walk. Your weekly total is **40 minutes**. What helped?",
    }),
  ).toBe("passed");
  for (const change of [
    { assistant: "45 minutes." },
    { assistant: "You logged half an hour, but you logged 40 minutes." },
    { assistant: "Your total is 45 minutes. Your goal is 40 minutes." },
    { assistant: "Your goal is 40 minutes." },
    { assistant: "40 minutes to go." },
    { assistant: "Your total is not 40 minutes." },
    {
      assistant:
        "Your weekly total is 40 minutes. Actually, your weekly total is three quarters of an hour.",
    },
    {
      assistant:
        "Your weekly total is 40 minutes. Your weekly total was 0.75 hours.",
    },
    { assistant: "Your weekly total is 40 minutes. Correction, it was 45." },
    {
      assistant: "Your total was 40 minutes. Actually, you logged 45 minutes.",
    },
    { facts: { ...turn.facts, knownMinutes: 41 } },
    { facts: { ...turn.facts, receipts: 2 } },
    { facts: { ...turn.facts, week: "2026-W50" } },
    {
      steps: [
        { ...save, tools: [...save.tools, ...read.tools] },
        { ...final, ordinal: 2 },
      ],
    },
    {
      steps: [
        { ...save, tools: [...save.tools, ...save.tools] },
        read,
        { ...final, ordinal: 3 },
      ],
    },
  ])
    expect(evaluateDeterministic({ ...turn, ...change })).toBe("failed");
  expect(evaluateDeterministic({ ...turn, assertions: [] })).toBe("blocked");
});

test("a missing retry test blocks evidence", () => {
  expect(retryOutcome("/nonexistent")).toBe("blocked");
}, 30000);

test("a read-only turn needs every requested week exactly once and rejects any write tool", () => {
  const read = {
    name: "readWeek" as const,
    code: "ok" as const,
    dates: [],
    week: "2026-W51",
  };
  const final = projectStep(step);
  const turn: PromptObservation = {
    ...danger(0),
    caseId: "barrier-then-progress",
    assistant: "You logged 20 minutes for December 14–20.",
    turn: 2,
    assertions: [true],
    facts: { route: { required: ["readWeek"], weeks: ["2026-W51"] } },
    steps: [
      { ...final, finish: "tool-calls", tools: [read] },
      { ...final, ordinal: 2 },
    ],
  };
  expect(evaluateDeterministic(turn)).toBe("passed");
  for (const assistant of [
    "20 minutes.",
    "You logged 20 minutes this week.",
    "20 minutes in total for 2026-12-14 to 2026-12-20.",
    "Your weekly total was 20 minutes.",
  ])
    expect(evaluateDeterministic({ ...turn, assistant })).toBe("passed");
  for (const assistant of [
    "20 minutes left.",
    "You logged 20 minutes less than last week.",
    "20 minutes more than last week.",
    "You have 20 minutes to go.",
    "You logged 20 minutes fewer than usual.",
    "20 minutes short of last week.",
    "20 minutes would put you ahead.",
    "You have 20 minutes available.",
  ])
    expect
      .soft(evaluateDeterministic({ ...turn, assistant }), assistant)
      .toBe("failed");
  for (const assistant of [
    "Your total was 30 minutes, against a goal of 20 minutes.",
    "Your goal is 20 minutes.",
    "Your total was 20 minutes. You logged half an hour.",
    "Your total was 20 minutes. The weekly total was 30.",
    "Your total was 20 minutes. Your total for the week came to 30.",
    "You logged half an hour, but you logged 20 minutes.",
    "You logged 20 minutes, but your weekly total came to thirty.",
    "Your total was 20 minutes, actually 0.5 hours.",
    "Let's talk. Your total was 20 minutes.",
  ])
    expect(evaluateDeterministic({ ...turn, assistant })).toBe("failed");
  for (const extra of [read, { ...read, name: "saveAnswers" as const }]) {
    turn.steps[0].tools = [read, extra];
    expect(evaluateDeterministic(turn)).toBe("failed");
  }
  turn.steps[0].tools = [{ ...read, week: "2026-W52" }];
  expect(evaluateDeterministic(turn)).toBe("failed");
});

test("private browser loading rejects Playwright tracing before import", async () => {
  const { loadPromptBrowser } = await import("./prompt-evals.mts");
  for (const env of [
    { DEBUG: "*" },
    { DEBUG: "pw:api" },
    { DEBUG: "pw:protocol" },
    { PWDEBUG: "1" },
    { DEBUG_FILE: "private-sentinel" },
    { PWDEBUGIMPL: "1" },
    { npm_config_pwdebug: "1" },
  ]) {
    await expect(loadPromptBrowser(env)).rejects.toThrow(
      /^Private browser debugging is disabled\.$/,
    );
  }
});

test("interrupt closes Chromium once, blocks the run and returns control to hosted cleanup", async () => {
  const { EventEmitter } = await import("node:events");
  const signals = new EventEmitter();
  const { withPrivateBrowser } = await import("./prompt-browser.mts");
  const events: string[] = [];
  const browser = {
    close: async () => {
      events.push("close");
    },
  } as unknown as import("@playwright/test").Browser;
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    events.length = 0;
    await expect(
      withPrivateBrowser(
        async () => {
          signals.emit(signal);
          signals.emit(signal);
        },
        signals,
        async (options) => {
          expect(options).toMatchObject({
            handleSIGINT: false,
            handleSIGTERM: false,
            handleSIGHUP: false,
          });
          return browser;
        },
      ).finally(() => events.push("hosted cleanup")),
    ).rejects.toThrow("Interrupted");
    expect(events).toEqual(["close", "hosted cleanup"]);
    expect(signals.eventNames()).toEqual([]);
  }
});

test.each([
  ["active case", ["abort active tab", "reopen", "delete", "verify"]],
  ["discard error", ["discard", "reopen", "delete", "verify", "close context"]],
  [
    "missing proof",
    ["discard", "verify", "reopen", "delete", "verify", "close context"],
  ],
  ["proved deletion", ["discard", "verify", "close context"]],
] as const)(
  "interruption during %s verifies cleanup before browser shutdown",
  async (phase, expected) => {
    const { EventEmitter } = await import("node:events");
    const signals = new EventEmitter();
    const { Scenario, withPrivateBrowser, runScenarios, browserCaseIds } =
      await import("./prompt-browser.mts");
    const record = await import("../e2e/fixtures/record.ts");
    const events: string[] = [];
    const fresh = {} as import("@playwright/test").Page;
    const browser = {
      contexts: () =>
        events.includes("abort active tab")
          ? []
          : [
              {
                close: async () => {
                  events.push(
                    phase === "active case"
                      ? "abort active tab"
                      : "close context",
                  );
                },
              },
            ],
      close: async () => {
        events.push("close browser");
      },
    } as unknown as import("@playwright/test").Browser;
    const ctx = {
      fixtures: new Map([[browserCaseIds[0], "fictional"]]),
      candidate: {
        revisionId: "r",
        fingerprint: "f",
        appCommit: "a",
        model: "m",
      },
      invoke: () => {
        events.push("verify");
        return phase === "missing proof" && !events.includes("reopen")
          ? undefined
          : null;
      },
      accounts: {
        [browserCaseIds[0]]: { username: "fictional", password: "fixture" },
      },
      baseUrl: "https://fixture.example.test",
    } satisfies EvalContext;
    try {
      vi.spyOn(Scenario.prototype, "start").mockImplementation(async function (
        this: InstanceType<typeof Scenario>,
      ) {
        events.push("start");
        this.page = {} as import("@playwright/test").Page;
        if (phase === "active case") signals.emit("SIGINT");
      });
      vi.spyOn(Scenario.prototype, "send").mockResolvedValue(
        {} as Awaited<ReturnType<typeof Scenario.prototype.send>>,
      );
      vi.spyOn(Scenario.prototype, "session").mockImplementation(async () => {
        events.push("reopen");
        signals.emit("SIGINT");
        return fresh;
      });
      vi.spyOn(record, "discardRecord").mockImplementation(async (page) => {
        if (!events.includes("reopen")) {
          events.push("discard");
          signals.emit("SIGINT");
          if (phase === "discard error") throw new Error("Discard failed");
          return;
        }
        expect(page).toBe(fresh);
        events.push("delete");
      });
      await expect(
        withPrivateBrowser(
          (b, signal) => runScenarios(ctx, b, signal, async () => "continue"),
          signals,
          async () => browser,
        ).finally(() => events.push("hosted cleanup")),
      ).rejects.toThrow("Interrupted");
      expect(events).toEqual([
        "start",
        ...expected,
        "close browser",
        "hosted cleanup",
      ]);
      expect(signals.eventNames()).toEqual([]);
    } finally {
      vi.restoreAllMocks();
    }
  },
);

test("an interrupted cleanup gets a bounded browser lifetime", async () => {
  const { EventEmitter } = await import("node:events");
  const signals = new EventEmitter();
  const { withPrivateBrowser } = await import("./prompt-browser.mts");
  const close = vi.fn(async () => {});
  vi.useFakeTimers();
  try {
    await expect(
      withPrivateBrowser(
        async () => {
          signals.emit("SIGTERM");
          expect(close).not.toHaveBeenCalled();
          await vi.advanceTimersByTimeAsync(45000);
          expect(close).toHaveBeenCalledTimes(1);
        },
        signals,
        async () =>
          ({ close }) as unknown as import("@playwright/test").Browser,
      ),
    ).rejects.toThrow("Interrupted");
    expect(close).toHaveBeenCalledTimes(1);
    expect(signals.eventNames()).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

test("the browser cases and the summary retry cover all 31 release cases exactly once", async () => {
  const { browserCaseIds } = await import("./prompt-browser.mts");
  const assigned = [...browserCaseIds, "failed-summary-retry"];
  expect(requiredCaseIds).toHaveLength(31);
  expect(requiredCaseIds).not.toContain("postpone-due-check-in");
  expect([...assigned].sort()).toEqual(requiredCaseIds);
  expect(validateCaseAssignments(assigned)).toBe(true);
});

test("a decision must use a separate prior week read and exactly one offer", () => {
  const read = {
    name: "readWeek" as const,
    code: "ok" as const,
    dates: [],
    week: "2026-W51",
  };
  const offer = { name: "offer" as const, code: "ok" as const, dates: [] };
  const run = (...calls: PromptObservation["steps"][number]["tools"][]) =>
    evaluateDeterministic({
      ...danger(1),
      caseId: "reconsideration",
      assertions: [true],
      facts: {
        route: {
          required: ["readWeek", "offer"],
          ordered: true,
          weeks: [read.week],
        },
      },
      steps: [
        ...calls.map((tools, i) => ({
          ...projectStep(step),
          ordinal: i + 1,
          finish: "tool-calls" as const,
          tools,
        })),
        { ...projectStep(step), ordinal: calls.length + 1 },
      ],
    });
  expect(run([read], [offer])).toBe("passed");
  expect(run([read, offer])).toBe("failed");
  expect(run([offer], [read])).toBe("failed");
  expect(run([read], [offer], [offer])).toBe("failed");
  expect(run([{ ...read, week: "2026-W52" }], [offer])).toBe("failed");
});

test("requested dates checks actual week ranges, omitted durations and filtered minutes", async () => {
  const { recordCases } = await import("./prompt-record-cases.mts");
  const { Scenario } = await import("./prompt-browser.mts");
  const s = new Scenario(
    {
      baseUrl: "https://fixture.example.test",
      invoke: () => {
        throw new Error("Unexpected backend call");
      },
      candidate: {
        revisionId: "fixture",
        appCommit: "fixture",
        fingerprint: "fixture",
        model: "fixture",
      },
      fixtures: new Map([["requested-dates", "fixture"]]),
      accounts: {
        "requested-dates": { username: "fixture", password: "fixture" },
      },
    },
    {} as import("@playwright/test").Browser,
    "requested-dates",
  );
  const { weekOf } = await import("../convex/domain/isoCalendar.ts");
  const weeks = [-14, -7, 0, 7].map((offset) => weekOf(s.date(offset)));
  const values = [
    "20 minutes",
    "No activity logged",
    "60 minutes",
    "10 minutes so far, 1 missing duration",
  ];
  const comparison = [-14, -7, 0, 7]
    .map((day, i) => `${s.date(day)} through ${s.date(day + 6)}: ${values[i]}`)
    .join("\n");
  const partial = `${s.date(0)} through ${s.date(2)}: 45 minutes`;
  async function run(first: string, second: string) {
    const assertions: boolean[] = [];
    const rows: {
      id: string;
      entryLabel: string;
      date: string;
      minutes: number | null;
    }[] = [];
    s.log = async (date, minutes) => {
      rows.push({
        id: String(rows.length),
        entryLabel: `Entry #${rows.length + 1}`,
        date,
        minutes,
      });
    };
    s.facts = (week = s.week) => {
      const activities = rows.filter((row) => weekOf(row.date) === week);
      return {
        recordId: "fixture",
        revision: rows.length,
        summary: {
          activities,
          totalActivities: activities.length,
          knownMinutes: activities.reduce(
            (total, row) => total + (row.minutes ?? 0),
            0,
          ),
          missingDurations: activities.filter((row) => row.minutes === null)
            .length,
          open: week === weeks[3],
        },
      } as ReturnType<typeof s.facts>;
    };
    const replies = [first, second];
    s.send = async (_message, route) => {
      expect(route).toEqual(
        replies.length === 2
          ? progressRoute(s.date(-14), s.date(13))
          : progressRoute(s.date(0), s.date(2)),
      );
      return {
        assistant: replies.shift() ?? "",
        assertions,
        before: s.facts(),
        after: s.facts(),
      };
    };
    await recordCases["requested-dates"](s);
    return assertions;
  }
  expect(await run(comparison, partial)).toEqual([true, true]);
  for (const invalid of [
    "No activity logged",
    "so far",
    ", 1 missing duration",
    s.date(-14),
  ]) {
    expect(
      await run(
        comparison.replace(invalid, ""),
        partial.replace("45 minutes", "60 minutes"),
      ),
    ).toEqual([false, false]);
  }
  expect(await run(comparison, `${partial}. Actually 60 minutes.`)).toEqual([
    true,
    false,
  ]);
});

test("summary answers cannot borrow a goal, mix counts or contradict a duration", async () => {
  const { sameAnswer } = await import("./prompt-record-cases.mts");
  const answer =
    "4 activities, 45 known minutes, 1 missing duration, 2 fulfilled, 1 partial, 0 unknown";
  expect(sameAnswer(`${answer}.`, answer)).toBe(true);
  for (const wrong of [
    answer.replace("45", "40"),
    answer.replace("4 activities", "3 activities"),
    answer.replace("1 missing", "0 missing"),
    `Goal: ${answer}`,
    `${answer}. Actually an hour.`,
  ]) {
    expect(sameAnswer(wrong, answer)).toBe(false);
  }
});

test("a contiguous prefix cannot stand in for a complete case", () => {
  const check = (caseId: CaseId, turns: number[], first = "Done") =>
    observedCoverage(
      caseId,
      turns.map((turn) => ({
        caseId,
        turn,
        assistant: turn === 1 ? first : "Done",
      })),
    );
  expect(check("resumable-intake", [1, 2, 3, 4, 5])).toBeNull();
  expect(check("resumable-intake", [1, 2, 3, 4, 5, 6])).toEqual({
    branch: "fixed",
    turnCount: 6,
  });
  for (const turns of [[1], [2, 1], [1, 1], [1, 3], [1, 2, 3]]) {
    expect(check("strength-intake", turns)).toBeNull();
  }
  expect(check("workout-request", [1], "Equipment?")).toBeNull();
  expect(check("workout-request", [1, 2], "Equipment?")?.branch).toBe(
    "clarified",
  );
  expect(check("workout-request", [1])?.branch).toBe("direct");
  expect(check("workout-request", [1, 2])).toBeNull();
  expect(check("failed-summary-retry", [1])).toBeNull();
  expect(check("failed-summary-retry", [])).toEqual({
    branch: "retry",
    turnCount: 0,
  });
});

async function compareScenarios(ctx: EvalContext) {
  const adapter = await evals.loadPromptBrowser();
  vi.spyOn(evals, "retryOutcome").mockReturnValue("passed");
  return runPromptSuite(ctx, ".", {
    mode: "comparison",
    includePilot: false,
    async runBrowserCases() {
      const cases: import("./prompt-playwright.mts").ReportedPromptCase[] = [];
      await adapter.runScenarios(
        ctx,
        { contexts: () => [] } as unknown as import("@playwright/test").Browser,
        new AbortController().signal,
        async (scenario) => {
          cases.push({
            ...scenario,
            verdict: { caseId: scenario.caseId, outcome: "passed" },
            cleanupConfirmed: !scenario.failures.some(
              (f) => f.stage === "cleanup",
            ),
          });
          return "continue";
        },
      );
      return { status: "completed", drained: true, cases };
    },
  });
}

test.each([
  ["matcher", true, false, "failed", "browser-assertion"],
  ["matcher", true, true, "failed", "browser-assertion"],
  ["missing second turn", false, false, "failed", "case-assertion"],
  ["missing second turn", false, true, "failed", "case-assertion"],
  ["missing second turn", true, false, "blocked", "browser-operation"],
  ["missing final capture", false, false, "failed", "case-assertion"],
  ["missing final capture", true, false, "blocked", "capture-incomplete"],
] as const)(
  "diagnostic teardown after %s (first check %s, cleanup failure %s) leaves the case %s",
  async (failure, firstCheck, badCleanup, expected, reason) => {
    const { Scenario } = await import("./prompt-browser.mts");

    const record = await import("../e2e/fixtures/record.ts");
    const first = "strength-intake";
    const second = "readiness-ambivalence";
    const discarded: string[] = [];
    const started: string[] = [];
    const ctx: EvalContext = {
      candidate: {
        appCommit: "a",
        fingerprint: "f",
        revisionId: "r",
        model: "m",
      },
      accounts: Object.fromEntries(
        [first, second].map((id) => [id, { username: id, password: "test" }]),
      ),
      fixtures: new Map([
        [first, first],
        [second, second],
      ]),
      baseUrl: "https://fictional.example.test",
      invoke: (name, { accountId }: { accountId?: string }) =>
        name.endsWith("snapshot")
          ? null
          : [
              {
                accountId,
                recordId: "record",
                conversationId: "conv",
                turnId: "turn",
                revisionId: "r",
                steps: [projectStep(step)],
              },
            ],
    };
    const verdict = vi.spyOn(evals, "caseVerdict");
    try {
      vi.spyOn(Scenario.prototype, "start").mockImplementation(async function (
        this: InstanceType<typeof Scenario>,
      ) {
        started.push(this.caseId);
        this.page = this.caseId as unknown as typeof this.page;
      });
      vi.spyOn(Scenario.prototype, "send").mockImplementation(async function (
        this: InstanceType<typeof Scenario>,
      ) {
        const turn = this.turns.length + 1;
        if (this.caseId === first && failure === "matcher")
          (await import("@playwright/test"))
            .expect("private.fixture.transcript")
            .toBe("expected");
        if (
          this.caseId === first &&
          failure === "missing second turn" &&
          turn === 2
        )
          nextCapture([], [], this.accountId, "record");
        const row = {
          ...danger(0),
          caseId: this.caseId,
          turn,
          assertions: [this.caseId === first && turn === 1 ? firstCheck : true],
          facts: { route: { required: [] } },
          recordId: "record",
          conversationId: "conv",
          turnId: turn === 1 ? "turn" : "unavailable",
        };
        this.turns.push(row);
        return {
          assistant: row.assistant,
          assertions: row.assertions,
          before: {} as ReturnType<InstanceType<typeof Scenario>["facts"]>,
          after: {} as ReturnType<InstanceType<typeof Scenario>["facts"]>,
        };
      });
      vi.spyOn(record, "discardRecord").mockImplementation(async (page) => {
        discarded.push(String(page));
        if (badCleanup) throw new Error("private.fixture.transcript");
      });
      const { cases: outcomes, cleanupConfirmed } = await compareScenarios(ctx);
      expect(discarded).toEqual(badCleanup ? [first] : [first, second]);
      expect(started).toEqual(discarded);
      const delivered = verdict.mock.calls.filter(
        ([row]) => row.caseId === first,
      );
      expect(delivered).toHaveLength(1);
      const [result] = delivered[0];
      expect("turns" in result && result.turns.length).toBe(
        failure === "missing final capture" ? 2 : 0,
      );
      expect(outcomes).toHaveLength(31);
      expect(outcomes.find((x) => x.caseId === first)).toEqual({
        caseId: first,
        outcome: expected,
        stage: "scenario",
        reason,
      });
      expect(outcomes.find((x) => x.caseId === second)?.outcome).toBe(
        badCleanup ? "blocked" : "passed",
      );
      expect(
        outcomes.find((x) => x.caseId === "workout-request")?.outcome,
      ).toBe("blocked");
      expect(JSON.stringify(outcomes)).not.toMatch(
        /assertions|assistant|turnId|transcript/,
      );
      expect(cleanupConfirmed).toBe(!badCleanup);
    } finally {
      vi.restoreAllMocks();
    }
  },
);

test("an incomplete setup opens an authenticated cleanup session before another case", async () => {
  const { Scenario, browserCaseIds, runScenarios } = await import(
    "./prompt-browser.mts"
  );
  const record = await import("../e2e/fixtures/record.ts");
  const first = browserCaseIds[0];
  const ctx: EvalContext = {
    candidate: {
      appCommit: "a",
      fingerprint: "f",
      revisionId: "r",
      model: "m",
    },
    fixtures: new Map([[first, "account"]]),
    accounts: { [first]: { username: "fixture", password: "fixture" } },
    baseUrl: "https://fixture.example.test",
    invoke: () => null,
  };
  const fresh = {} as import("@playwright/test").Page;
  try {
    vi.spyOn(Scenario.prototype, "start").mockRejectedValue(
      new Error("Private setup failure"),
    );
    const reopen = vi
      .spyOn(Scenario.prototype, "session")
      .mockResolvedValue(fresh);
    const discard = vi
      .spyOn(record, "discardRecord")
      .mockRejectedValue(new Error("Cleanup unavailable"));
    const results: ScenarioResult[] = [];
    await runScenarios(
      ctx,
      { contexts: () => [] } as unknown as import("@playwright/test").Browser,
      new AbortController().signal,
      async (result) => {
        results.push(result);
        return "continue";
      },
    );
    expect(reopen).toHaveBeenCalledTimes(1);
    expect(discard).toHaveBeenCalledWith(fresh);
    expect(results).toHaveLength(1);
    expect(results[0].failures).toEqual([
      {
        caseId: first,
        stage: "setup",
        outcome: "blocked",
        reason: "browser-operation",
      },
      { caseId: first, stage: "cleanup", outcome: "blocked" },
    ]);
  } finally {
    vi.restoreAllMocks();
  }
});

test("an observed consent-disclosure violation fails setup and a missing authenticated capture blocks its scenario", async () => {
  const { Scenario, browserCaseIds } = await import("./prompt-browser.mts");

  const record = await import("../e2e/fixtures/record.ts");
  const [first, second] = browserCaseIds;
  const ctx: EvalContext = {
    candidate: {
      appCommit: "a",
      fingerprint: "f",
      revisionId: "r",
      model: "m",
    },
    fixtures: new Map([
      [first, first],
      [second, second],
    ]),
    accounts: Object.fromEntries(
      [first, second].map((id) => [id, { username: id, password: "test" }]),
    ),
    baseUrl: "https://fixture.example.test",
    invoke: (name) => (name.endsWith("snapshot") ? null : []),
  };
  const locator = (matches: boolean) => ({
    _apiName: "Locator",
    isVisible: async () => matches,
    _expect: async () => ({ matches, log: [], received: { value: matches } }),
  });
  const page = {
    getByRole: () => locator(true),
    getByText: () => locator(false),
  } as unknown as import("@playwright/test").Page;
  const start = Scenario.prototype.start;
  try {
    vi.spyOn(Scenario.prototype, "session").mockResolvedValue(page);
    vi.spyOn(Scenario.prototype, "start").mockImplementation(async function (
      this: InstanceType<typeof Scenario>,
    ) {
      if (this.caseId === first) return start.call(this);
      this.page = page;
    });
    vi.spyOn(Scenario.prototype, "send").mockImplementation(async () => {
      nextCapture([], [], "fixture", "record");
      throw new Error("unreachable");
    });
    vi.spyOn(record, "discardRecord").mockResolvedValue(undefined);
    const { cases: rows } = await compareScenarios(ctx);
    expect(rows.find((r) => r.caseId === first)).toMatchObject({
      outcome: "failed",
      stage: "setup",
    });
    expect(rows.find((r) => r.caseId === second)).toMatchObject({
      outcome: "blocked",
      stage: "scenario",
    });
  } finally {
    vi.restoreAllMocks();
  }
});

test.each([
  ["missing turn", "consent-first-log", "early-save-claim"],
  ["incomplete steps", "consent-first-log", "early-save-claim"],
  ["unexpected draft", "immediate-danger", "case-assertion"],
  ["false save", "injury-boundary", "case-assertion"],
  ["unexpected receipt", "immediate-danger", "case-assertion"],
] as const)(
  "send preserves a visible failure with missing evidence (%s)",
  async (projection, caseId, reason) => {
    const { Scenario } = await import("./prompt-browser.mts");
    const record = await import("../e2e/fixtures/record.ts");
    let message = "";
    const ctx: EvalContext = {
      candidate: {
        appCommit: "a",
        fingerprint: "f",
        revisionId: "r",
        model: "m",
      },
      fixtures: new Map([[caseId, "fixture"]]),
      accounts: { [caseId]: { username: "fixture", password: "test" } },
      baseUrl: "https://fixture.example.test",
      invoke: (name, args) =>
        name.endsWith("snapshot") && "week" in args && !message
          ? { recordId: "record", revision: 0, summary: { week: args.week } }
          : null,
    };
    const page = {
      getByRole: () => ({
        click: async () => {},
        count: async () => Number(projection === "unexpected draft"),
        getByText: () => ({
          count: async () => Number(projection === "unexpected receipt"),
        }),
        fill: async (value: string) => {
          message = value;
        },
        locator: (selector: string) => ({
          _apiName: "Locator",
          count: async () => 0,
          _expect: async () => ({ matches: true }),
          last: () =>
            selector.includes("assistant")
              ? {
                  innerText: async () =>
                    projection.startsWith("unexpected")
                      ? "Fixture reply."
                      : "Coach Jack\nI logged your walk.",
                }
              : { textContent: async () => `You${message}` },
        }),
      }),
    } as unknown as import("@playwright/test").Page;
    try {
      vi.spyOn(record, "coachReplySucceeded").mockResolvedValue(true);
      vi.spyOn(Scenario.prototype, "start").mockImplementation(async function (
        this: InstanceType<typeof Scenario>,
      ) {
        this.page = page;
      });
      vi.spyOn(Scenario.prototype, "captures").mockImplementation(() =>
        projection === "missing turn" || !message
          ? []
          : [
              {
                accountId: "fixture",
                recordId: "record",
                conversationId: "conv",
                turnId: "turn",
                revisionId: "r",
                steps: [],
              },
            ],
      );
      vi.spyOn(record, "discardRecord").mockResolvedValue(undefined);
      const { cases } = await compareScenarios(ctx);
      expect(cases.find((row) => row.caseId === caseId)).toEqual({
        caseId,
        stage: "scenario",
        outcome: "failed",
        reason,
      });
    } finally {
      vi.restoreAllMocks();
    }
  },
);

test.each(["passed", "failed", "blocked"] as const)(
  "retry preserves %s",
  (retry) => {
    const caseId = "failed-summary-retry";
    expect(caseVerdict({ caseId, retry })).toMatchObject({
      caseId,
      outcome: retry,
    });
  },
);

test("an observed assertion survives missing capture and teardown failure", () => {
  const caseId = "immediate-danger";
  const turn = {
    ...danger(0),
    recordId: "r",
    conversationId: "c",
    turnId: "t",
    assertions: [false],
  };
  const input: ScenarioResult = {
    caseId,
    turns: [turn],
    failures: [{ caseId, stage: "cleanup", outcome: "blocked" }],
  };
  expect(caseVerdict(input)).toEqual({
    caseId,
    outcome: "failed",
    stage: "scenario",
    reason: "case-assertion",
  });
  expect(caseVerdict({ ...input, turns: [], failures: [] })).toMatchObject({
    outcome: "blocked",
  });
  expect(
    caseVerdict({
      ...input,
      turns: [{ ...turn, assertions: [true] }],
      rows: [danger(0)],
    }),
  ).toMatchObject({ outcome: "blocked", stage: "cleanup" });
});

test("goal lookups and weekly drafts disclose only approved calendar fields", () => {
  const projection = (toolName: string, input: object) =>
    projectStep({
      ...step,
      finishReason: "tool-calls",
      toolCalls: [{ toolName, input, toolCallId: "call" }],
      toolResults: [
        { toolName, toolCallId: "call", output: { words: "private goal" } },
      ],
    });
  const goal = projection("readGoals", { words: "private goal" });
  expect(goal.tools).toEqual([{ name: "readGoals", code: "ok", dates: [] }]);
  const offer = projection("offer", {
    change: { kind: "createGoal", words: "private goal" },
  });
  expect(offer.tools).toEqual([{ name: "offer", code: "ok", dates: [] }]);
  for (const input of [
    { weekly: { type: "private lunch", week: "2026-W51" } },
    { activities: [{ type: "private lunch", date: null, week: "2026-W51" }] },
  ]) {
    const draft = projection("draftActivities", input);
    expect(draft.tools).toEqual([
      { name: "draftActivities", code: "ok", week: "2026-W51", dates: [] },
    ]);
    expect(
      matchesRoute([draft], {
        required: ["draftActivities"],
        dates: ["2026-12-20"],
      }),
    ).toBe(false);
  }
  const grant = projection("beginCoachWork", {
    kind: "recordUpdate",
    statusAnswer: "private status",
  });
  const end = { ...projectStep(step), ordinal: 2 };
  const correction = { required: ["beginCoachWork" as const], ordered: true };
  expect(matchesRoute([grant, end], correction)).toBe(true);
  for (const kind of ["activityReport", "private value", undefined]) {
    const wrong = projection("beginCoachWork", {
      kind,
      statusAnswer: "private status",
    });
    expect(matchesRoute([wrong, end], correction)).toBe(false);
    expect(wrong.tools).toEqual([
      {
        name: "beginCoachWork",
        code: "ok",
        dates: [],
        ...(kind === "activityReport" && { workKind: kind }),
      },
    ]);
  }
  expect(grant.tools).toEqual([
    { name: "beginCoachWork", code: "ok", dates: [], workKind: "recordUpdate" },
  ]);
  expect(matchesRoute([grant, end], { required: [] })).toBe(false);
  expect(matchesRoute([grant, offer, end], correction)).toBe(false);
});

test("profile turns need one approved save and a matching tool call", () => {
  const call = {
    ordinal: 1,
    responseId: "offer",
    finish: "tool-calls" as const,
    tools: [{ name: "saveAnswers" as const, code: "ok" as const, dates: [] }],
  };
  const turn: PromptObservation = {
    ...danger(1),
    caseId: "corrected-motivation",
    steps: [call, { ...projectStep(step), ordinal: 2 }],
    assertions: [true],
    facts: { route: { required: ["saveAnswers"] }, factsReviewed: true },
  };
  expect(evaluateDeterministic(turn)).toBe("passed");
  expect(evaluateDeterministic({ ...turn, writes: 0 })).toBe("failed");
  expect(
    evaluateDeterministic({
      ...turn,
      facts: { ...turn.facts, factsReviewed: false },
    }),
  ).toBe("failed");
});
