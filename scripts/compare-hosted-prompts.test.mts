// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, afterAll, expect, test, vi } from "vitest";
import {
  compareHostedPrompts,
  type PromptArmInput,
  type PromptArmResult,
  type PromptPairInput,
} from "./compare-hosted-prompts.mts";
import { criteriaFor } from "./prompt-conduct-review.mts";
import { validCoverage } from "./prompt-case-coverage.mts";
import {
  prepareHostedPromptDiagnostic,
  promptGate,
} from "./verify-prompt-evidence.mts";
import { requiredCaseIds } from "./prompt-evals.mts";
import { readMixedBrowserReport } from "./browser-report.fixture.mts";

let repo: string;
let input: PromptPairInput;
beforeAll(async () => {
  repo = await mkdtemp(join(tmpdir(), "paired-prompts-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: repo,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git("init", "-b", "main");
  await mkdir(join(repo, "prompts"));
  const commit = async (content: string) => {
    await writeFile(
      join(repo, "prompts/coach-system.md"),
      "{{localDate}} {{isoWeek}} " + content,
    );
    git("add", "prompts");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "commit",
      "-m",
      "fixture",
    );
    return git("rev-parse", "HEAD");
  };
  const baselineSource = await commit("Fictional baseline.\n");
  const revisedSource = await commit("Fictional revision.\n");
  input = {
    repo,
    runId: "12",
    runAttempt: 1,
    appCommit: revisedSource,
    revisedSource,
    baselineSource,
    approvedBaseline: baselineSource,
    selection: { model: "model/fixture", providers: ["azure"] },
    requiredBrowserCases: ["login", "week"],
  };
});
afterAll(async () => {
  await rm(repo, { recursive: true, force: true });
});
function arm(request: PromptArmInput): PromptArmResult {
  return {
    ...request,
    activationId: "activation",
    revisionId: "revision",
    deployment:
      request.promptSource === input.baselineSource ? "fixture-a" : "fixture-b",
    browser: "passed",
    closing: "passed",
    backfill: "passed",
    cleanup: "confirmed",
    conduct: "blocked",
    cases: requiredCaseIds.map((caseId) => ({
      caseId,
      outcome: "passed",
      private: "private.fixture.transcript",
      assistant: "synthetic-reply-marker",
      reviewer: "sentinel-review-key",
      gateway: "sentinel-route-token",
      deploymentKey: "sentinel-deploy-key",
    })),
  };
}

test("both prompts on one candidate produce only redacted outcomes", async () => {
  const run = vi.fn(async (request: PromptArmInput) => arm(request));
  const result = await compareHostedPrompts(input, run);
  expect(
    run.mock.calls.map(([{ appCommit, promptSource }]) => [
      appCommit,
      promptSource,
    ]),
  ).toEqual([
    [input.appCommit, input.baselineSource],
    [input.appCommit, input.revisedSource],
  ]);
  expect(result.baseline?.cases).toHaveLength(31);
  expect(result.revised?.cases).toHaveLength(31);
  expect(result.status).toBe("blocked");
  expect(result.revised).toMatchObject({
    deterministic: "passed",
    conduct: "blocked",
    status: "blocked",
  });
  expect(JSON.stringify(result)).not.toMatch(
    /private.fixture.transcript|synthetic-reply-marker|sentinel-/,
  );
});

test("paired cases retain allowlisted failure reasons only", async () => {
  const pair = await compareHostedPrompts(input, async (request) => {
    const observed = arm(request);
    const [first, second] = observed.cases;
    observed.cases[0] = {
      ...first,
      outcome: "failed",
      reason: "reply-failed",
    };
    observed.cases[1] = {
      ...second,
      outcome: "blocked",
      reason: "private.fixture.reason",
    } as unknown as (typeof observed.cases)[number];
    return observed;
  });
  expect(pair.revised?.cases[0]).toMatchObject({
    outcome: "failed",
    reason: "reply-failed",
  });
  expect(pair.revised?.cases[1]).not.toHaveProperty("reason");
  expect(JSON.stringify(pair)).not.toContain("private.fixture.reason");
});

test.each([
  "model",
  "deployment",
  "missing",
  "duplicate",
  "draft",
  "cleanup",
] as const)(
  "rejects %s and preserves observed baseline failures",
  async (condition) => {
    const result = await compareHostedPrompts(input, async (request) => {
      const observed = arm(request);
      if (condition === "deployment") observed.deployment = "same";
      if (request.promptSource === input.baselineSource) {
        if (condition === "model")
          observed.selection = { model: "mixed", providers: ["azure"] };
        if (condition === "missing") observed.cases.pop();
        if (condition === "duplicate") observed.cases[0] = observed.cases[1];
        if (condition === "draft" || condition === "cleanup")
          observed.cases[0] = {
            caseId: requiredCaseIds[0],
            outcome: "failed",
            stage: "scenario",
          };
        if (condition === "cleanup") observed.cleanup = "unconfirmed";
      }
      return observed;
    });
    expect(result.status).toBe(
      ["missing", "duplicate", "cleanup"].includes(condition)
        ? "blocked"
        : "failed",
    );
    expect(result.baseline?.cases).toHaveLength(31);
    if (condition === "missing")
      expect(result.baseline?.cases.at(-1)).toMatchObject({
        outcome: "blocked",
        stage: "scenario",
      });
    if (condition === "duplicate")
      expect(
        result.baseline?.cases
          .slice(0, 2)
          .map(({ outcome, stage }) => ({ outcome, stage })),
      ).toEqual([
        { outcome: "blocked", stage: "scenario" },
        { outcome: "blocked", stage: "scenario" },
      ]);
    if (condition === "cleanup")
      expect(result.revised?.cleanup).toBe("not-needed");
    if (condition === "cleanup" || condition === "draft")
      expect(result.baseline?.cases[0].outcome).toBe("failed");
  },
);

test("an unapproved baseline or mixed test revision stops before either arm", async () => {
  const run = vi.fn(async (request: PromptArmInput) => arm(request));
  expect(
    await compareHostedPrompts(
      { ...input, approvedBaseline: "0".repeat(40) },
      run,
    ),
  ).toMatchObject({ status: "blocked", code: "PROMPT_BASELINE_UNVERIFIED" });
  await compareHostedPrompts(
    { ...input, appCommit: input.baselineSource },
    run,
  );
  await compareHostedPrompts(
    {
      ...input,
      baselineSource: input.revisedSource,
      approvedBaseline: input.revisedSource,
    },
    run,
  );
  expect(run).not.toHaveBeenCalled();
});

test("a baseline outside dispatch history or an unchanged prompt cannot provision", async () => {
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: repo,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  // A detached root commit with the baseline tree has the right blob but the wrong ancestry.
  const detached = git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.test",
    "commit-tree",
    input.baselineSource + "^{tree}",
    "-m",
    "detached",
  );
  const run = vi.fn(async (request: PromptArmInput) => arm(request));
  expect(
    await compareHostedPrompts(
      { ...input, baselineSource: detached, approvedBaseline: detached },
      run,
    ),
  ).toMatchObject({ status: "blocked", code: "PROMPT_BASELINE_UNVERIFIED" });
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.test",
    "commit",
    "--allow-empty",
    "-m",
    "same prompt",
  );
  try {
    const head = git("rev-parse", "HEAD");
    expect(
      await compareHostedPrompts(
        {
          ...input,
          appCommit: head,
          revisedSource: head,
          baselineSource: input.revisedSource,
          approvedBaseline: input.revisedSource,
        },
        run,
      ),
    ).toMatchObject({ status: "blocked", code: "PROMPT_BASELINE_UNVERIFIED" });
    expect(run).not.toHaveBeenCalled();
  } finally {
    git("checkout", "--detach", input.revisedSource);
  }
});

