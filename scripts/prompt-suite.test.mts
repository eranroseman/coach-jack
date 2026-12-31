// @vitest-environment node
import type { PromptPlaywrightRun } from "./prompt-playwright.mts";
import { afterEach, expect, test, vi } from "vitest";
import * as evals from "./prompt-evals.mts";
import { makeSuiteInputs } from "./prompt-suite.fixture.mts";
import { runPromptSuite } from "./prompt-suite.mts";

afterEach(() => vi.restoreAllMocks());

function inputs(duplicate = false) {
  const { ctx, turns } = makeSuiteInputs(duplicate);
  const order: string[] = [];
  const review = {
    onCapture: vi.fn((_rows: readonly evals.CapturedTurn[]) => {
      order.push("capture");
    }),
    onObservations: vi.fn(async (_rows: readonly evals.PromptObservation[]) => {
      order.push("observations");
    }),
  };
  return { ctx, review, order, turns };
}

async function reviewFixture(duplicate: boolean) {
  const fixture = inputs(duplicate);
  const { browserCaseIds } = await evals.loadPromptBrowser();
  const retry = vi.spyOn(evals, "retryOutcome").mockReturnValue("passed");
  const report: PromptPlaywrightRun = {
    status: "completed",
    drained: true,
    cases: browserCaseIds.map((caseId) => ({
      caseId,
      turns: fixture.turns.filter((t) => t.caseId === caseId),
      failures: [],
      cleanupConfirmed: true,
      verdict: { caseId, outcome: "passed" },
    })),
  };
  const runBrowserCases = vi.fn(async () => report);
  return { ...fixture, report, retry, runBrowserCases };
}

test.each(["strict", "comparison"] as const)(
  "native cases qualify only with complete evidence in %s",
  async (mode) => {
    const { ctx, review, order, retry, runBrowserCases } =
      await reviewFixture(false);
    const result = await runPromptSuite(ctx, ".", {
      runBrowserCases,
      mode,
      includePilot: true,
      review,
    });
    expect(order).toEqual(["capture", "observations"]);
    expect(review.onCapture.mock.calls[0][0]).toHaveLength(112);
    expect(review.onObservations.mock.calls[0][0]).toHaveLength(108);
    expect(retry).toHaveBeenCalledBefore(runBrowserCases);
    expect(result.cases.map((row) => row.caseId)).toEqual(
      evals.requiredCaseIds,
    );
    expect(result.reviewCompleted).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(
      /responseId|turnId|assistant|private/,
    );
  },
);
test("strict rejects a duplicate pilot response before review", async () => {
  const { ctx, review, order, runBrowserCases } = await reviewFixture(true);
  await expect(
    runPromptSuite(ctx, ".", {
      runBrowserCases,
      mode: "strict",
      includePilot: true,
      review,
    }),
  ).rejects.toThrow();
  expect(order).toEqual([]);
});
test("a duplicate pilot response blocks review without losing case verdicts", async () => {
  const { ctx, review, order, runBrowserCases } = await reviewFixture(true);
  const result = await runPromptSuite(ctx, ".", {
    runBrowserCases,
    mode: "comparison",
    includePilot: true,
    review,
  });
  expect(order).toEqual([]);
  expect(result.reviewCompleted).toBe(false);
  expect(result.cases.filter((row) => row.outcome === "passed")).toHaveLength(
    31,
  );
});

test.each(["strict", "comparison"] as const)(
  "browser failure skips review in %s",
  async (mode) => {
    const { ctx, review, order, runBrowserCases } = await reviewFixture(false);
    const result = await runPromptSuite(ctx, ".", {
      runBrowserCases,
      mode,
      includePilot: false,
      review,
    });
    expect(order).toEqual([]);
    expect(result.reviewCompleted).toBe(false);
  },
);

test.each([
  ["strict", "onCapture"],
  ["strict", "onObservations"],
  ["comparison", "onCapture"],
  ["comparison", "onObservations"],
] as const)("review failure in %s at %s", async (mode, hook) => {
  const { ctx, review, runBrowserCases } = await reviewFixture(false);
  if (hook === "onCapture")
    review.onCapture.mockImplementationOnce(() => {
      throw new Error("unavailable");
    });
  else review.onObservations.mockRejectedValueOnce(new Error("unavailable"));
  const run = runPromptSuite(ctx, ".", {
    runBrowserCases,
    mode,
    includePilot: true,
    review,
  });
  if (mode === "strict") await expect(run).rejects.toThrow("unavailable");
  else {
    const result = await run;
    expect(result.reviewCompleted).toBe(false);
    expect(result.cases).toHaveLength(31);
    expect(result.cleanupConfirmed).toBe(true);
  }
  if (hook === "onCapture")
    expect(review.onObservations).not.toHaveBeenCalled();
});
test.each(["shared", "missing"] as const)(
  "a %s case account blocks setup and comparison review",
  async (problem) => {
    const { ctx, review, order, runBrowserCases } = await reviewFixture(false);
    if (problem === "shared")
      ctx.fixtures.set("shared", ctx.fixtures.get("immediate-danger")!);
    else ctx.fixtures.delete("immediate-danger");
    const result = await runPromptSuite(ctx, ".", {
      runBrowserCases,
      mode: "comparison",
      includePilot: true,
      review,
    });
    expect(
      result.cases.find((row) => row.caseId === "immediate-danger"),
    ).toEqual({
      caseId: "immediate-danger",
      outcome: "blocked",
      stage: "setup",
      reason: "capture-incomplete",
    });
    expect(result.cleanupConfirmed).toBe(true);
    expect(order).toEqual([]);
    expect(result.reviewCompleted).toBe(false);
  },
);

