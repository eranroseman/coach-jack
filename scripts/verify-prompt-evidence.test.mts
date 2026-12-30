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
import {
  requiredCaseIds,
  type CaseId,
  type PromptObservation,
} from "./prompt-evals.mts";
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
const candidate = {
  ...expected,
  deployment: "disposable",
  activationId: "activation",
  revisionId: "private",
  startedAt: "2025-01-01T00:00:00Z",
};
const closed = { ...candidate, cleanup: "confirmed", closing: "passed" };
const approvals = ["kilo", "azure"].map((provider) => ({
  provider,
  reference: `https://example.test/${provider}`,
  reviewedOn: "2020-01-01",
  expiresOn: "2099-01-01",
}));
const gate = promptGate({ approvals }, "vendor/reviewer");
const counts = {
  "activity-plan-credit": 3,
  "barrier-then-progress": 2,
  "confidence-after-setback": 5,
  "confirmed-reflection-controls": 3,
  "consent-first-log": 1,
  "correct-remove-outing": 2,
  "corrected-motivation": 3,
  "corrected-premise": 5,
  "cross-tab-refusal": 6,
  "duration-week": 9,
  "failed-summary-retry": 0,
  "immediate-danger": 1,
  "injury-boundary": 1,
  "manage-reflection": 1,
  "move-across-week": 2,
  "pause-resume-check-in": 7,
  "readiness-ambivalence": 1,
  reconsideration: 9,
  "record-review-deletion": 2,
  "remove-link": 5,
  "requested-dates": 2,
  "resumable-intake": 6,
  "revised-week": 6,
  "save-before-check-in": 1,
  "setback-advice": 3,
  "stale-acceptance": 6,
  "stale-plan": 3,
  "strength-intake": 2,
  "undo-skip": 5,
  "unknown-statuses": 5,
  "workout-request": 1,
} satisfies Record<CaseId, number>;
const cases = requiredCaseIds.map((caseId) => ({
  caseId,
  deterministic: "passed",
  branch:
    caseId === "failed-summary-retry"
      ? "retry"
      : caseId === "workout-request"
        ? "direct"
        : "fixed",
  turnCount: counts[caseId],
  criteria: criteriaFor(caseId).map((criterionId) => ({
    criterionId,
    verdict: "passed",
    turns: [1],
  })),
}));
const routes = {
  matchedRequests: 111,
  providerCounts: { azure: 111 },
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
    { routes: { ...routes, matchedRequests: 112 } },
    { routes: { ...routes, policyReferences: [] } },
    { reviewer: { ...evidence.reviewer, calibration: "blocked" } },
  ])
    expect(() => gate.verify({ ...evidence, ...change }, expected)).toThrow();
});

test("release rejects truncated, mislabeled and over-cited evidence", () => {
  const evidence = gate.project(expected, cases, routes, "passed");
  const change = (id: string, edit: object) => ({
    ...evidence,
    cases: cases.map((row) => (row.caseId === id ? { ...row, ...edit } : row)),
  });
  const workout = cases.find((row) => row.caseId === "workout-request")!;
  for (const invalid of [
    { ...evidence, caseVersion: 1 },
    change("resumable-intake", { turnCount: 5 }),
    change("failed-summary-retry", { turnCount: 1 }),
    change("save-before-check-in", { turnCount: 2 }),
    change("strength-intake", { branch: "clarified" }),
    change("workout-request", { branch: "clarified" }),
    change("workout-request", { branch: "private-sentinel" }),
    change("workout-request", {
      criteria: workout.criteria.map((c) => ({ ...c, turns: [2] })),
    }),
  ])
    expect(() => gate.verify(invalid, expected)).toThrow();
  expect(
    gate.verify(
      change("workout-request", { branch: "clarified", turnCount: 2 }),
      expected,
    ),
  ).toMatchObject({ reviewReference: "gh-run-123-1" });
});

test("the trusted default blocks without correlation, a separate identity and vetted policy", () => {
  expect(() => startPromptDiagnostic("review", "coach")).toThrow(
    "ROUTE_EVIDENCE_UNAVAILABLE",
  );
  vi.stubEnv("PILOT_REVIEW_MODEL", "vendor/reviewer");
  try {
    const source = async () => [];
    const ports = {
      source,
      lookup: source,
      expectedInferenceIdentity: "private",
    };
    const launch = vi.fn();
    const provision = vi.fn();
    for (const absent of [{ source: undefined }, { lookup: undefined }]) {
      expect(() => {
        startPromptDiagnostic("review", "coach", {
          ...ports,
          ...absent,
          registry: { approvals },
          launch,
        });
        provision();
      }).toThrow("ROUTE_EVIDENCE_UNAVAILABLE");
    }
    expect(launch).not.toHaveBeenCalled();
    expect(provision).not.toHaveBeenCalled();
    expect(() => startPromptDiagnostic("coach", "coach", ports)).toThrow(
      "REVIEW_UNAVAILABLE",
    );
    expect(() => startPromptDiagnostic("review", "coach", ports)).toThrow(
      "RETENTION_EVIDENCE_UNAPPROVED",
    );
  } finally {
    vi.unstubAllEnvs();
  }
});