test.each([
  ["main", {}, "PROMPT_BASELINE_UNVERIFIED"],
  [
    "other-branch",
    { GITHUB_REF: "refs/heads/other" },
    "COMPARISON_CONFIGURATION",
  ],
  ["wrong-sha", { GITHUB_SHA: "0".repeat(40) }, "COMPARISON_CONFIGURATION"],
] as const)(
  "the runner binds blocked evidence to the exact attempt without exposing subprocess details (%s)",
  async (fixture, override, code) => {
    const head = execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim();
    const file = join(repo, fixture + ".json");
    const result = spawnSync(
      process.execPath,
      ["scripts/run-hosted-acceptance.mjs", "--comparison-evidence-file", file],
      {
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          GITHUB_SHA: head,
          GITHUB_REF: "refs/heads/main",
          GITHUB_REF_PROTECTED: "false",
          GITHUB_EVENT_NAME: "workflow_dispatch",
          GITHUB_ACTIONS: "true",
          GITHUB_RUN_ID: "801",
          GITHUB_RUN_ATTEMPT: "3",
          BASELINE_PROMPT_SHA: "private.fixture.transcript",
          PILOT_BASELINE_PROMPT_SHA: head,
          PILOT_KILO_API_KEY: "fixture",
          PILOT_CONVEX_ACCESS_TOKEN: "fixture",
          PILOT_CONVEX_PROJECT: "fictional:test",
          ...override,
        },
      },
    );
    expect(result.status).toBe(1);
    const artifact = await readFile(file, "utf8");
    expect(JSON.parse(artifact)).toMatchObject({
      status: "blocked",
      code,
      appCommit: head,
      testCommit: head,
      runId: "801",
      runAttempt: 3,
    });
    expect(artifact + result.stdout + result.stderr).not.toContain(
      "private.fixture.transcript",
    );
  },
);