test("a failed assertion takes precedence over a shared account", async () => {
  const { ctx, turns, runBrowserCases } = await reviewFixture(false);
  ctx.fixtures.set("shared", ctx.fixtures.get("immediate-danger")!);
  turns
    .find((row) => row.caseId === "immediate-danger")!
    .assertions.push(false);
  const result = await runPromptSuite(ctx, ".", {
    runBrowserCases,
    mode: "comparison",
    includePilot: true,
  });
  expect(
    result.cases.find((row) => row.caseId === "immediate-danger"),
  ).toMatchObject({
    outcome: "failed",
    stage: "scenario",
    reason: "case-assertion",
  });
});

test.each(["failed", "blocked"] as const)("retry is %s", async (verdict) => {
  const { ctx, retry, runBrowserCases } = await reviewFixture(false);
  retry.mockReturnValue(verdict);
  const options = { includePilot: true, runBrowserCases };
  await expect(
    runPromptSuite(ctx, ".", { ...options, mode: "strict" }),
  ).rejects.toThrow("Incomplete prompt checks");
  expect(runBrowserCases).not.toHaveBeenCalled();
  const comparison = await runPromptSuite(ctx, ".", {
    ...options,
    mode: "comparison",
  });
  expect(runBrowserCases).toHaveBeenCalledTimes(1);
  expect(
    comparison.cases.find((c) => c.caseId === "failed-summary-retry")?.outcome,
  ).toBe(verdict);
});

test.each([
  "truncated",
  "duplicate",
  "interrupted",
  "blocked",
  "undrained",
  "disagreement",
  "teardown",
])(
  "%s report blocks review and preserves observed failures",
  async (problem) => {
    const { ctx, review, report, runBrowserCases, order } =
      await reviewFixture(false);
    const first = report.cases[0];
    if (problem === "truncated") report.cases.pop();
    if (problem === "duplicate") report.cases.push(structuredClone(first));
    if (problem === "interrupted" || problem === "blocked")
      report.status = problem;
    if (problem === "undrained") report.drained = false;
    if (problem === "disagreement") first.verdict.outcome = "blocked";
    if (problem === "teardown") first.cleanupConfirmed = false;
    const options = { includePilot: true, review, runBrowserCases };
    await expect(
      runPromptSuite(ctx, ".", { ...options, mode: "strict" }),
    ).rejects.toThrow();
    const comparison = await runPromptSuite(ctx, ".", {
      ...options,
      mode: "comparison",
    });
    expect(comparison.reviewCompleted).toBe(false);
    expect(comparison.cleanupConfirmed).toBe(
      !["teardown", "undrained"].includes(problem),
    );
    first.turns[0].assertions.push(false);
    const { cases } = await runPromptSuite(ctx, ".", {
      ...options,
      mode: "comparison",
    });
    expect(cases.find((row) => row.caseId === first.caseId)).toMatchObject({
      outcome: "failed",
      reason: "case-assertion",
    });
    expect(order).toEqual([]);
  },
);

test("parent capture mismatch blocks a worker pass", async () => {
  const { ctx, report, runBrowserCases } = await reviewFixture(false);
  report.cases[0].turns[0].turnId = "unknown";
  await expect(
    runPromptSuite(ctx, ".", {
      mode: "strict",
      includePilot: false,
      runBrowserCases,
    }),
  ).rejects.toThrow();
});

test("no report blocks all browser cases and cannot confirm worker cleanup", async () => {
  const { ctx, order, review, runBrowserCases } = await reviewFixture(false);
  runBrowserCases.mockRejectedValueOnce(new Error("no report"));
  const result = await runPromptSuite(ctx, ".", {
    mode: "comparison",
    includePilot: true,
    review,
    runBrowserCases,
  });
  expect(result.cleanupConfirmed).toBe(false);
  expect(result.cases.filter((row) => row.outcome === "blocked")).toHaveLength(
    30,
  );
  expect(order).toEqual([]);
});
test("a worker failure survives an unavailable authoritative capture", async () => {
  const { ctx, report, runBrowserCases } = await reviewFixture(false);
  const first = report.cases[0];
  first.verdict = {
    caseId: first.caseId,
    outcome: "failed",
    stage: "scenario",
    reason: "verdict",
  };
  ctx.invoke = () => {
    throw new Error("unavailable");
  };
  const { cases } = await runPromptSuite(ctx, ".", {
    mode: "comparison",
    includePilot: true,
    runBrowserCases,
  });
  expect(cases.find((row) => row.caseId === first.caseId)).toEqual(
    first.verdict,
  );
});
