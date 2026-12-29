import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

type HostedRun = {
  path?: string;
  event?: string;
  head_branch?: string;
  head_sha?: string;
  status?: string;
  conclusion?: string;
  run_attempt?: number;
};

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

function main([runId, source = "HEAD", ...rest]: string[]) {
  if (!runId || !/^[1-9]\d*$/.test(runId) || rest.length) {
    throw new Error("Usage: npm run verify:hosted -- <run-id> [candidate-ref]");
  }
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
