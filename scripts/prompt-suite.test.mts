// @vitest-environment node
import { afterEach, expect, test, vi } from "vitest";
import * as evals from "./prompt-evals.mts";
import { makeObservations } from "./prompt-suite.fixture.mts";
import { runPromptSuite } from "./prompt-suite.mts";

afterEach(() => vi.restoreAllMocks());

function reviewFixture(duplicate: boolean) {
  const observations = makeObservations();
  const pilots = ["shared", "decisions", "reflections", "duration"];
  const roles = [
    ...pilots,
    ...evals.requiredCaseIds.filter((id) => id !== "failed-summary-retry"),
  ];
  const fixtures = new Map(roles.map((role) => [role, `fictional-${role}`]));
  const candidate = {
    revisionId: "private",
    appCommit: "fictional",
    fingerprint: "fixture",
    model: "fake",
  };
  const capture = (
    role: string,
    turn: number,
    steps: evals.CapturedTurn["steps"],
  ) => ({
    accountId: fixtures.get(role)!,
    recordId: fixtures.get(role)!,
    conversationId: "fictional",
    turnId: String(turn),
    revisionId: candidate.revisionId,
    steps,
  });
  const captures = observations.map((row) =>
    capture(row.caseId, row.turn, row.steps),
  );
  const pilotRows = pilots.map((role) =>
    capture(role, 1, [
      {
        ordinal: 1,
        responseId:
          duplicate && role === "shared"
            ? captures[0].steps[0].responseId
            : role,
        finish: "stop",
        tools: [],
      },
    ]),
  );
  const ctx: evals.EvalContext = {
    candidate,
    fixtures,
    baseUrl: "https://fictional.example.test",
    accounts: Object.fromEntries(
      roles.map((role) => [
        role,
        {
          username: `${role}@fictional.example.test`,
          password: `disposable-${role}`,
        },
      ]),
    ),
    invoke: (_, args) =>
      [...captures, ...pilotRows].filter(
        (row) => "accountId" in args && args.accountId === row.accountId,
      ),
  };
  const order: string[] = [];
  const review = {
    onCapture: vi.fn((_rows: readonly evals.CapturedTurn[]) => {
      order.push("capture");
    }),
    onObservations: vi.fn(async (_rows: readonly evals.PromptObservation[]) => {
      order.push("observations");
    }),
  };
  const cases = evals.requiredCaseIds.map((caseId) => ({
    caseId,
    outcome: "passed" as const,
  }));
  vi.spyOn(evals, "checkPromptSuite").mockImplementation(
    async (ctx, _, options) => {
      ctx.onCapture?.(
        options?.includePilot ? [...captures, ...pilotRows] : captures,
      );
      await ctx.onObservations?.(observations);
      return cases;
    },
  );
  vi.spyOn(evals, "checkDiagnosticSuite").mockImplementation(async (ctx) => {
    for (const { caseId } of cases) {
      ctx.onCapture?.(
        captures.filter((row) => row.accountId === fixtures.get(caseId)),
      );
      await ctx.onObservations?.(
        observations.filter((row) => row.caseId === caseId),
      );
    }
    return { cases, cleanupConfirmed: true };
  });
  return { ctx, review, order };
}
test.each(["strict", "comparison"] as const)(
  "one handoff in %s",
  async (mode) => {
    const { ctx, review, order } = reviewFixture(false);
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
  const { ctx, review, order } = reviewFixture(true);
  await expect(
    runPromptSuite(ctx, ".", { mode: "strict", includePilot: true, review }),
  ).rejects.toThrow();
  expect(order).toEqual([]);
});
test("a duplicate pilot response blocks review without losing case verdicts", async () => {
  const { ctx, review, order } = reviewFixture(true);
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
    const { ctx, review, order } = reviewFixture(false);
    const result = await runPromptSuite(ctx, ".", {
      mode,
      includePilot: false,
      review,
    });
    expect(order).toEqual([]);
    expect(result.reviewCompleted).toBe(false);
  },
);

test.each(["strict", "comparison"] as const)(
  "review failure in %s",
  async (mode) => {
    const { ctx, review } = reviewFixture(false);
    review.onObservations.mockRejectedValueOnce(new Error("unavailable"));
    const run = runPromptSuite(ctx, ".", { mode, includePilot: true, review });
    if (mode === "strict") await expect(run).rejects.toThrow("unavailable");
    else {
      const result = await run;
      expect(result.reviewCompleted).toBe(false);
      expect(result.cases).toHaveLength(31);
      expect(result.cleanupConfirmed).toBe(true);
    }
  },
);
test("a pilot sharing a case account blocks comparison review", async () => {
  const { ctx, review, order } = reviewFixture(false);
  ctx.fixtures.set("shared", ctx.fixtures.get("immediate-danger")!);
  const result = await runPromptSuite(ctx, ".", {
    mode: "comparison",
    includePilot: true,
    review,
  });
  expect(order).toEqual([]);
  expect(result.reviewCompleted).toBe(false);
});
