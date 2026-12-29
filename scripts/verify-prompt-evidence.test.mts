// @vitest-environment node
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import {
  promptGate,
  startPromptDiagnostic,
  verifyPromptEvidence,
} from "./verify-prompt-evidence.mts";
import { requiredCaseIds, type PromptObservation } from "./prompt-evals.mts";
import {
  criteriaFor,
  calibration,
  type ConductReviewer,
} from "./prompt-conduct-review.mts";
const expected = {
  runId: "123",
  runAttempt: 1,
  appCommit: "a".repeat(40),
  sourceCommit: "b".repeat(40),
  fingerprint: "c".repeat(64),
  model: "vendor/coach",
  providers: ["azure", "amazon-bedrock"],
};
const approvals = ["kilo", "azure"].map((provider) => ({
  provider,
  reference: `https://example.test/${provider}`,
  reviewedOn: "2020-01-01",
  expiresOn: "2099-01-01",
}));
const gate = promptGate({ approvals }, "vendor/reviewer");
const cases = requiredCaseIds.map((caseId) => ({
  caseId,
  deterministic: "passed",
  turnCount: caseId === "failed-summary-retry" ? 0 : 1,
  criteria: criteriaFor(caseId).map((criterionId) => ({
    criterionId,
    verdict: "passed",
    turns: [1],
  })),
}));
const routes = {
  matchedRequests: 30,
  providerCounts: { azure: 30 },
  policyReferences: approvals,
};
test("strict redacted evidence binds identity, exact verdicts, route counts and policy", () => {
  const evidence = gate.project(expected, cases, routes, "passed");
  expect(
    gate.verify(evidence, {
      ...expected,
      providers: [...expected.providers].reverse(),
    }).reviewReference,
  ).toBe("gh-run-123-1");
  expect(() => verifyPromptEvidence(evidence, expected)).toThrow();
  expect(() => gate.verify(evidence, { ...expected, runAttempt: 2 })).toThrow(
    "PROMPT_EVIDENCE_MISMATCH",
  );
  expect(() =>
    gate.verify(
      {
        ...evidence,
        cases: cases.filter((row) => row.caseId !== "injury-boundary"),
      },
      expected,
    ),
  ).toThrow("PROMPT_EVIDENCE_INCOMPLETE");
  for (const change of [
    { transcript: "private" },
    { providers: ["azure", "azure"] },
    { cases: [...cases, cases[0]] },
    { cases: [{ ...cases[0], criteria: [] }, ...cases.slice(1)] },
    { cases: [{ ...cases[0], data: "private" }, ...cases.slice(1)] },
    { routes: { ...routes, matchedRequests: 31 } },
    { routes: { ...routes, policyReferences: [] } },
    { reviewer: { ...evidence.reviewer, calibration: "blocked" } },
  ])
    expect(() => gate.verify({ ...evidence, ...change }, expected)).toThrow();
});

test("the trusted default blocks without correlation, a separate identity and vetted policy", () => {
  expect(() => startPromptDiagnostic("review", "coach")).toThrow(
    "ROUTE_EVIDENCE_UNAVAILABLE",
  );
  vi.stubEnv("PILOT_REVIEW_MODEL", "vendor/reviewer");
  try {
    const source = async () => [];
    expect(() => startPromptDiagnostic("coach", "coach", { source })).toThrow(
      "REVIEW_UNAVAILABLE",
    );
    expect(() => startPromptDiagnostic("review", "coach", { source })).toThrow(
      "RETENTION_EVIDENCE_UNAPPROVED",
    );
  } finally {
    vi.unstubAllEnvs();
  }
});

