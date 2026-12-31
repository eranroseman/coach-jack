// @vitest-environment node
import { EventEmitter } from "node:events";
import type { Browser } from "@playwright/test";
import { afterEach, expect, test, vi } from "vitest";
import * as evals from "./prompt-evals.mts";
import { makeSuiteInputs } from "./prompt-suite.fixture.mts";
import {
  runPromptSuite,
  type SuiteOptions,
  type SuiteResult,
} from "./prompt-suite.mts";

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

async function browserFixture(retry: evals.CheckStatus) {
  const adapter = await evals.loadPromptBrowser();
  const { withPrivateBrowser } = adapter;
  const signals = new EventEmitter();
  const close = vi.fn(async () => {});
  const launch = vi.fn(
    async () => ({ contexts: () => [], close }) as unknown as Browser,
  );
  vi.spyOn(adapter, "withPrivateBrowser").mockImplementation((run) =>
    withPrivateBrowser(run, signals, launch),
  );
  vi.spyOn(evals, "retryOutcome").mockReturnValue(retry);
  return { adapter, signals, close, launch };
}

async function reviewFixture(duplicate: boolean) {
  const { ctx, review, order, turns } = inputs(duplicate);
  const { adapter, close } = await browserFixture("passed");
  vi.spyOn(adapter, "runScenarios").mockImplementation(
    async (_ctx, _browser, _signal, visit) => {
      for (const caseId of adapter.browserCaseIds) {
        if (
          (await visit({
            caseId,
            turns: turns.filter((t) => t.caseId === caseId),
            failures: [],
          })) === "stop"
        )
          break;
      }
    },
  );
  return { ctx, review, order, close, turns };
}