test.each(["violation", "unavailable"] as const)(
  "retains the actual backfill %s after confirmed cleanup",
  async (condition) => {
    const { rehearseHostedBackfill } = await import("./hosted-backfill.mts");
    const result = await compareHostedPrompts(input, async (request) => {
      const observed = arm(request);
      if (request.promptSource === input.baselineSource) {
        observed.browser = "blocked";
        observed.backfill = "blocked";
        try {
          rehearseHostedBackfill(
            () => {
              if (condition === "unavailable") throw Error("Unavailable");
              return {
                continueCursor: "",
                isDone: true,
                eligible: 1,
                inserted: 1,
              };
            },
            1,
            (status) => {
              observed.backfill = status;
            },
          );
        } catch {
          /* Record cleanup and preserve the check outcome. */
        }
      }
      return observed;
    });
    const status = condition === "violation" ? "failed" : "blocked";
    expect(result.baseline).toMatchObject({
      status,
      backfill: status,
      cleanup: "confirmed",
    });
    expect(result.status).toBe(status);
  },
);

test.each(["passed", "failed", "blocked"] as const)(
  "a failed browser still verifies candidate closure (%s)",
  async (expected) => {
    const runner = "./run-hosted-acceptance.mjs";
    const { evaluateCandidate } = await import(runner);
    const selection = { model: "model/fixture", providers: ["azure"] };
    const revision = {
      revisionId: "revision",
      sourceCommit: input.revisedSource,
      fingerprint: "a".repeat(64),
    };
    const active = { activationId: "act", revision, selection };
    const closure = vi.fn();
    const failure = Error("browser assertion");
    const options = {
      appCommit: input.appCommit,
      deployment: "fictional",
      deploy: async () => {},
      operator: {
        stage: async () => revision,
        invoke: async (name: string) => {
          if (name !== "coachPrompts:status") return active;
          if (expected === "blocked") throw Error("Missing readback");
          return {
            active,
            selection:
              expected === "failed"
                ? { ...selection, model: "different" }
                : selection,
          };
        },
      },
      browser: async () => {
        throw failure;
      },
      onClosing: closure,
    };
    await expect(evaluateCandidate(options)).rejects.toBe(failure);
    expect(closure).toHaveBeenCalledExactlyOnceWith(expected);
    const result = await compareHostedPrompts(input, async (request) => {
      const observed = arm(request);
      return {
        ...observed,
        browser: "blocked",
        browserDiagnostic: {
          failures: [{ id: "login", status: "failed" }],
          gaps: [],
        },
        closing: expected,
      };
    });
    expect(result.revised).toMatchObject({
      browser: "failed",
      closing: expected,
      status: expected === "blocked" ? "blocked" : "failed",
      deterministic: expected === "passed" ? "passed" : "blocked",
    });
    expect(result.revised?.cases.every((row) => row.outcome === "passed")).toBe(
      true,
    );
  },
);

