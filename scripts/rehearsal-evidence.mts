import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BackfillAssertionError } from "./hosted-backfill.mts";
import type {
  BrowserDiagnostic,
  HostedCase,
} from "./hosted-acceptance-report.mts";
import type { HostedEvidence } from "./hosted-release-evidence.mts";

type Identity = Pick<HostedEvidence, "runId" | "runAttempt" | "appCommit"> & {
  startedAt: number;
};
type Job = {
  name: string;
  run_id: number;
  run_attempt: number;
  head_sha: string;
  status: string;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
};
export function checkOutcomes(jobs: readonly Job[], identity: Identity) {
  function outcome(name: string) {
    const matches = jobs.filter((job) => job.name === `checks / ${name}`);
    const job = matches[0];
    const startedAt = Date.parse(job?.started_at ?? "");
    const completedAt = Date.parse(job?.completed_at ?? "");
    if (
      matches.length !== 1 ||
      String(job.run_id) !== identity.runId ||
      job.run_attempt !== identity.runAttempt ||
      job.head_sha !== identity.appCommit ||
      job.status !== "completed" ||
      // GitHub copies jobs into partial reruns and retains their execution timestamps.
      !(identity.startedAt <= startedAt && startedAt <= completedAt)
    )
      return "unavailable";
    return job.conclusion ?? "unavailable";
  }
  return { web: outcome("web"), "browser-smoke": outcome("browser-smoke") };
}
export function requireChecks(jobs: readonly Job[], identity: Identity) {
  const results = checkOutcomes(jobs, identity);
  if (Object.values(results).some((status) => status !== "success"))
    throw Error(
      "Current attempt needs successful web and browser-smoke checks",
    );
  return results;
}

type Cleanup = "confirmed" | "unconfirmed" | "failed";
export function hostedDiagnostic({
  cases = [],
  browserDiagnostic,
  identityVerified = false,
  identityMismatch,
  cleanup = "unconfirmed",
  backfill,
  closing,
  complete = false,
}: {
  cases?: readonly HostedCase[];
  browserDiagnostic?: BrowserDiagnostic;
  identityVerified?: boolean;
  identityMismatch?: boolean;
  cleanup?: Cleanup;
  backfill?: string;
  closing?: string;
  complete?: boolean;
}) {
  const rows = cases.map(({ id, status, durationMs }) => ({
    id,
    status,
    durationMs,
  }));
  const failed =
    identityMismatch ||
    Boolean(browserDiagnostic?.failures.length) ||
    rows.some((row) => row.status === "failed" || row.status === "timedOut") ||
    backfill === "failed" ||
    closing === "failed" ||
    cleanup === "failed";
  return {
    cases: rows,
    ...(browserDiagnostic ? { browserDiagnostic } : {}),
    backfill,
    closing,
    cleanup,
    outcome:
      (!identityVerified && !identityMismatch) ||
      (closing !== "passed" && closing !== "failed") ||
      cleanup === "unconfirmed"
        ? "blocked"
        : failed
          ? "failed"
          : complete && !browserDiagnostic?.gaps.length
            ? "passed"
            : "blocked",
  };
}

export class RehearsalAssertion extends Error {}
export function writerOutcome(error: unknown) {
  return error instanceof RehearsalAssertion ||
    error instanceof BackfillAssertionError ||
    (error instanceof Error &&
      [
        "Injected postcheck failure",
        "PROMPT_PUBLISH_MISMATCH",
        "PROMPT_LIVE_VERIFICATION_FAILED",
        "PROMPT_STAGE_MISMATCH",
        "Release state mismatch",
      ].includes(error.message))
    ? "failed"
    : "blocked";
}

// Only this run's workflow jobs and redacted diagnostic files feed the report.
// Missing artifacts can never authorize the writer or establish a pass.
function main() {
  const env = process.env;
  const identity = {
    runId: env.GITHUB_RUN_ID!,
    runAttempt: Number(env.GITHUB_RUN_ATTEMPT),
    appCommit: env.GITHUB_SHA!,
  };
  const report = process.argv[2] === "report";
  const attempt = { ...identity, startedAt: Number.NaN };
  let jobs: Job[] = [];
  try {
    const endpoint = `repos/${env.GITHUB_REPOSITORY}/actions/runs/${identity.runId}/attempts/${identity.runAttempt}`;
    function api(path: string) {
      return JSON.parse(
        execFileSync("gh", ["api", path], {
          env: { PATH: env.PATH, HOME: env.HOME, GH_TOKEN: env.GH_TOKEN },
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        }),
      );
    }
    const metadata = api(endpoint);
    if (
      String(metadata.id) === identity.runId &&
      metadata.run_attempt === identity.runAttempt &&
      metadata.head_sha === identity.appCommit &&
      typeof metadata.run_started_at === "string"
    )
      attempt.startedAt = Date.parse(metadata.run_started_at);
    const response = api(`${endpoint}/jobs?per_page=100`);
    if (
      Array.isArray(response.jobs) &&
      response.jobs.length === response.total_count
    )
      jobs = response.jobs;
  } catch {
    // Fail closed in the gate. Keep any observed failures in the final report.
  }
  if (!report) return requireChecks(jobs, attempt);
  const temp = env.RUNNER_TEMP!;
  const read = (name: string) => {
    const path = join(temp, name);
    return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
  };
  const details = read("rehearsal-details.json");
  const diagnostics = ["hosted", "transition"]
    .map((name) => read(`${name}.json.diagnostic.json`))
    .filter(Boolean);
  const checks = checkOutcomes(jobs, attempt);
  const skipped = env.WRITER === "skipped" || env.PROMOTION === "skipped";
  const cleanup =
    diagnostics.length === 0 ||
    diagnostics.some((row) => row.cleanup === "unconfirmed")
      ? "unconfirmed"
      : diagnostics.some((row) => row.cleanup === "failed")
        ? "failed"
        : "confirmed";
  const result = details ?? {
    writes: skipped
      ? {
          app: 0,
          stage: 0,
          publish: 0,
          rollback: 0,
          attempt: 0,
          receipt: 0,
          backfill: 0,
        }
      : null,
    cleanup,
    outcome:
      cleanup !== "unconfirmed" &&
      diagnostics.some((row) => row.outcome === "failed")
        ? "failed"
        : "blocked",
  };
  if (
    result.outcome === "passed" &&
    [...Object.values(checks), env.PREFLIGHT, env.HOSTED, env.WRITER].some(
      (status) => status !== "success",
    )
  )
    result.outcome = "blocked";
  writeFileSync(
    join(temp, "rehearsal-result.json"),
    JSON.stringify({
      ...result,
      ...identity,
      mode: env.REHEARSAL_MODE,
      diagnostics,
      jobs: {
        ...checks,
        preflight: env.PREFLIGHT,
        hosted: env.HOSTED,
        writer: env.WRITER,
      },
    }),
    { flag: "wx" },
  );
}
if (import.meta.main) main();
