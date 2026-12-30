import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import {
  type BenchmarkRow,
  compareHostedWorkers,
} from "./compare-hosted-workers.mts";
import { verifyHostedCandidate } from "./verify-hosted-candidate.mts";

const slug = z.string().regex(/^[\w.-]+$/);
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const model = z.string().regex(/^[\w./-]+$/);
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
const ms = z.number().int().nonnegative();
const workersSchema = z.union([z.literal(1), z.literal(2)]);
const pinSchema = z.object({
  repository: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  branch: model.refine((b) => b !== "main" && !b.startsWith("-")),
  appCommit: sha,
  fingerprint,
  model,
  providers: z.array(slug).nonempty(),
  gatewayAccount: slug,
  runnerClass: slug,
});
export type BenchmarkPin = Omit<z.infer<typeof pinSchema>, "providers"> & {
  providers: readonly string[];
};
const rowSchema = z.object({
  deployment: slug,
  appCommit: sha,
  fingerprint,
  model,
  providers: z.array(slug).nonempty(),
  workers: workersSchema,
  browserMs: ms.positive(),
  requiredCasesPassed: z.boolean(),
  cleanupPassed: z.boolean(),
  gateway429: z.null(),
});
const phaseSchema = z.object({
  workers: workersSchema,
  setupMs: ms,
  browserMs: ms.positive(),
  cleanupMs: ms,
});
const dispatchSchema = z.object({
  runId: z.string().regex(/^[1-9]\d*$/),
  attempt: z.literal(1),
});
type Dispatch = z.infer<typeof dispatchSchema>;
const trialSchema = dispatchSchema.extend({
  row: rowSchema,
  gatewayAccount: slug,
  runnerClass: slug,
  window: z.object({
    startedAt: z.iso.datetime(),
    finishedAt: z.iso.datetime(),
  }),
  timing: z.object({
    queueMs: ms,
    installMs: ms.optional(),
    jobSetupMs: ms.optional(),
    setupMs: ms,
    browserMs: ms.positive(),
    cleanupMs: ms,
  }),
});
export type BenchmarkTrial = Omit<
  z.infer<typeof trialSchema>,
  "row" | "attempt"
> & { row: BenchmarkRow; attempt: number };
type Binding = {
  repository: string;
  environment: "hosted-acceptance";
  secretName: "PILOT_KILO_API_KEY";
};
/** available attests this inference credential is bound to the dedicated account.
 * count429 must re-attest that binding for the actual invocation and return null
 * unless finalized account records cover the entire window, including upstream retries. */