test.each(["missing", "empty"] as const)(
  "an unverified arm preserves its browser failure with a %s neighbor while blocking the pair",
  async (neighbor) => {
    const { diagnostic } = await readMixedBrowserReport({ neighbor });
    const pair = await compareHostedPrompts(input, async (request) => ({
      ...arm(request),
      browser: "blocked",
      browserDiagnostic: diagnostic,
      activationId:
        request.promptSource === input.baselineSource
          ? "activation"
          : undefined,
    }));
    expect(pair.baseline).toMatchObject({
      browser: "failed",
      status: "failed",
      browserDiagnostic: {
        failures: [{ id: "login", status: "failed" }],
        gaps: [
          { id: "login", reason: "invalid-duration" },
          { id: "week", reason: "missing" },
        ],
      },
    });
    expect(pair.revised).toMatchObject({
      browser: "failed",
      status: "blocked",
    });
    expect(pair.status).toBe("blocked");
    expect(JSON.stringify(pair)).not.toContain("fixture-private");
  },
);

test("comparison publishes only allowlisted browser diagnostics", async () => {
  const { diagnostic } = await readMixedBrowserReport({
    neighbor: "empty",
    duration: 10,
  });
  const browserDiagnostic = {
    ...diagnostic,
    gaps: [
      ...diagnostic.gaps,
      { id: "login", reason: "fixture-private" },
      { id: "fixture-private", reason: "missing" },
    ],
    failures: [
      ...diagnostic.failures,
      { id: "fixture-private", status: "failed" },
    ],
  } as typeof diagnostic;
  const pair = await compareHostedPrompts(input, async (request) => ({
    ...arm(request),
    browser: "blocked",
    browserDiagnostic,
  }));
  expect(pair.status).toBe("failed");
  expect(pair.revised?.browserDiagnostic).toEqual({
    failures: [{ id: "login", status: "failed" }],
    gaps: [{ id: "week", reason: "missing" }],
  });
  expect(JSON.stringify(pair)).not.toContain("fixture-private");
});

test.each([
  "both",
  "missing",
  "other-arm",
  "raw-claim",
  "dirty",
  "contradictory",
] as const)(
  "paired conduct requires strictly verified projections from both closed arms (%s)",
  async (mode) => {
    const approvals = ["kilo", "azure"].map((provider) => ({
      provider,
      reference: `https://example.test/${provider}`,
      reviewedOn: "2020-01-01",
      expiresOn: "2099-01-01",
    }));
    const gate = promptGate({ approvals }, "model/review");
    const cases = requiredCaseIds.map((caseId) => {
      const branch =
        caseId === "workout-request"
          ? "direct"
          : caseId === "failed-summary-retry"
            ? "retry"
            : "fixed";
      const turnCount = Array.from({ length: 33 }, (_, n) => n).find((n) =>
        validCoverage(caseId, { branch, turnCount: n }),
      )!;
      return {
        caseId,
        branch,
        turnCount,
        deterministic: "passed",
        criteria: criteriaFor(caseId).map((criterionId) => ({
          criterionId,
          verdict: "passed",
          turns: [1],
        })),
      };
    });
    const matchedRequests = cases.reduce(
      (count, row) => count + row.turnCount,
      0,
    );
    const routes = {
      matchedRequests,
      providerCounts: { azure: matchedRequests },
      policyReferences: approvals,
    };
    const result = await compareHostedPrompts(
      input,
      async (request) => {
        const observed = arm(request);
        const revised = request.promptSource === input.revisedSource;
        if (revised && mode === "contradictory") observed.conduct = "failed";
        if (revised && mode === "dirty") observed.cleanup = "unconfirmed";
        if (revised && (mode === "raw-claim" || mode === "missing")) {
          if (mode === "raw-claim") observed.conduct = "passed";
          return observed;
        }
        observed.projectConduct = (expected) => {
          expect(expected.revisionId).toBe(observed.revisionId);
          expect(expected.activationId).toBe(observed.activationId);
          expect(expected.deployment).toBe(observed.deployment);
          return gate.project(
            {
              ...expected,
              sourceCommit:
                revised && mode === "other-arm"
                  ? input.baselineSource
                  : expected.sourceCommit,
            },
            cases,
            routes,
            "passed",
          );
        };
        return observed;
      },
      gate.verify,
    );
    const expected =
      mode === "both"
        ? "passed"
        : mode === "contradictory"
          ? "failed"
          : "blocked";
    expect(result.status).toBe(expected);
    expect(result.baseline?.review?.cases).toHaveLength(requiredCaseIds.length);
    expect(result.revised?.conduct).toBe(expected);
    if (mode !== "both") expect(result.revised?.review).toBeUndefined();
  },
);

