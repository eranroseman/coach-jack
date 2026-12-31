import { expect, test } from "vitest";
import {
  activityDateMarkerSchema,
  diagnosticMarker,
  successfulMarkerSchema,
} from "../e2e/fixtures/hostedDiagnostics.ts";
import { HostedTiming } from "../e2e/fixtures/hostedTiming.ts";
import { assessBrowserCases } from "./hosted-acceptance-report.mts";

const spec = (
  title: string,
  ...results: Parameters<
    typeof assessBrowserCases
  >[0][number]["specs"][number]["tests"][number]["results"]
) => ({ title, file: "pilot.spec.ts", tests: [{ results }] });

test("matching failures are diagnostic only", () => {
  const call = {
    name: "draftActivities",
    stepIndex: 1,
    status: "MATCH_CHANGED",
  };
  const marker = { sequence: 1, calls: [call] };
  expect(diagnosticMarker([marker], 1)).toEqual([call]);
  expect(successfulMarkerSchema.safeParse(marker).success).toBe(false);
  expect(activityDateMarkerSchema.safeParse(marker).success).toBe(false);
  expect(
    diagnosticMarker(
      [{ ...marker, calls: [{ ...call, status: "private" }] }],
      1,
    ),
  ).toBe("invalid");
});

test("only the activity date trace accepts the ambiguous date refusal", () => {
  const call = {
    name: "beginCoachWork",
    stepIndex: 0,
    status: "ambiguous_activity_date",
  };
  const marker = { sequence: 9, calls: [call] };
  expect(activityDateMarkerSchema.safeParse(marker).success).toBe(true);
  expect(successfulMarkerSchema.safeParse(marker).success).toBe(false);
  expect(
    activityDateMarkerSchema.safeParse({
      ...marker,
      calls: [{ ...call, name: "draftActivities" }],
    }).success,
  ).toBe(false);
  expect(
    activityDateMarkerSchema.safeParse({
      ...marker,
      calls: [{ ...call, status: "error" }],
    }).success,
  ).toBe(false);
});

test("overlapping reply waits count once, while observed model fetch times add up", () => {
  let now = 100;
  const timing = new HostedTiming(() => now);
  now += 10;
  timing.ready();
  now += 4;
  const first = timing.waitForReply(1, "initial");
  now += 5;
  const second = timing.waitForReply(2, "initial");
  now += 15;
  first.observe({ sequence: 1, phase: "initial", durationMs: 12 });
  first.observe({ sequence: 1, phase: "initial", durationMs: 5 });
  first.finish();
  now += 10;
  second.observe({ sequence: 2, phase: "initial", durationMs: 20 });
  second.finish();
  now += 11;
  const continuation = timing.waitForReply(2, "continuation");
  continuation.observe({ sequence: 2, phase: "initial", durationMs: 99 });
  continuation.observe({ sequence: 1, phase: "continuation", durationMs: 99 });
  continuation.observe({ sequence: 2, phase: "continuation", durationMs: -1 });
  now += 7;
  expect(timing.snapshot()).toEqual({
    setupMs: 10,
    uiMs: 15,
    replyWaitMs: 37,
    gatewayFetchMs: 37,
    gatewayCalls: 3,
    repliesTimed: 2,
    replies: 3,
  });
  continuation.observe({ sequence: 2, phase: "continuation", durationMs: 6 });
  continuation.finish();
  expect(timing.snapshot()).toMatchObject({
    gatewayFetchMs: 43,
    gatewayCalls: 4,
    repliesTimed: 3,
  });
});