export type BenchmarkStatusReader = {
  available(account: string, binding: Binding): Promise<boolean>;
  count429(
    input: Binding &
      BenchmarkTrial["window"] & {
        account: string;
        runId: string;
        attempt: number;
      },
  ): Promise<number | null>;
};
type Ports = {
  statuses: BenchmarkStatusReader;
  runTrial(
    pin: BenchmarkPin,
    workers: 1 | 2,
    onDispatch?: (dispatch: Dispatch) => void,
  ): Promise<BenchmarkTrial>;
};
function sameProviders(a: readonly string[], b: readonly string[]) {
  return JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
}
function pairsOf(trials: readonly BenchmarkTrial[]) {
  return [0, 2, 4, 6, 8].map((i) => {
    const [a, b] = trials.slice(i, i + 2).map((t) => t.row);
    return a.workers === 1
      ? { serial: a, parallel: b }
      : { serial: b, parallel: a };
  });
}
class EvidenceGap extends Error {}
class FailedTrial extends Error {}
export async function runWorkerBenchmark(pin: BenchmarkPin, ports: Ports) {
  const trials: BenchmarkTrial[] = [];
  const dispatches: Dispatch[] = [];
  const result = (status: "passed" | "failed" | "blocked", reason: string) => ({
    status,
    reason,
    trials,
    dispatches,
  });
  const binding: Binding = {
    repository: pin.repository,
    environment: "hosted-acceptance",
    secretName: "PILOT_KILO_API_KEY",
  };
  try {
    pinSchema.parse(pin);
    if (!(await ports.statuses.available(pin.gatewayAccount, binding)))
      return result(
        "blocked",
        "Dedicated inference-key binding and complete gateway attempt coverage are unavailable.",
      );
    for (const workers of [1, 2, 2, 1, 1, 2, 2, 1, 1, 2] as const) {
      let receipt: Dispatch | undefined;
      const trial: BenchmarkTrial = trialSchema.parse(
        await ports.runTrial(pin, workers, (identity) => {
          receipt = dispatchSchema.parse(identity);
          dispatches.push(receipt);
        }),
      );
      if (!receipt) dispatches.push(dispatchSchema.parse(trial));
      else if (
        receipt.runId !== trial.runId ||
        receipt.attempt !== trial.attempt
      )
        return result("blocked", "Trial does not match the dispatch receipt.");
      const { row, window, timing } = trial;
      const previous = trials.at(-1);
      if (
        trial.gatewayAccount !== pin.gatewayAccount ||
        trial.runnerClass !== pin.runnerClass ||
        row.workers !== workers ||
        row.appCommit !== pin.appCommit ||
        row.fingerprint !== pin.fingerprint ||
        row.model !== pin.model ||
        !sameProviders(row.providers, pin.providers) ||
        row.browserMs !== timing.browserMs ||
        Date.parse(window.finishedAt) <= Date.parse(window.startedAt) ||
        (previous &&
          Date.parse(previous.window.finishedAt) >
            Date.parse(window.startedAt)) ||
        trials.some(
          (t) => t.runId === trial.runId || t.row.deployment === row.deployment,
        )
      )
        return result(
          "blocked",
          "Trial identity, timing or fresh deployment could not be verified.",
        );
      trials.push(trial);
      if (!row.requiredCasesPassed || !row.cleanupPassed)
        return result("failed", "Browser acceptance or cleanup failed.");
      const count = await ports.statuses.count429({
        ...binding,
        ...window,
        account: pin.gatewayAccount,
        runId: trial.runId,
        attempt: trial.attempt,
      });
      if (count === null || !Number.isSafeInteger(count) || count < 0)
        return result(
          "blocked",
          "Finalized gateway attempt coverage is unavailable for this invocation.",
        );
      row.gateway429 = count;
      if (count > 0)
        return result("failed", "Gateway attempts included a 429.");
    }
    return compareHostedWorkers(pairsOf(trials)).eligible
      ? result("passed", "Matched browser median improved by at least 20%.")
      : result("failed", "Matched worker benchmark did not qualify.");
  } catch (error) {
    if (error instanceof FailedTrial) return result("failed", error.message);
    return result(
      "blocked",
      error instanceof EvidenceGap
        ? error.message
        : "Required exact dispatch, cleanup, timing or coverage evidence is unavailable.",
    );
  }
}