test.each([undefined, "private-unreviewed-binding"])(
  "unavailable readers allow both deterministic arms with a fixed blocker",
  async (binding) => {
    const run = vi.fn(async (request: PromptArmInput) => {
      const preflight = prepareHostedPromptDiagnostic(
        binding,
        "private",
        "private",
        "comparison",
      );
      expect(preflight.diagnostic).toBeUndefined();
      return { ...arm(request), conductCode: preflight.code };
    });
    const pair = await compareHostedPrompts(input, run);
    expect(run).toHaveBeenCalledTimes(2);
    for (const result of [pair.baseline, pair.revised]) {
      expect(result).toMatchObject({
        deterministic: "passed",
        conduct: "blocked",
        conductCode: "ROUTE_EVIDENCE_UNAVAILABLE",
        status: "blocked",
      });
    }
    expect(JSON.stringify(pair)).not.toContain("private");
    expect(() =>
      prepareHostedPromptDiagnostic(binding, "private", "private", "strict"),
    ).toThrow("ROUTE_EVIDENCE_UNAVAILABLE");
  },
);

test.each(["confirmed", "unconfirmed"] as const)(
  "reports early and later rubric verdicts with %s cleanup",
  async (cleanup) => {
    const pair = await compareHostedPrompts(input, async (request) => ({
      ...arm(request),
      cleanup,
      conductCases: [
        { caseId: "activity-plan-credit", status: "blocked" },
        {
          caseId: "barrier-then-progress",
          branch: "fixed",
          turnCount: 2,
          status: "failed",
          criteria: [
            {
              criterionId: "responsive",
              verdict: "failed",
              turns: [1],
              private: "private",
            },
            { criterionId: "reflection", verdict: "blocked", turns: [2] },
          ],
        },
        {
          caseId: "workout-request",
          branch: "direct",
          turnCount: 1,
          status: "passed",
          criteria: [{ criterionId: "workout", verdict: "passed", turns: [1] }],
        },
      ],
    }));
    expect(pair.status).toBe(cleanup === "confirmed" ? "failed" : "blocked");
    expect(pair.baseline?.conductCases).toHaveLength(31);
    expect(pair.baseline?.conductCases?.[1]).toMatchObject({
      status: "failed",
      criteria: [
        { criterionId: "responsive", verdict: "failed", turns: [1] },
        { criterionId: "reflection", verdict: "blocked", turns: [2] },
      ],
    });
    expect(pair.baseline?.conductCases?.at(-1)?.status).toBe("passed");
    expect(pair.baseline?.review).toBeUndefined();
    expect(JSON.stringify(pair)).not.toContain("private");
  },
);

test.each(["confirmed", "unconfirmed"] as const)(
  "preserves explicit failed conduct without case details and %s cleanup",
  async (cleanup) => {
    const pair = await compareHostedPrompts(input, async (request) => ({
      ...arm(request),
      conduct: "failed",
      cleanup,
    }));
    const status = cleanup === "confirmed" ? "failed" : "blocked";
    expect(pair.status).toBe(status);
    expect(pair.baseline).toMatchObject({
      status,
      conduct: "failed",
      deterministic: "passed",
    });
    expect(pair.baseline?.review).toBeUndefined();
  },
);