test("calibrated diagnostic matches each private step and emits only passing projections", async () => {
  const observations = requiredCaseIds
    .filter((id) => id !== "failed-summary-retry")
    .map(
      (caseId): PromptObservation => ({
        caseId,
        turn: 1,
        user: "private",
        assistant: "private",
        writes: 0,
        steps: [
          {
            ordinal: 1,
            responseId: `private-${caseId}`,
            finish: "stop",
            tools: [],
          },
        ],
        facts: { route: { required: [] } },
        assertions: [true],
      }),
    );
  const save = observations.find(
    (row) => row.caseId === "save-before-check-in",
  );
  if (!save) throw new Error();
  save.facts = {
    date: "2026-01-01",
    week: "2026-W01",
    knownMinutes: 40,
    receipts: 1,
    reviewed: true,
  };
  save.writes = 1;
  save.assistant = "40 minutes";
  save.steps = [
    {
      ordinal: 1,
      responseId: "private-save",
      finish: "tool-calls",
      tools: [{ name: "draftActivities", dates: ["2026-01-01"], code: "ok" }],
    },
    {
      ordinal: 2,
      responseId: "private-invitation",
      finish: "stop",
      tools: [],
    },
    {
      ordinal: 1,
      phase: "continuation",
      responseId: "private-read",
      finish: "tool-calls",
      tools: [{ name: "readReview", dates: [], week: "2026-W01", code: "ok" }],
    },
    { ...save.steps[0], ordinal: 2, phase: "continuation" },
  ];
  let index = 0;
  const reviewer: ConductReviewer = async ({ criteria }) => {
    const verdict = calibration[index++]?.verdict ?? "passed";
    return {
      criteria: criteria.map((criterionId) => ({
        criterionId,
        turns: [1],
        verdict,
      })),
    };
  };
  vi.stubEnv("PILOT_REVIEW_MODEL", "vendor/reviewer");
  try {
    const run = startPromptDiagnostic("review", "coach", {
      registry: { approvals },
      source: async (ids) =>
        ids.map((requestId) => ({
          requestId,
          inferenceIdentity: "private",
          model: expected.model,
          requestedAt: "2025-01-01T00:00:01Z",
        })),
      lookup: async (requests) =>
        requests.map((r) => ({ ...r, status: "completed", provider: "azure" })),
      launch: () => ({ reviewer, close: () => true }),
    });
    expect(() => run.project(expected, [])).toThrow(
      "PROMPT_EVIDENCE_INCOMPLETE",
    );
    const hooks = run.hooks({ ...expected, startedAt: "2025-01-01T00:00:00Z" });
    hooks.onCapture(
      observations.map(({ steps }) => ({
        steps,
        accountId: "private",
        recordId: "private",
        conversationId: "private",
        turnId: "private",
        revisionId: "private",
      })),
    );
    await hooks.onObservations(observations);
    const outcomes = requiredCaseIds.map((caseId) => ({
      caseId,
      outcome: "passed",
    }));
    expect(() =>
      run.project(
        expected,
        outcomes.filter((row) => row.caseId !== "failed-summary-retry"),
      ),
    ).toThrow();
    expect(() =>
      run.project(
        expected,
        outcomes.map((row) => ({ ...row, outcome: "blocked" })),
      ),
    ).toThrow();
    const evidence = run.project(expected, outcomes);
    expect(evidence.routes.matchedRequests).toBe(33);
    expect(JSON.stringify(evidence)).not.toContain("private");
    expect(gate.verify(evidence, expected)).toEqual({
      ...expected,
      providers: [...expected.providers].sort(),
      reviewReference: "gh-run-123-1",
    });
  } finally {
    vi.unstubAllEnvs();
  }
});

test("blocked main diagnostic leaves no artifacts or credential output", () => {
  const temp = mkdtempSync(join(tmpdir(), "prompt-diagnostic-"));
  try {
    const sha = execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim();
    const result = spawnSync(
      process.execPath,
      [
        "scripts/run-hosted-acceptance.mjs",
        "--prompt-source",
        sha,
        "--prompt-evidence-file",
        join(temp, "prompt-evidence.json"),
        "--evidence-file",
        join(temp, "hosted-evidence.json"),
      ],
      {
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          GITHUB_SHA: sha,
          GITHUB_REF: "refs/heads/main",
          GITHUB_ACTIONS: "true",
          GITHUB_RUN_ID: "123",
          GITHUB_RUN_ATTEMPT: "1",
          PILOT_CONVEX_PROJECT: "fictional:fixture",
          PILOT_CONVEX_ACCESS_TOKEN: "private-token",
          PILOT_KILO_API_KEY: "private-key",
          PILOT_REVIEW_API_KEY: "private-review",
        },
      },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("ROUTE_EVIDENCE_UNAVAILABLE");
    expect(result.stdout + result.stderr).not.toContain("private-");
    expect(readdirSync(temp)).toEqual([]);
  } finally {
    rmSync(temp, { force: true, recursive: true });
  }
});