function gh(args: string[], body?: object) {
  return execFileSync("gh", args, {
    input: body && JSON.stringify(body),
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
}
function api(endpoint: string) {
  return JSON.parse(gh(["api", endpoint]));
}
function summary(logs: string, label: string) {
  const prefix = `${label} `;
  const lines = logs.split("\n").filter((l) => l.includes(prefix));
  if (lines.length !== 1)
    throw new Error("Missing or ambiguous hosted summary.");
  return JSON.parse(lines[0].slice(lines[0].indexOf(prefix) + prefix.length));
}
const stepSchema = z.object({
  name: z.string(),
  started_at: z.iso.datetime(),
  completed_at: z.iso.datetime(),
  conclusion: z.literal("success"),
});
function duration(start: string, end: string) {
  const elapsed = Date.parse(end) - Date.parse(start);
  return ms.parse(elapsed);
}
export function githubTrials(): Ports["runTrial"] {
  let controller: string | undefined;
  return async (pin, workers, onDispatch) => {
    const root = `repos/${pin.repository}`;
    const main = sha.parse(api(`${root}/branches/main`).commit.sha);
    controller ??= main;
    if (main !== controller || main === pin.appCommit)
      throw new Error("Controller or candidate pin changed.");
    if (
      api(`${root}/branches/${encodeURIComponent(pin.branch)}`).commit.sha !==
      pin.appCommit
    )
      throw new Error("Candidate branch moved.");
    const receipt = JSON.parse(
      gh(
        [
          "api",
          "-H",
          "X-GitHub-Api-Version: 2026-03-10",
          "--method",
          "POST",
          `${root}/actions/workflows/hosted-acceptance.yml/dispatches`,
          "--input",
          "-",
        ],
        {
          ref: "main",
          inputs: {
            candidate_branch: pin.branch,
            candidate_sha: pin.appCommit,
            browser_workers: String(workers),
            prompt_evals: "false",
            verify_fixture_cleanup: "true",
          },
        },
      ),
    );
    const runId = String(
      z.number().int().positive().parse(receipt.workflow_run_id),
    );
    // A new dispatch creates attempt one. A manual rerun can never replace it.
    const attempt = 1;
    onDispatch?.({ runId, attempt });
    const endpoint = `${root}/actions/runs/${runId}/attempts/${attempt}`;
    let run = api(endpoint);
    for (;;) {
      if (
        String(run.id) !== runId ||
        run.run_attempt !== attempt ||
        run.head_sha !== controller ||
        run.path !== ".github/workflows/hosted-acceptance.yml" ||
        run.head_branch !== "main" ||
        run.event !== "workflow_dispatch"
      )
        throw new Error("Wrong dispatch attempt.");
      if (run.status === "completed") break;
      if (
        !["queued", "in_progress", "requested", "waiting", "pending"].includes(
          run.status,
        )
      )
        throw new Error("Unknown workflow status.");
      await delay(15000);
      run = api(endpoint);
    }
    if (run.conclusion !== "success" && run.conclusion !== "failure")
      throw new EvidenceGap(
        "Hosted run " +
          runId +
          " attempt 1 concluded " +
          z
            .enum([
              "cancelled",
              "timed_out",
              "neutral",
              "skipped",
              "action_required",
              "stale",
              "startup_failure",
            ])
            .parse(run.conclusion) +
          "; cleanup is unconfirmed.",
      );
    const page = api(`${endpoint}/jobs?per_page=100`);
    const [job] = page.jobs;
    if (
      page.total_count !== 1 ||
      page.jobs.length !== 1 ||
      job.name !== "acceptance" ||
      String(job.run_id) !== runId ||
      job.run_attempt !== attempt ||
      job.status !== "completed" ||
      job.conclusion !== run.conclusion ||
      job.labels.length !== 1 ||
      job.labels[0] !== pin.runnerClass
    )
      throw new Error("Unverified acceptance job.");
    // Job IDs are immutable. Read only the verified attempt's job log in memory.
    const jobId = z.number().int().positive().parse(job.id);
    const logs = gh(["api", `${root}/actions/jobs/${jobId}/logs`]);
    if (run.conclusion === "failure") {
      const diagnostic = summary(logs, "Hosted trial outcome");
      if (
        diagnostic.runId !== runId ||
        diagnostic.runAttempt !== attempt ||
        diagnostic.appCommit !== pin.appCommit ||
        diagnostic.fingerprint !== pin.fingerprint ||
        diagnostic.workers !== workers
      )
        throw new EvidenceGap("Failed trial identity is unverified.");
      if (diagnostic.cleanup === "failed")
        throw new FailedTrial("Hosted fixture cleanup failed.");
      if (diagnostic.cleanup !== "confirmed")
        throw new EvidenceGap("Hosted fixture cleanup is unconfirmed.");
      if (diagnostic.outcome === "failed")
        throw new FailedTrial(
          "Hosted checks failed with fixture cleanup confirmed.",
        );
      throw new EvidenceGap(
        "Incomplete hosted evidence with fixture cleanup confirmed.",
      );
    }
    const steps = z.array(stepSchema).parse(job.steps);
    function step(matches: (name: string) => boolean) {
      const found = steps.filter((s) => matches(s.name));
      if (found.length !== 1) throw new Error("Missing or ambiguous step.");
      return found[0];
    }
    const npm = step((n) => n === "Run npm ci");
    const chromium = step(
      (n) => n === "Run npx playwright install --with-deps chromium",
    );
    const checkout = step((n) => n === "Run actions/checkout@v7");
    const node = step((n) => n === "Run actions/setup-node@v7");
    const preflight = step(
      (n) => n === "Check hosted acceptance configuration",
    );
    const invocation = step((n) =>
      n.startsWith('Run args=(--prompt-source "$GITHUB_SHA")'),
    );
    verifyHostedCandidate(run, logs, pin.appCommit, pin.fingerprint);
    const evidence = summary(logs, "Hosted evidence");
    const hostedRow = summary(logs, "Hosted worker benchmark");
    if (hostedRow?.fixtureCleanup !== "confirmed")
      throw new EvidenceGap("Hosted fixture purge is unconfirmed.");
    const row = rowSchema.parse(hostedRow);
    const phase = phaseSchema.parse(summary(logs, "Hosted phase timing"));
    // Actions step timestamps have second precision. Include the entire closing second.
    const window = {
      startedAt: invocation.started_at,
      finishedAt: new Date(
        Date.parse(invocation.completed_at) + 1000,
      ).toISOString(),
    };
    const timestamp = z.iso.datetime({ precision: 3 });
    const hostedStart = Date.parse(timestamp.parse(evidence.startedAt));
    const hostedEnd = Date.parse(timestamp.parse(evidence.finishedAt));
    if (
      hostedStart < Date.parse(window.startedAt) ||
      hostedEnd < hostedStart ||
      hostedEnd >= Date.parse(window.finishedAt) ||
      phase.setupMs + phase.browserMs + phase.cleanupMs >
        duration(window.startedAt, window.finishedAt) ||
      evidence.candidateBranch !== pin.branch ||
      evidence.gateway !== "kilo" ||
      evidence.deployment !== row.deployment ||
      evidence.model !== row.model ||
      !sameProviders(evidence.providers, row.providers) ||
      phase.workers !== workers ||
      phase.browserMs !== row.browserMs
    )
      throw new Error("Inconsistent hosted evidence.");
    return {
      runId,
      attempt,
      row,
      gatewayAccount: pin.gatewayAccount,
      runnerClass: job.labels[0],
      window,
      timing: {
        queueMs: duration(run.created_at, job.started_at),
        installMs:
          duration(npm.started_at, npm.completed_at) +
          duration(chromium.started_at, chromium.completed_at),
        jobSetupMs: [checkout, node, preflight].reduce(
          (total, s) => total + duration(s.started_at, s.completed_at),
          0,
        ),
        setupMs: phase.setupMs,
        browserMs: phase.browserMs,
        cleanupMs: phase.cleanupMs,
      },
    };
  };
}

if (import.meta.main) {
  try {
    if (process.argv.length !== 3) throw new Error();
    const pin = pinSchema.parse(
      JSON.parse(await readFile(process.argv[2], "utf8")),
    );
    const result = await runWorkerBenchmark(pin, {
      runTrial: githubTrials(),
      statuses: {
        available: async () => false,
        count429: async () => null,
      },
    });
    console.log(
      JSON.stringify({
        ...result,
        gateway429:
          result.trials.every((t) => t.row.gateway429 !== null) &&
          result.trials.length === 10
            ? result.trials.reduce((n, t) => n + (t.row.gateway429 ?? 0), 0)
            : null,
        links: result.dispatches.map(
          (t) =>
            "https://github.com/" +
            pin.repository +
            "/actions/runs/" +
            t.runId +
            "/attempts/" +
            t.attempt,
        ),
        pairs: result.trials.length === 10 ? pairsOf(result.trials) : [],
      }),
    );
    if (result.status !== "passed") process.exitCode = 1;
  } catch {
    console.error("Supply one readable redacted benchmark pin JSON file.");
    process.exitCode = 1;
  }
}