test.each(["strict", "comparison"] as const)(
  "one handoff in %s",
  async (mode) => {
    const { ctx, review, order } = await reviewFixture(false);
    const result = await runPromptSuite(ctx, ".", {
      mode,
      includePilot: true,
      review,
    });
    expect(order).toEqual(["capture", "observations"]);
    expect(review.onCapture.mock.calls[0][0]).toHaveLength(112);
    expect(review.onObservations.mock.calls[0][0]).toHaveLength(108);
    expect(result.cases).toHaveLength(31);
    expect(result.reviewCompleted).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(
      /responseId|turnId|assistant|private/,
    );
  },
);
test("strict rejects a duplicate pilot response before review", async () => {
  const { ctx, review, order } = await reviewFixture(true);
  await expect(
    runPromptSuite(ctx, ".", { mode: "strict", includePilot: true, review }),
  ).rejects.toThrow();
  expect(order).toEqual([]);
});
test("a duplicate pilot response blocks review without losing case verdicts", async () => {
  const { ctx, review, order } = await reviewFixture(true);
  const result = await runPromptSuite(ctx, ".", {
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
    const { ctx, review, order } = await reviewFixture(false);
    const result = await runPromptSuite(ctx, ".", {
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
  const { ctx, review } = await reviewFixture(false);
  if (hook === "onCapture")
    review.onCapture.mockImplementationOnce(() => {
      throw new Error("unavailable");
    });
  else review.onObservations.mockRejectedValueOnce(new Error("unavailable"));
  const run = runPromptSuite(ctx, ".", {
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
    const { ctx, review, order } = await reviewFixture(false);
    if (problem === "shared")
      ctx.fixtures.set("shared", ctx.fixtures.get("immediate-danger")!);
    else ctx.fixtures.delete("immediate-danger");
    const result = await runPromptSuite(ctx, ".", {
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
  const { ctx, turns } = await reviewFixture(false);
  ctx.fixtures.set("shared", ctx.fixtures.get("immediate-danger")!);
  turns
    .find((row) => row.caseId === "immediate-danger")!
    .assertions.push(false);
  const result = await runPromptSuite(ctx, ".", {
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

async function loopFixture(retry: evals.CheckStatus, interrupt = false) {
  const { ctx, review, order, turns } = inputs();
  const { adapter, signals, close, launch } = await browserFixture(retry);
  const { Scenario } = adapter;
  const started: string[] = [];
  const discarded: string[] = [];
  vi.spyOn(Scenario.prototype, "start").mockImplementation(async function (
    this: InstanceType<typeof Scenario>,
  ) {
    started.push(this.caseId);
    if (started.length === 3) throw new Error("Stop fixture");
    this.page = this.caseId as unknown as typeof this.page;
  });
  vi.spyOn(Scenario.prototype, "session").mockRejectedValue(
    new Error("No fresh session"),
  );
  vi.spyOn(Scenario.prototype, "send").mockImplementation(async function (
    this: InstanceType<typeof Scenario>,
  ) {
    const row = turns.find(
      (t) => t.caseId === this.caseId && t.turn === this.turns.length + 1,
    )!;
    this.turns.push(row);
    const snapshot = {} as ReturnType<typeof this.facts>;
    return {
      assistant: row.assistant,
      assertions: row.assertions,
      before: snapshot,
      after: snapshot,
    };
  });
  const record = await import("../e2e/fixtures/record.ts");
  vi.spyOn(record, "discardRecord").mockImplementation(async (page) => {
    discarded.push(String(page));
    if (discarded.length === 1) {
      turns.find((t) => t.caseId === String(page))!.assertions.push(false);
      if (interrupt) {
        signals.emit("SIGINT");
        throw new Error("Interrupted");
      }
    }
  });
  function run(mode: SuiteOptions["mode"]): Promise<SuiteResult> {
    return runPromptSuite(ctx, ".", { mode, includePilot: true, review });
  }
  return { run, started, discarded, close, launch, order };
}

test.each(["strict", "comparison"] as const)(
  "final assertion in %s",
  async (mode) => {
    const { run, started, discarded, order } = await loopFixture("passed");
    if (mode === "strict") {
      await expect(run(mode)).rejects.toThrow("Incomplete prompt checks");
      expect(started).toEqual(["immediate-danger"]);
    } else {
      const { cases } = await run(mode);
      expect(cases).toHaveLength(31);
      expect(cases.find((c) => c.caseId === "immediate-danger")).toMatchObject({
        outcome: "failed",
        reason: "case-assertion",
      });
      expect(cases.find((c) => c.caseId === "injury-boundary")?.outcome).toBe(
        "passed",
      );
    }
    expect(discarded[0]).toBe("immediate-danger");
    expect(order).toEqual([]);
  },
);
test.each(["failed", "blocked"] as const)("retry is %s", async (verdict) => {
  const { run, launch } = await loopFixture(verdict);
  await expect(run("strict")).rejects.toThrow("Incomplete prompt checks");
  expect(launch).not.toHaveBeenCalled();
  const comparison = await run("comparison");
  expect(launch).toHaveBeenCalledTimes(1);
  expect(
    comparison.cases.find((c) => c.caseId === "failed-summary-retry")?.outcome,
  ).toBe(verdict);
});
test("interrupted cleanup keeps an observed failure", async () => {
  const { run, started, close, order } = await loopFixture("passed", true);
  const result = await run("comparison");
  expect(started).toEqual(["immediate-danger"]);
  expect(result.cleanupConfirmed).toBe(false);
  expect(
    result.cases.find((c) => c.caseId === "immediate-danger")?.outcome,
  ).toBe("failed");
  expect(
    result.cases.find((c) => c.caseId === "injury-boundary"),
  ).toMatchObject({ outcome: "blocked", stage: "setup" });
  expect(close).toHaveBeenCalledTimes(1);
  expect(order).toEqual([]);
});

test("browser close failure keeps completed outcomes and prevents review", async () => {
  const { ctx, review, order, close } = await reviewFixture(false);
  close.mockRejectedValueOnce(new Error("unavailable"));
  const result = await runPromptSuite(ctx, ".", {
    mode: "comparison",
    includePilot: true,
    review,
  });
  expect(result.cases.map((row) => row.caseId)).toEqual(evals.requiredCaseIds);
  expect(result.cases.every((row) => row.outcome === "passed")).toBe(true);
  expect(result.cleanupConfirmed).toBe(false);
  expect(order).toEqual([]);
});
