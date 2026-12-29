import { expect, test } from "vitest";
import {
  assessBrowserCases,
  formatPlaywrightReport,
  projectRequiredCases,
  requiredBrowserCasesPassed,
} from "./hosted-acceptance-report.mjs";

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
  expect(formatPlaywrightReport(suites)).toEqual([
    "failed shared week (pilot.spec.ts:151) 15ms",
    `  Shared-week save evidence ${evidence}`,
    "  Disposable browser record or context cleanup failed.",
  ]);
  const projected = projectRequiredCases(suites, ["shared week"]);
  expect(projected).toEqual([
    { id: "shared week", status: "failed", durationMs: 15 },
  ]);
  expect(JSON.stringify(projected)).not.toContain("fixture-private");
});

test("a skipped or absent required case blocks the browser gate", () => {
  const suites = (status: string) => [
    {
      specs: [],
      suites: [
        {
          specs: [
            {
              title: "shared week",
              file: "pilot.spec.ts",
              tests: [
                { results: [{ status: "passed" }, { status, duration: 123 }] },
              ],
            },
          ],
        },
      ],
    },
  ];
  expect(requiredBrowserCasesPassed(suites("skipped"), ["shared week"])).toBe(
    false,
  );
  expect(requiredBrowserCasesPassed([], ["shared week"])).toBe(false);
  expect(requiredBrowserCasesPassed(suites("passed"), ["shared week"])).toBe(
    true,
  );
  expect(formatPlaywrightReport(suites("passed")).join(" ")).toContain("123ms");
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