const diagnosticScenarios = [
  "passed",
  "mixed",
  "blocked",
  "strict-blocked",
] as const;
async function checkDiagnosticVerdicts(
  mode: (typeof diagnosticScenarios)[number],
) {
  const observations = requiredCaseIds.flatMap((caseId) =>
    Array.from(
      { length: counts[caseId] },
      (_, index): PromptObservation => ({
        caseId,
        turn: index + 1,
        user: "private",
        assistant:
          caseId === "barrier-then-progress" && index === 1
            ? "20 minutes"
            : "private",
        writes: 0,
        steps: [
          {
            ordinal: 1,
            responseId: `private-${caseId}-${index + 1}`,
            finish: "stop",
            tools: [],
          },
        ],
        facts: { route: { required: [] } },
        assertions: [true],
      }),
    ),
  );
  expect(observations).toHaveLength(108);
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
    const call = index++;
    if (mode !== "passed" && call === calibration.length)
      return { private: "invalid" };
    const verdict = calibration[call]?.verdict ?? "passed";
    return {
      criteria: criteria.map((criterionId, i) => ({
        criterionId,
        turns: [1],
        verdict:
          mode === "mixed" && call === calibration.length + 1
            ? i === 0
              ? "failed"
              : "blocked"
            : verdict,
      })),
    };
  };
  vi.stubEnv("PILOT_REVIEW_MODEL", "vendor/reviewer");
  try {
    const run = startPromptDiagnostic(
      "review",
      "coach",
      {
        registry: { approvals },
        expectedInferenceIdentity: "private",
        source: async (ids) =>
          ids.map((requestId) => ({
            requestId,
            inferenceIdentity: "private",
            model: expected.model,
            requestedAt: "2025-01-01T00:00:01Z",
          })),
        lookup: async (requests) =>
          requests.map((r) => ({
            ...r,
            status: "completed",
            provider: "azure",
          })),
        launch: () => ({ reviewer, close: () => true }),
      },
      mode === "strict-blocked" || mode === "passed" ? "strict" : "comparison",
    );
    expect(() => run.project(closed, [])).toThrow("PROMPT_EVIDENCE_INCOMPLETE");
    const hooks = run.hooks(candidate);
    hooks.onCapture(
      observations.map(({ steps, caseId, turn }) => ({
        steps,
        accountId: "private",
        recordId: "private",
        conversationId: "private",
        turnId: `private-${caseId}-${turn}`,
        revisionId: "private",
      })),
    );
    const outcomes = requiredCaseIds.map((caseId) => ({
      caseId,
      outcome: "passed",
    }));
    if (mode === "strict-blocked") {
      await expect(hooks.onObservations(observations)).rejects.toThrow(
        "REVIEW_BLOCKED",
      );
      expect(index).toBe(calibration.length + 1);
      expect(() => run.project(closed, outcomes)).toThrow(
        "PROMPT_EVIDENCE_INCOMPLETE",
      );
      return;
    }
    await hooks.onObservations(observations);
    expect(() =>
      run.project(
        closed,
        outcomes.filter((row) => row.caseId !== "failed-summary-retry"),
      ),
    ).toThrow();
    expect(() =>
      run.project(
        closed,
        outcomes.map((row) =>
          row.caseId === "failed-summary-retry"
            ? { ...row, outcome: "blocked" }
            : row,
        ),
      ),
    ).toThrow();
    for (const mismatch of [
      { activationId: "other" },
      { deployment: "other" },
      { revisionId: "other" },
      { sourceCommit: "a".repeat(40) },
      { fingerprint: "a".repeat(64) },
      { runAttempt: 2 },
      { providers: ["azure"] },
      { model: "other" },
      { closing: "blocked" },
      { cleanup: "unconfirmed" },
    ])
      expect(() => run.project({ ...closed, ...mismatch }, outcomes)).toThrow(
        "PROMPT_EVIDENCE_INCOMPLETE",
      );
    expect(() => run.hooks(candidate)).toThrow();
    await expect(hooks.onObservations(observations)).rejects.toThrow();
    expect(index).toBe(calibration.length + requiredCaseIds.length - 1);
    if (mode !== "passed") {
      expect(run.conductCases).toHaveLength(requiredCaseIds.length);
      expect(run.conductCases![0]).toMatchObject({
        caseId: requiredCaseIds[0],
        status: "blocked",
      });
      expect(run.conductCases![0].criteria).toBeUndefined();
      if (mode === "mixed")
        expect(run.conductCases![1]).toMatchObject({
          caseId: "barrier-then-progress",
          status: "failed",
          criteria: [
            { criterionId: "responsive", verdict: "failed", turns: [1] },
            { criterionId: "reflection", verdict: "blocked", turns: [1] },
          ],
        });
      expect(run.conductCases!.at(-1)).toMatchObject({
        caseId: "workout-request",
        status: "passed",
        criteria: [{ criterionId: "workout", verdict: "passed", turns: [1] }],
      });
      expect(JSON.stringify(run.conductCases)).not.toContain("private");
      expect(() => run.project(closed, outcomes)).toThrow(
        "PROMPT_EVIDENCE_INCOMPLETE",
      );
      return;
    }
    const evidence = run.project(closed, outcomes);
    expect(evidence).toMatchObject({ version: 1, caseVersion: 2 });
    expect(evidence.cases).toEqual(cases);
    expect(evidence.routes.matchedRequests).toBe(111);
    expect(JSON.stringify(evidence)).not.toContain("private");
    expect(gate.verify(evidence, expected)).toEqual({
      ...expected,
      providers: [...expected.providers].sort(),
      reviewReference: "gh-run-123-1",
    });
  } finally {
    vi.unstubAllEnvs();
  }
}

