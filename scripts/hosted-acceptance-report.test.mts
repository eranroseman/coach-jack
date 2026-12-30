import { expect, test } from "vitest";
import { assessBrowserCases } from "./hosted-acceptance-report.mjs";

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
                      location: { line: 151 },
                      message: "fixture-private error",
                    },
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
  const { lines, cases } = assessBrowserCases(suites, ["shared week"]);
  expect(lines).toEqual([
    "failed shared week (pilot.spec.ts:151) 15ms",
    `  Shared-week save evidence ${evidence}`,
    "  Disposable browser record or context cleanup failed.",
  ]);
  expect(cases).toEqual([
    { id: "shared week", status: "failed", durationMs: 15 },
  ]);
  expect(JSON.stringify({ lines, cases })).not.toContain("fixture-private");
});

test("a failed pilot case reports ordered tool statuses and proposal state without private fields", () => {
  const observation = (value: object) => ({
    type: "coach-stage",
    description: JSON.stringify(value),
  });
  const stage = "forty-five-minute-fallback";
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
  );
  expect(lines).toEqual([
    "failed 45-minute week 42ms",
    `  Coach diagnostic ${stage} initial calls=readWeek:ok@0,offer:unavailable@1`,
    "  Coach diagnostic twelve-week-review continuation calls=readProgress:invalid_continuation@0",
    "  Coach diagnostic shared-week-review initial calls=draftActivities:invalid_call@0,draftActivities:ok@1",
    "  Coach diagnostic twelve-week-partial initial calls=missing gateway_http=429",
    `  Coach diagnostic ${stage} proposal=substitution`,
  ]);
  expect(passed).toBe(false);
  expect(cases).toEqual([
    { id: "45-minute week", status: "failed", durationMs: 42 },
  ]);
  expect(JSON.stringify({ lines, cases })).not.toContain("fixture-private");
});

test("one final attempt qualifies, two tests with the same title do not", () => {
  const run = (status: string) => ({ status, duration: 3 });
  const spec = (title: string, ...results: ReturnType<typeof run>[]) => ({
    title,
    file: "pilot.spec.ts",
    tests: [{ results }],
  });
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
    lines: ["missing week 3ms"],
    cases: null,
  });
});