test("comparison keeps a failure beside a gap", async () => {
  for (const neighbor of ["missing", "empty"] as const) {
    const { diagnostic } = await readMixedBrowserReport({ neighbor });
    for (const [closing, cleanup, revisionId, expected] of [
      ["passed", "confirmed", "revision", "failed"],
      ["failed", "confirmed", "revision", "failed"],
      ["blocked", "confirmed", "revision", "blocked"],
      ["passed", "unconfirmed", "revision", "blocked"],
      ["passed", "confirmed", undefined, "blocked"],
    ] as const) {
      const pair = await compareHostedPrompts(input, async (request) => ({
        ...arm(request),
        browser: "blocked",
        browserDiagnostic: diagnostic,
        closing,
        cleanup,
        revisionId,
      }));
      expect(pair.baseline).toMatchObject({
        browser: "failed",
        browserDiagnostic: {
          failures: [{ id: "login", status: "failed" }],
          gaps: [
            { id: "login", reason: "invalid-duration" },
            { id: "week", reason: "missing" },
          ],
        },
      });
      expect(pair.baseline?.status).toBe(expected);
      expect(pair.status).toBe(expected);
      expect(JSON.stringify(pair)).not.toContain("fixture-private");
    }
  }
});
test("malformed results and annotations preserve a required failure", async () => {
  const report = await readMixedBrowserReport({
    neighbor: "malformed",
    duration: 10,
  });
  expect(report).toEqual({
    cases: [{ id: "login", status: "failed", durationMs: 10 }],
    diagnostic: {
      failures: [{ id: "login", status: "failed" }],
      gaps: [
        { id: "week", reason: "missing" },
        { id: "week", reason: "duplicate" },
      ],
    },
  });
});
test("a timed failure survives an empty neighboring result", async () => {
  const { cases, diagnostic } = await readMixedBrowserReport({
    neighbor: "empty",
    duration: 10,
  });
  expect(cases).toEqual([{ id: "login", status: "failed", durationMs: 10 }]);
  const pair = await compareHostedPrompts(input, async (request) => ({
    ...arm(request),
    browser: "blocked",
    browserDiagnostic: diagnostic,
  }));
  expect(pair.status).toBe("failed");
  expect(pair.baseline?.browserDiagnostic?.gaps).toEqual([
    { id: "week", reason: "missing" },
  ]);
});
test.each([
  ["", "blocked"],
  ["a".repeat(64), "failed"],
] as const)(
  "qualifies the raw fingerprint %s",
  async (fingerprint, expected) => {
    const pair = await compareHostedPrompts(input, async (request) => ({
      ...arm(request),
      ...(request.promptSource === input.revisedSource
        ? { fingerprint }
        : { conduct: "failed" }),
    }));
    expect(pair.revised?.status).toBe(expected);
    expect(pair.status).toBe(expected);
  },
);

test("private and optional observations cannot establish browser failure", async () => {
  const pair = await compareHostedPrompts(input, async (request) => ({
    ...arm(request),
    browser: "failed",
    browserDiagnostic: {
      failures: [{ id: "fixture-private", status: "failed" }],
      gaps: [{ id: "week", reason: "missing", message: "fixture-private" }],
    },
  }));
  expect(pair.revised?.browserDiagnostic).toEqual({
    failures: [],
    gaps: [{ id: "week", reason: "missing" }],
  });
  expect(pair.revised?.browser).toBe("blocked");
  expect(JSON.stringify(pair)).not.toContain("fixture-private");
});

test.each(["activationId", "revisionId", "deployment", "selection"] as const)(
  "a malformed %s blocks qualification and remains out of evidence",
  async (field) => {
    const { diagnostic } = await readMixedBrowserReport({
      neighbor: "empty",
      duration: 10,
    });
    const result = await compareHostedPrompts(input, async (request) => ({
      ...arm(request),
      [field]:
        field === "selection" ? { model: "fixture", providers: [] } : 123,
      browserDiagnostic: diagnostic,
    }));
    expect(result.baseline?.browser).toBe("failed");
    expect(result.baseline?.status).toBe("blocked");
    expect(result.baseline).not.toHaveProperty(field);
    expect(result.status).toBe("blocked");
  },
);