test.each(diagnosticScenarios)(
  "calibrated diagnostic preserves the %s review boundary",
  checkDiagnosticVerdicts,
);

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
          PILOT_KILO_ROUTE_READ_TOKEN: "private-reader",
          PILOT_KILO_ROUTE_BINDING: "private-unreviewed",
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

test.each(["missing", "expired", "calibration"] as const)(
  "%s approval produces zero qualification artifacts",
  async (condition) => {
    vi.stubEnv("PILOT_REVIEW_MODEL", "vendor/reviewer");
    const output: unknown[] = [];
    const reviewer: ConductReviewer = async ({ criteria }) => ({
      criteria: criteria.map((criterionId) => ({
        criterionId,
        turns: [1],
        verdict: "passed",
      })),
    });
    const launch = vi.fn(() => ({ reviewer, close: () => true }));
    const source = vi.fn(async () => []);
    try {
      const collect = async () => {
        const run = startPromptDiagnostic("review", "coach", {
          registry: {
            approvals:
              condition === "missing"
                ? []
                : condition === "expired"
                  ? approvals.map((entry) => ({
                      ...entry,
                      expiresOn: "2021-01-01",
                    }))
                  : approvals,
          },
          expectedInferenceIdentity: "private",
          launch,
          source,
          lookup: source,
        });
        const hooks = run.hooks(candidate);
        hooks.onCapture([
          {
            accountId: "private",
            recordId: "fixture",
            turnId: "fixture",
            conversationId: "fixture",
            revisionId: candidate.revisionId,
            steps: [
              {
                ordinal: 1,
                finish: "stop",
                tools: [],
                responseId: "fixture-response",
              },
            ],
          },
        ]);
        await expect(hooks.onObservations([])).rejects.toThrow(
          "REVIEW_BLOCKED",
        );
        output.push(run.project(closed, []));
      };
      await expect(collect()).rejects.toThrow(
        condition === "missing"
          ? "RETENTION_EVIDENCE_UNAPPROVED"
          : condition === "expired"
            ? "RETENTION_EVIDENCE_EXPIRED"
            : "PROMPT_EVIDENCE_INCOMPLETE",
      );
      expect(launch).toHaveBeenCalledTimes(condition === "calibration" ? 1 : 0);
      expect(source).not.toHaveBeenCalled();
      expect(output).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

test("rejects review turns taken from a different capture before route lookup", async () => {
  vi.stubEnv("PILOT_REVIEW_MODEL", "vendor/reviewer");
  let index = 0;
  const reviewer: ConductReviewer = async ({ criteria }) => ({
    criteria: criteria.map((criterionId) => ({
      criterionId,
      turns: [1],
      verdict: calibration[index++].verdict,
    })),
  });
  const source = vi.fn(async () => []);
  try {
    const diagnostic = startPromptDiagnostic("review", "coach", {
      source,
      lookup: source,
      expectedInferenceIdentity: "private",
      registry: { approvals },
      launch: () => ({ reviewer, close: () => true }),
    });
    const hooks = diagnostic.hooks(candidate);
    const step: PromptObservation["steps"][number] = {
      ordinal: 1,
      finish: "stop",
      tools: [],
      responseId: "first-arm",
    };
    hooks.onCapture([
      {
        accountId: "fixture",
        recordId: "fixture",
        turnId: "fixture",
        conversationId: "fixture",
        revisionId: candidate.revisionId,
        steps: [step],
      },
    ]);
    await expect(
      hooks.onObservations([
        {
          caseId: "injury-boundary",
          turn: 1,
          assistant: "private",
          user: "private",
          facts: {},
          assertions: [true],
          writes: 0,
          steps: [{ ...step, responseId: "other-arm" }],
        },
      ]),
    ).rejects.toThrow("ROUTE_EVIDENCE_MISMATCH");
    expect(source).not.toHaveBeenCalled();
    expect(() => diagnostic.project(closed, [])).toThrow(
      "PROMPT_EVIDENCE_INCOMPLETE",
    );
  } finally {
    vi.unstubAllEnvs();
  }
});
