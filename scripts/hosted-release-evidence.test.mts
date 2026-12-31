// @vitest-environment node
import { spawnSync } from "node:child_process";
import { expect, test } from "vitest";

import { verifyHostedEvidence } from "./hosted-release-evidence.mts";

const expected = {
  runId: "123",
  runAttempt: 2,
  appCommit: "a".repeat(40),
  sourceCommit: "b".repeat(40),
  fingerprint: "c".repeat(64),
  requiredCases: ["login", "week"],
};
const valid = {
  runId: expected.runId,
  runAttempt: expected.runAttempt,
  appCommit: expected.appCommit,
  sourceCommit: expected.sourceCommit,
  fingerprint: expected.fingerprint,
  version: 1,
  deployment: "acceptance-fictional",
  activationId: "activation_fixture",
  model: "vendor/model",
  providers: ["fixture"],
  startedAt: "2026-01-01T00:00:00.000Z",
  finishedAt: "2026-01-01T00:01:00.000Z",
  visibility: "passed",
  cases: [
    { id: "login", status: "passed", durationMs: 0 },
    { id: "week", status: "passed", durationMs: 20 },
  ],
  backfill: {
    dryRun: { pages: 1, eligible: 1, inserted: 0 },
    apply: { pages: 1, eligible: 1, inserted: 1 },
    replay: { pages: 1, eligible: 0, inserted: 0 },
  },
};
const [login, week] = valid.cases;

test("accepts exact evidence and refuses previous attempts or missing and duplicate cases", () => {
  expect(verifyHostedEvidence(valid, expected)).toEqual(valid);
  const invalid = [
    { runAttempt: 1 },
    { providers: ["azure", "azure"] },
    { runId: "124" },
    { appCommit: "d".repeat(40) },
    { sourceCommit: "d".repeat(40) },
    { fingerprint: "d".repeat(64) },
    { visibility: "failed" },
    ...["failed", "timedOut", "skipped", "interrupted"].map((status) => ({
      cases: [login, { ...week, status }],
    })),
    { cases: [login] },
    { cases: [login, week, week] },
    { cases: [login, { ...week, attachments: [] }] },
    { cases: [login, { ...week, durationMs: Number.POSITIVE_INFINITY }] },
    { finishedAt: "2025-01-01T00:00:00.000Z" },
    { browserDiagnostic: { failures: [], gaps: [] } },
    {
      backfill: {
        ...valid.backfill,
        replay: { pages: 1, eligible: 0, inserted: 1 },
      },
    },
    {
      backfill: {
        ...valid.backfill,
        apply: { pages: 0, eligible: 1, inserted: 1 },
      },
    },
  ];
  for (const change of invalid) {
    expect(() =>
      verifyHostedEvidence({ ...valid, ...change }, expected),
    ).toThrow();
  }
});

test("release timestamps use canonical UTC milliseconds and valid calendar dates", () => {
  for (const change of [
    {
      startedAt: "2026-01-01T00:00:00.0009Z",
      finishedAt: "2026-01-01T00:00:00.0001Z",
    },
    { startedAt: "2026-01-01T00:00:00.000+00:00" },
    { startedAt: "2026-01-01T00:00:00Z" },
    { finishedAt: "2026-02-30T00:00:00.000Z" },
  ]) {
    expect(() =>
      verifyHostedEvidence({ ...valid, ...change }, expected),
    ).toThrow();
  }
});

test("the runner rejects an evidence path outside a valid hosted CI run", () => {
  const github = {
    GITHUB_ACTIONS: "true",
    GITHUB_RUN_ID: "123",
    GITHUB_RUN_ATTEMPT: "2",
  };
  for (const [env, flags] of [
    [{ ...github, GITHUB_ACTIONS: "" }, []],
    [{ ...github, GITHUB_RUN_ID: "not-a-run" }, []],
    [{ ...github, GITHUB_RUN_ATTEMPT: "0" }, []],
    [github, ["--smoke-local"]],
    [github, ["--check-config"]],
  ] as const) {
    const result = spawnSync(
      process.execPath,
      [
        "scripts/run-hosted-acceptance.mjs",
        "--evidence-file",
        "evidence.json",
        ...flags,
      ],
      { encoding: "utf8", env },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("requires hosted GitHub Actions");
  }
});

test("release rechecks the exact inventory independently", () => {
  const extra = { ...week, id: "optional" };
  for (const cases of [
    [login, extra],
    [login, week, extra],
  ]) {
    expect(() => verifyHostedEvidence({ ...valid, cases }, expected)).toThrow(
      /exactly once/,
    );
  }
  for (const requiredCases of [[], ["login", "week", "week"]]) {
    expect(() =>
      verifyHostedEvidence(valid, { ...expected, requiredCases }),
    ).toThrow(/exactly once/);
  }
});

test("release rejects a blank required browser title even when present", () => {
  const requiredCases = ["login", " "];
  const cases = [login, { ...week, id: " " }];
  expect(() =>
    verifyHostedEvidence({ ...valid, cases }, { ...expected, requiredCases }),
  ).toThrow(/exactly once/);
});

test("release rejects browser diagnostics", () => {
  expect(() =>
    verifyHostedEvidence(
      { ...valid, browserDiagnostic: { failures: [], gaps: [] } },
      expected,
    ),
  ).toThrow();
});
