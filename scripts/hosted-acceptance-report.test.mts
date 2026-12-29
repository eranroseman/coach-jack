import { expect, test } from "vitest";
import { formatPlaywrightReport } from "./hosted-acceptance-report.mjs";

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
    "failed shared week (pilot.spec.ts:151)",
    `  Shared-week save evidence ${evidence}`,
  ]);
});
