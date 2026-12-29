import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyHostedEvidence } from "./hosted-release-evidence.mts";

type HostedRun = {
  id?: number;
  path?: string;
  event?: string;
  head_branch?: string;
  head_sha?: string;
  status?: string;
  conclusion?: string;
  run_attempt?: number;
};

type ReleaseJob = {
  name?: string;
  status?: string;
  conclusion?: string;
};

export function verifyReleaseRun(
  run: HostedRun,
  jobs: readonly ReleaseJob[],
  expected: { runId: string; attempt: number; commit: string },
) {
  if (
    run.path !== ".github/workflows/release.yml" ||
    (run.event !== "push" && run.event !== "workflow_dispatch") ||
    run.head_branch !== "main" ||
    run.head_sha !== expected.commit ||
    String(run.id) !== expected.runId ||
    run.run_attempt !== expected.attempt ||
    run.status !== "completed" ||
    run.conclusion !== "success"
  ) {
    throw new Error(
      "Expected a successful Release attempt for the exact main commit.",
    );
  }
  const hosted = jobs.filter(({ name }) => name === "hosted");
  if (
    hosted.length !== 1 ||
    hosted[0].status !== "completed" ||
    hosted[0].conclusion !== "success"
  ) {
    throw new Error(
      "Expected a successful hosted job in that Release attempt.",
    );
  }
}

function requireSuccessfulRun(run: HostedRun) {
  if (
    run.path !== ".github/workflows/hosted-acceptance.yml" ||
    run.event !== "workflow_dispatch" ||
    run.head_branch !== "main" ||
    run.status !== "completed" ||
    run.conclusion !== "success"
  ) {
    throw new Error(
      "Expected a successful hosted acceptance dispatch on main.",
    );
  }
}

export function verifyHostedCandidate(
  run: HostedRun,
  logs: string,
  commit: string,
  fingerprint: string,
) {
  requireSuccessfulRun(run);
  const prefix = "Hosted evidence ";
  const lines = logs.split("\n").filter((line) => line.includes(prefix));
  let evidence: {
    candidateBranch?: string;
    appCommit?: string;
    sourceCommit?: string;
    fingerprint?: string;
    visibility?: string;
    backfill?: {
      dryRun?: { eligible?: number; inserted?: number };
      apply?: { eligible?: number; inserted?: number };
      replay?: { eligible?: number; inserted?: number };
    };
  };
  try {
    if (lines.length !== 1) throw new Error();
    const line = lines[0];
    evidence = JSON.parse(line.slice(line.indexOf(prefix) + prefix.length));
    if (!evidence || typeof evidence !== "object") throw new Error();
  } catch {
    throw new Error("Expected one final Hosted evidence result.");
  }
  if (
    !run.head_sha ||
    run.head_sha === commit ||
    typeof evidence.candidateBranch !== "string" ||
    !evidence.candidateBranch ||
    evidence.candidateBranch === "main" ||
    evidence.appCommit !== commit ||
    evidence.sourceCommit !== commit ||
    evidence.fingerprint !== fingerprint ||
    evidence.visibility !== "passed"
  ) {
    throw new Error(
      "Hosted evidence does not match the exact app and prompt candidate.",
    );
  }
  const { dryRun, apply, replay } = evidence.backfill ?? {};
  if (
    dryRun?.eligible !== 1 ||
    dryRun.inserted !== 0 ||
    apply?.eligible !== 1 ||
    apply.inserted !== 1 ||
    replay?.eligible !== 0 ||
    replay.inserted !== 0
  ) {
    throw new Error(
      "Missing successful hosted legacy decline migration evidence.",
    );
  }
  return evidence.fingerprint;
}

