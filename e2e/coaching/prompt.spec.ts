import { test } from "@playwright/test";
import {
  Scenario,
  browserCaseIds,
  discardScenario,
  observeBrowserCase,
} from "../../scripts/prompt-browser.mts";
import { caseVerdict } from "../../scripts/prompt-evals.mts";
import { caseEvidence } from "../../scripts/prompt-suite.mts";
import {
  finishCoachingCase,
  parseCoachingInput,
  trackCoachingLaunches,
  workerContext,
} from "../../scripts/prompt-playwright.mts";

if (process.env.TEST_WORKER_INDEX !== undefined)
  trackCoachingLaunches(process.env.COACHING_PROCESS_JOURNAL!);

const input = parseCoachingInput(
  JSON.parse(process.env.COACHING_RUN ?? "null"),
);
// biome-ignore lint/correctness/noEmptyPattern: Playwright requires a destructured fixture parameter.
test.afterEach(({}, info) => {
  for (const error of info.errors) {
    const frame = error.stack
      ?.split("\n")
      .find((line) => line.includes("prompt.spec.ts:") && /^\s+at /.test(line));
    error.message = "Coaching scenario did not pass.";
    error.stack = frame ? `${error.message}\n${frame}` : error.message;
    delete error.value;
    delete error.errorContext;
    delete error.cause;
  }
});
for (const caseId of browserCaseIds.filter((id) =>
  input.caseIds.includes(id),
)) {
  test(caseId, async ({ browser }, info) => {
    const ctx = workerContext(input, caseId);
    const scenario = new Scenario(ctx, browser, caseId);
    let outcome: "passed" | "failed" | "blocked" = "blocked";
    try {
      try {
        const result = await observeBrowserCase(scenario);
        const { evidence, failures } = await caseEvidence(ctx, result);
        const verdict = caseVerdict({
          ...result,
          failures,
          rows: evidence?.observations,
        });
        await info.attach("coaching-case", {
          contentType: "application/json",
          body: Buffer.from(JSON.stringify({ ...result, verdict })),
        });
        outcome = verdict.outcome;
      } finally {
        try {
          await discardScenario(scenario, new AbortController().signal);
        } finally {
          await Promise.all(
            browser.contexts().map((context) => context.close()),
          );
        }
        info.annotations.push({
          type: "coaching-cleanup",
          description: "confirmed",
        });
      }
      finishCoachingCase(input.mode, outcome, true, info);
    } catch {
      throw new Error("Coaching scenario did not pass.");
    }
  });
}
