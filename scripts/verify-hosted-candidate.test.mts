import { expect, test } from "vitest";
import { verifyHostedCandidate } from "./verify-hosted-candidate.mjs";

const sha = "a".repeat(40);
const fingerprint = "c".repeat(64);
const run = {
  path: ".github/workflows/hosted-acceptance.yml",
  event: "workflow_dispatch",
  head_branch: "main",
  head_sha: "b".repeat(40),
  status: "completed",
  conclusion: "success",
  run_attempt: 2,
};
const evidence = {
  candidateBranch: "release-candidate",
  appCommit: sha,
  sourceCommit: sha,
  fingerprint,
  visibility: "passed",
  backfill: {
    dryRun: { eligible: 1, inserted: 0 },
    apply: { eligible: 1, inserted: 1 },
    replay: { eligible: 0, inserted: 0 },
  },
};
const logLine = (data: typeof evidence) =>
  `acceptance\t2026-12-29T00:00:00Z Hosted evidence ${JSON.stringify(data)}\n`;

test("checks the tested candidate instead of the controller's main SHA", () => {
  expect(verifyHostedCandidate(run, logLine(evidence), sha, fingerprint)).toBe(
    evidence.fingerprint,
  );
});

test.each([
  { path: ".github/workflows/tests.yml" },
  { event: "pull_request" },
  { head_branch: "candidate" },
  { status: "in_progress" },
  { conclusion: "failure" },
])("requires a successful trusted main dispatch (%j)", (change) => {
  expect(() =>
    verifyHostedCandidate(
      { ...run, ...change },
      logLine(evidence),
      sha,
      fingerprint,
    ),
  ).toThrow("successful hosted acceptance");
});

test.each([
  { candidateBranch: "" },
  { candidateBranch: "main" },
  { appCommit: run.head_sha },
  { sourceCommit: run.head_sha },
  { fingerprint: "d".repeat(64) },
  { visibility: "failed" },
])("requires evidence for the exact tested app and prompt (%j)", (change) => {
  expect(() =>
    verifyHostedCandidate(
      run,
      logLine({ ...evidence, ...change }),
      sha,
      fingerprint,
    ),
  ).toThrow("candidate");
});

test("requires one final evidence line", () => {
  for (const logs of [
    "acceptance\tHosted candidate {}\n",
    logLine(evidence).repeat(2),
    "acceptance\tHosted evidence <malformed>\n",
  ]) {
    expect(() => verifyHostedCandidate(run, logs, sha, fingerprint)).toThrow(
      "Hosted evidence",
    );
  }
});

test("ordinary main runs cannot pass as pre-merge evidence", () => {
  expect(() =>
    verifyHostedCandidate(
      { ...run, head_sha: sha },
      logLine(evidence),
      sha,
      fingerprint,
    ),
  ).toThrow("candidate");
});

test("requires hosted evidence of an actual legacy decline migration", () => {
  const backfill = {
    ...evidence.backfill,
    apply: { eligible: 1, inserted: 0 },
  };
  expect(() =>
    verifyHostedCandidate(
      run,
      logLine({ ...evidence, backfill }),
      sha,
      fingerprint,
    ),
  ).toThrow("legacy decline migration");
});