test.each(["passed", "timedOut"])(
  "only numeric case timings are displayed on a %s pilot run, outside the evidence",
  (status) => {
    const timing = {
      setupMs: 10,
      uiMs: 15,
      replyWaitMs: 30,
      gatewayFetchMs: 45,
      gatewayCalls: 3,
      repliesTimed: 2,
      replies: 2,
    };
    const report = (metrics: object) =>
      assessBrowserCases(
        [
          {
            specs: [
              {
                title: "week",
                file: "pilot.spec.ts",
                tests: [
                  {
                    results: [
                      {
                        status,
                        duration: 60,
                        annotations: [
                          metrics,
                          { ...metrics, uiMs: "fixture-private" },
                          { ...metrics, gatewayFetchMs: -1 },
                          { ...metrics, reply: "fixture-private" },
                        ].map((value) => ({
                          type: "coach-timing",
                          description: JSON.stringify(value),
                        })),
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
        ["week"],
      );
    const result = report(timing);
    expect(result.cases).toEqual([{ id: "week", status, durationMs: 60 }]);
    expect(result.passed).toBe(status === "passed");
    expect(result.lines).toEqual([
      `${status} week 60ms`,
      "  Case timing setup=10ms ui_other=15ms reply_wait=30ms observed_gateway_fetch_sum=45ms calls=3 replies_with_timing=2/2",
    ]);
    expect(
      report({ ...timing, gatewayFetchMs: 0, gatewayCalls: 0, repliesTimed: 0 })
        .lines[1],
    ).toContain(
      "observed_gateway_fetch_sum=unknown calls=unknown replies_with_timing=0/2",
    );
  },
);

test("the hosted report preserves only the redacted save evidence from a failed case", () => {
  const evidence = "reply=complete receipts=0 rows=1/unknown";
  const suites = [
    {
      specs: [
        {
          title: "shared week",
          file: "pilot.spec.ts",
          tests: [
            {
              results: [
                {
                  status: "failed",
                  duration: 15,
                  attachments: [{ name: "fixture-private attachment" }],
                  errors: [
                    {
                      location: {
                        file: "/fixture-private/pilot.spec.ts",
                        line: 151,
                      },
                      message: "fixture-private error",
                    },
                    {
                      location: { file: "fixture-private.ts", line: 753 },
                    },
                    { location: { line: 0 } },
                  ],
                  annotations: [
                    { type: "shared-week-save", description: evidence },
                    {
                      type: "shared-week-save",
                      description: "fixture-private annotation",
                    },
                    { type: "cleanup", description: "fixture-private cleanup" },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ];
  let details: unknown;
  const { lines, cases } = assessBrowserCases(
    suites,
    ["shared week"],
    (_cases, _diagnostic, observed) => {
      details = observed;
    },
  );
  expect(lines).toEqual([
    "failed shared week (pilot.spec.ts:151) 15ms",
    `  Shared-week save evidence ${evidence}`,
    "  Disposable browser record or context cleanup failed.",
  ]);
  expect(cases).toEqual([
    { id: "shared week", status: "failed", durationMs: 15 },
  ]);
  expect(details).toEqual({
    failures: [
      {
        id: "shared week",
        locations: [{ file: "pilot.spec.ts", line: 151 }],
        coach: [],
      },
    ],
    cleanupUnconfirmed: ["shared week"],
  });
  expect(JSON.stringify({ lines, cases, details })).not.toContain(
    "fixture-private",
  );
});

test("a failed pilot case reports ordered tool statuses and proposal state without private fields", () => {
  const observation = (value: object) => ({
    type: "coach-stage",
    description: JSON.stringify(value),
  });
  const stage = "forty-five-minute-fallback";
  let details: unknown;
  const { lines, cases, passed } = assessBrowserCases(
    [
      {
        specs: [
          {
            title: "45-minute week",
            file: "pilot.spec.ts",
            tests: [
              {
                results: [
                  {
                    status: "failed",
                    duration: 42,
                    annotations: [
                      observation({
                        stage,
                        phase: "initial",
                        calls: [
                          {
                            name: "readWeek",
                            status: "ok",
                            stepIndex: 0,
                            input: "fixture-private tool input",
                          },
                          {
                            name: "offer",
                            status: "unavailable",
                            stepIndex: 1,
                          },
                        ],
                        reply: "fixture-private reply",
                      }),
                      observation({
                        stage: "twelve-week-review",
                        phase: "continuation",
                        calls: [
                          {
                            name: "readProgress",
                            status: "invalid_continuation",
                            stepIndex: 0,
                            reason: "fixture-private mismatch",
                          },
                        ],
                      }),
                      observation({
                        stage: "shared-week-review",
                        phase: "initial",
                        calls: [
                          {
                            name: "draftActivities",
                            status: "invalid_call",
                            stepIndex: 0,
                            draftIssue: {
                              field: "minutes",
                              kind: "string",
                              value: "fixture-private minutes",
                            },
                            error: "fixture-private SDK error",
                          },
                          {
                            name: "draftActivities",
                            status: "ok",
                            stepIndex: 1,
                          },
                        ],
                      }),
                      observation({
                        stage: "shared-week-review",
                        phase: "initial",
                        calls: [
                          {
                            name: "draftActivities",
                            status: "invalid_call",
                            stepIndex: 0,
                            draftIssue: {
                              field: "fixture-private",
                              kind: "string",
                            },
                          },
                        ],
                      }),
                      observation({
                        stage: "twelve-week-partial",
                        phase: "initial",
                        calls: "missing",
                        gatewayStatus: 429,
                        response: "fixture-private gateway response",
                      }),
                      observation({
                        stage: "quick-log-advice",
                        phase: "initial",
                        calls: "missing",
                        gatewayStatus: 999,
                      }),
                      observation({ stage, proposal: "substitution" }),
                      observation({ stage, proposal: "fixture-private kind" }),
                      observation({
                        stage: "fixture-private stage",
                        proposal: "absent",
                      }),
                      observation({
                        stage,
                        phase: "initial",
                        calls: [
                          {
                            name: "fixture-private name",
                            status: "ok",
                            stepIndex: 0,
                          },
                        ],
                      }),
                      {
                        type: "coach-stage",
                        description: "fixture-private annotation",
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
    ["45-minute week"],
    (_cases, _diagnostic, observed) => {
      details = observed;
    },
  );
  expect(lines).toEqual([
    "failed 45-minute week 42ms",
    `  Coach diagnostic ${stage} initial calls=readWeek:ok@0,offer:unavailable@1`,
    "  Coach diagnostic twelve-week-review continuation calls=readProgress:invalid_continuation@0",
    "  Coach diagnostic shared-week-review initial calls=draftActivities:invalid_call@0 minutes=string,draftActivities:ok@1",
    "  Coach diagnostic twelve-week-partial initial calls=missing gateway_http=429",
    `  Coach diagnostic ${stage} proposal=substitution`,
  ]);
  expect(passed).toBe(false);
  expect(cases).toEqual([
    { id: "45-minute week", status: "failed", durationMs: 42 },
  ]);
  expect(details).toMatchObject({
    failures: [
      {
        id: "45-minute week",
        coach: [
          {
            stage,
            phase: "initial",
            calls: [
              { name: "readWeek", status: "ok", stepIndex: 0 },
              { name: "offer", status: "unavailable", stepIndex: 1 },
            ],
          },
          { stage: "twelve-week-review" },
          { stage: "shared-week-review" },
          { stage: "twelve-week-partial", gatewayStatus: 429 },
          { stage, proposal: "substitution" },
        ],
      },
    ],
  });
  expect(JSON.stringify({ lines, cases, details })).not.toContain(
    "fixture-private",
  );
});

test("one final attempt qualifies, two tests with the same title do not", () => {
  const run = (status: string) => ({ status, duration: 3 });
  const first = spec("week", run("failed"), run("passed"));
  const report = (specs: (typeof first)[]) =>
    assessBrowserCases([{ specs }], ["week"]);
  expect(report([first, spec("optional", run("passed"))])).toMatchObject({
    passed: true,
    retries: 1,
    cases: [{ id: "week", status: "passed", durationMs: 3 }],
  });
  expect(
    assessBrowserCases(
      [{ specs: [first], suites: [{ specs: [first] }] }],
      ["week"],
    ).passed,
  ).toBe(false);
  expect(
    report([{ ...first, tests: [...first.tests, ...first.tests] }]).passed,
  ).toBe(false);
  expect(report([spec("week", run("passed"), run("skipped"))]).passed).toBe(
    false,
  );
  expect(report([spec("week")]).passed).toBe(false);
  expect(report([spec("optional", run("passed"))]).passed).toBe(false);
});

test("smoke can judge a final status without a publishable duration", () => {
  const report = (status: string, duration?: number) =>
    assessBrowserCases(
      [
        {
          specs: [
            {
              title: "week",
              file: "pilot.spec.ts",
              tests: [{ results: [{ status, duration }] }],
            },
          ],
        },
      ],
      ["week"],
    );
  expect(report("passed")).toMatchObject({ passed: true, cases: null });
  for (const duration of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(report("passed", duration)).toMatchObject({
      passed: true,
      cases: null,
    });
  }
  expect(report("fixture-private status", 3)).toEqual({
    passed: false,
    retries: 0,
    lines: ["missing week"],
    cases: null,
    diagnostic: {
      failures: [],
      gaps: [{ id: "week", reason: "invalid-status" }],
    },
  });
});

test("required failures survive without a usable duration", () => {
  for (const duration of [undefined, -1, NaN, Infinity]) {
    const assessment = assessBrowserCases(
      [{ specs: [spec("week", { status: "timedOut", duration })] }],
      ["week"],
    );
    expect(assessment).toMatchObject({
      passed: false,
      cases: null,
      lines: ["timedOut week"],
      diagnostic: {
        failures: [{ id: "week", status: "timedOut" }],
        gaps: [{ id: "week", reason: "invalid-duration" }],
      },
    });
  }
});

test("only final attempts count and a duplicate differs from a missing title", () => {
  const pass = { status: "passed", duration: 0 };
  const assessment = assessBrowserCases(
    [
      {
        specs: [spec("week", { status: "failed", duration: 1 }, pass)],
        suites: [{ specs: [spec("week", pass)] }],
      },
    ],
    ["week", "login"],
  );
  expect(assessment).toMatchObject({
    passed: false,
    retries: 1,
    diagnostic: {
      failures: [],
      gaps: [
        { id: "week", reason: "duplicate" },
        { id: "login", reason: "missing" },
      ],
    },
  });
});

test.each(["skipped", "interrupted"])(
  "%s leaves a gap without a failure",
  (status) => {
    const raw = {
      status,
      duration: 3,
      attachments: [{ name: "fixture-private" }],
    };
    const assessment = assessBrowserCases(
      [{ specs: [spec("week", raw), spec("fixture-private", raw)] }],
      ["week"],
    );
    expect(assessment.passed).toBe(false);
    expect(assessment.diagnostic).toEqual({
      failures: [],
      gaps: [{ id: "week", reason: status }],
    });
    expect(JSON.stringify(assessment)).not.toContain("fixture-private");
  },
);

test("only known titles and reasons survive", () => {
  const raw = {
    status: "fixture-private",
    duration: 2,
    attachments: [{ name: "fixture-private" }],
  };
  const a = assessBrowserCases(
    [{ specs: [spec("week", raw), spec("fixture-private", raw)] }],
    ["week"],
  );
  expect(a.diagnostic).toEqual({
    failures: [],
    gaps: [{ id: "week", reason: "invalid-status" }],
  });
  expect(JSON.stringify(a)).not.toContain("fixture-private");
});

test("the observer receives usable rows alongside ordered, deduplicated gaps", () => {
  const observed: unknown[] = [];
  const report = assessBrowserCases(
    [
      {
        specs: [
          spec("week"),
          spec("summary", { status: "failed", duration: 3 }),
          spec("week"),
          spec("week"),
        ],
      },
    ],
    ["login", "week", "summary"],
    (rows, diagnostic) => observed.push(rows, diagnostic),
  );
  expect(report.cases).toBeNull();
  expect(observed).toEqual([
    [{ id: "summary", status: "failed", durationMs: 3 }],
    {
      failures: [{ id: "summary", status: "failed" }],
      gaps: [
        { id: "login", reason: "missing" },
        { id: "week", reason: "missing" },
        { id: "week", reason: "duplicate" },
      ],
    },
  ]);
});