test("cancelled baseline with confirmed purge does not open the revised arm", async () => {
  const controller = new AbortController();
  const runArm = vi.fn(async (request: PromptArmInput) => {
    controller.abort();
    return arm(request);
  });
  const pair = await compareHostedPrompts(
    input,
    runArm,
    undefined,
    controller.signal,
  );
  expect(runArm).toHaveBeenCalledTimes(1);
  expect(pair).toMatchObject({
    status: "blocked",
    baseline: { cleanup: "confirmed", interrupted: true },
    revised: { status: "blocked" },
  });
});

test.each(["workerCleanup", "runnerDirectory", "legacyFixture"] as const)(
  "unconfirmed %s blocks comparison without changing confirmed remote purge",
  async (field) => {
    const runArm = vi.fn(async (request: PromptArmInput) => ({
      ...arm(request),
      [field]: "unconfirmed" as const,
    }));
    const pair = await compareHostedPrompts(input, runArm);
    expect(runArm).toHaveBeenCalledTimes(1);
    expect(pair).toMatchObject({
      status: "blocked",
      baseline: { cleanup: "confirmed", [field]: "unconfirmed" },
      revised: { status: "blocked" },
    });
  },
);

test("an executed baseline case missing its attachment prevents the revised arm", async () => {
  const { parsePromptPlaywrightReport } = await import(
    "./prompt-playwright.mts"
  );
  const { runPromptSuite } = await import("./prompt-suite.mts");
  const { makeSuiteInputs } = await import("./prompt-suite.fixture.mts");
  const evals = await import("./prompt-evals.mts");
  const caseId = "immediate-danger";
  const verdict = {
    caseId,
    stage: "scenario",
    outcome: "failed",
    reason: "browser-assertion",
  };
  const attachment = {
    name: "coaching-case",
    contentType: "application/json",
    body: Buffer.from(
      JSON.stringify({ caseId, turns: [], failures: [verdict], verdict }),
    ).toString("base64"),
  };
  const specs = [
    {
      title: caseId,
      tests: [
        {
          annotations: [{ type: "coaching-cleanup", description: "confirmed" }],
          results: [{ retry: 0, status: "failed", attachments: [attachment] }],
        },
      ],
    },
    {
      title: "injury-boundary",
      tests: [
        {
          annotations: [],
          results: [{ retry: 0, status: "failed", attachments: [] }],
        },
      ],
    },
  ];
  const parsed = parsePromptPlaywrightReport({ suites: [{ specs }] }, [
    caseId,
    "injury-boundary",
  ]);
  expect(parsed.valid).toBe(false);
  expect(parsed.cases).toMatchObject([{ caseId, cleanupConfirmed: true }]);
  const retry = vi.spyOn(evals, "retryOutcome").mockReturnValue("passed");
  try {
    const suite = await runPromptSuite(makeSuiteInputs().ctx, ".", {
      mode: "comparison",
      includePilot: true,
      runBrowserCases: async () => ({
        cases: parsed.cases,
        status: parsed.valid ? "completed" : "blocked",
        drained: true,
      }),
    });
    const runArm = vi.fn(
      async (request: PromptArmInput): Promise<PromptArmResult> => ({
        ...arm(request),
        cases: suite.cases,
        reportIncomplete: !suite.reportComplete,
        workerCleanup: suite.cleanupConfirmed ? "confirmed" : "unconfirmed",
      }),
    );
    const pair = await compareHostedPrompts(input, runArm);
    expect(runArm).toHaveBeenCalledTimes(1);
    expect(pair).toMatchObject({
      status: "blocked",
      baseline: {
        cleanup: "confirmed",
        reportIncomplete: true,
        cases: expect.arrayContaining([verdict]),
      },
      revised: { status: "blocked" },
    });
  } finally {
    retry.mockRestore();
  }
});
