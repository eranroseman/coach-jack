import { expect, test } from "vitest";
import {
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