function runCommand(command: string, args: string[]) {
  try {
    return execFileSync(command, args, {
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    throw new Error(
      `Could not verify the candidate using ${command} ${args[0]}.`,
    );
  }
}

function committedCandidate(source: string) {
  const commit = runCommand("git", [
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${source}^{commit}`,
  ])
    .toString()
    .trim();
  const fingerprint = createHash("sha256")
    .update(runCommand("git", ["show", `${commit}:prompts/coach-system.md`]))
    .digest("hex");
  return { commit, fingerprint };
}

function verifyReleaseArtifact(runId: string, attempt: number, source: string) {
  const { commit, fingerprint } = committedCandidate(source);
  const endpoint = `repos/{owner}/{repo}/actions/runs/${runId}/attempts/${attempt}`;
  const run: HostedRun = JSON.parse(
    runCommand("gh", ["api", endpoint]).toString(),
  );
  const { jobs }: { jobs: ReleaseJob[] } = JSON.parse(
    runCommand("gh", ["api", `${endpoint}/jobs`]).toString(),
  );
  verifyReleaseRun(run, jobs, { runId, attempt, commit });
  const requiredCases: unknown = JSON.parse(
    runCommand("git", ["show", `${commit}:e2e/required-cases.json`]).toString(),
  );
  if (
    !Array.isArray(requiredCases) ||
    !requiredCases.every((title) => typeof title === "string" && title.trim())
  ) {
    throw new Error("Invalid committed hosted browser case manifest.");
  }

  const directory = mkdtempSync(join(tmpdir(), "coach-jack-release-evidence-"));
  try {
    runCommand("gh", [
      "run",
      "download",
      runId,
      "--name",
      `hosted-evidence-${attempt}`,
      "--dir",
      directory,
    ]);
    const files = readdirSync(directory);
    if (files.length !== 1 || files[0] !== "hosted-evidence.json") {
      throw new Error("Expected exactly one hosted release evidence file.");
    }
    let artifact: unknown;
    try {
      artifact = JSON.parse(readFileSync(join(directory, files[0]), "utf8"));
    } catch {
      throw new Error("Invalid hosted release evidence file.");
    }
    const evidence = verifyHostedEvidence(artifact, {
      runId,
      runAttempt: attempt,
      appCommit: commit,
      sourceCommit: commit,
      fingerprint,
      requiredCases,
    });
    console.log(
      JSON.stringify({
        runId,
        attempt,
        commit,
        fingerprint,
        passedCases: evidence.cases.length,
        backfillReplayInserted: evidence.backfill.replay.inserted,
      }),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function main(args: string[]) {
  if (args[0] === "--release") {
    const [, runId, attemptText, source] = args;
    const attempt = Number(attemptText);
    if (
      args.length !== 4 ||
      !/^[1-9]\d*$/.test(runId) ||
      !/^[1-9]\d*$/.test(attemptText) ||
      !Number.isSafeInteger(attempt) ||
      !source
    ) {
      throw new Error(
        "Usage: npm run verify:hosted -- --release <run-id> <attempt> <commit-ref>",
      );
    }
    verifyReleaseArtifact(runId, attempt, source);
    return;
  }
  const [runId, source = "HEAD", ...rest] = args;
  if (!runId || !/^[1-9]\d*$/.test(runId) || rest.length) {
    throw new Error("Usage: npm run verify:hosted -- <run-id> [candidate-ref]");
  }
  const { commit, fingerprint } = committedCandidate(source);
  const run: HostedRun = JSON.parse(
    runCommand("gh", [
      "api",
      `repos/{owner}/{repo}/actions/runs/${runId}`,
    ]).toString(),
  );
  requireSuccessfulRun(run);
  if (
    !run.run_attempt ||
    !Number.isSafeInteger(run.run_attempt) ||
    run.run_attempt < 1
  ) {
    throw new Error("Missing hosted acceptance attempt.");
  }
  const logs = runCommand("gh", [
    "run",
    "view",
    runId,
    "--attempt",
    String(run.run_attempt),
    "--log",
  ]).toString();
  verifyHostedCandidate(run, logs, commit, fingerprint);
  console.log(
    JSON.stringify({ runId, attempt: run.run_attempt, commit, fingerprint }),
  );
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(
      error instanceof Error
        ? error.message
        : "Could not verify hosted acceptance.",
    );
    process.exitCode = 1;
  }
}
