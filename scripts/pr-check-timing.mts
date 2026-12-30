import { execFileSync } from "node:child_process";
import { z } from "zod";

const cohortSize = 25;
const thresholdMs = 120_000;
const requiredJobs = ["web", "browser-smoke"] as const;

export type PrRun = {
  id: string;
  attempt: number;
  event: string;
  headSha: string;
  createdAt: string;
  status: string;
  jobs: readonly {
    name: string;
    status: string;
    conclusion: string | null;
    completedAt: string | null;
  }[];
};

export type PrTimingReport = {
  samples: readonly { runId: string; headSha: string; elapsedMs: number }[];
  firstRunId: string | null;
  p95Ms: number | null;
  disposition: "collecting" | "within-budget" | "investigate-setup";
};

function elapsedTime(run: PrRun, createdAt: number): number | null {
  let lastCompletion = createdAt;
  for (const name of requiredJobs) {
    const matches = run.jobs.filter((job) => job.name === name);
    const [job] = matches;
    if (
      matches.length !== 1 ||
      job.status !== "completed" ||
      (job.conclusion !== "success" && job.conclusion !== "failure") ||
      job.completedAt === null
    ) {
      return null;
    }
    const completedAt = Date.parse(job.completedAt);
    if (!Number.isFinite(completedAt) || completedAt < createdAt) return null;
    lastCompletion = Math.max(lastCompletion, completedAt);
  }
  return lastCompletion - createdAt;
}

export function reportPrTiming(runs: readonly PrRun[]): PrTimingReport {
  const candidates = runs
    .filter(
      ({ attempt, event, status }) =>
        attempt === 1 && event === "pull_request" && status === "completed",
    )
    .map((run) => ({ run, createdAt: Date.parse(run.createdAt) }))
    .filter(({ createdAt }) => Number.isFinite(createdAt))
    .sort(
      (a, b) => a.createdAt - b.createdAt || a.run.id.localeCompare(b.run.id),
    );

  const samples: PrTimingReport["samples"][number][] = [];
  const sampled = new Set<string>();
  for (const { run, createdAt } of candidates) {
    if (sampled.has(run.id)) continue;
    const elapsedMs = elapsedTime(run, createdAt);
    if (elapsedMs === null) continue;
    samples.push({ runId: run.id, headSha: run.headSha, elapsedMs });
    sampled.add(run.id);
    if (samples.length === cohortSize) break;
  }

  const firstRunId = samples[0]?.runId ?? null;
  if (samples.length < cohortSize) {
    return { samples, firstRunId, p95Ms: null, disposition: "collecting" };
  }

  const durations = samples
    .map(({ elapsedMs }) => elapsedMs)
    .sort((a, b) => a - b);
  const p95Ms = durations[Math.ceil(0.95 * cohortSize) - 1];
  return {
    samples,
    firstRunId,
    p95Ms,
    disposition: p95Ms < thresholdMs ? "within-budget" : "investigate-setup",
  };
}

const runIdSchema = z.object({ id: z.number().int().positive() });
const runListSchema = z.array(
  z.object({ workflow_runs: z.array(runIdSchema) }),
);
const runAttemptSchema = runIdSchema.extend({
  run_attempt: z.literal(1),
  event: z.string(),
  head_sha: z.string(),
  created_at: z.string(),
  status: z.string(),
});
const jobsSchema = z.array(
  z.object({
    jobs: z.array(
      z.object({
        name: z.string(),
        status: z.string(),
        conclusion: z.string().nullable(),
        completed_at: z.string().nullable(),
      }),
    ),
  }),
);

function ghApi<T>(
  endpoint: string,
  schema: z.ZodType<T>,
  options: string[] = [],
) {
  try {
    const output = execFileSync("gh", ["api", endpoint, ...options], {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return schema.parse(JSON.parse(output));
  } catch {
    throw new Error(`Could not read expected GitHub data from ${endpoint}.`);
  }
}

const publishedStatus = {
  collecting: "blocked",
  "within-budget": "passed",
  "investigate-setup": "failed",
} as const;

export function collectPrTiming(repository: string) {
  const actions = `repos/${repository}/actions`;
  const pagination = ["--paginate", "--slurp"];
  const pages = ghApi(
    `${actions}/workflows/tests.yml/runs?event=pull_request&per_page=100`,
    runListSchema,
    pagination,
  );
  const listedRuns = pages.flatMap(({ workflow_runs }) => workflow_runs);
  if (listedRuns.length >= 1_000) {
    throw new Error(
      "GitHub reached its filtered run limit before the full PR history could be verified.",
    );
  }
  const ids = new Set(listedRuns.map(({ id }) => id));
  const runs: PrRun[] = [];
  for (const id of ids) {
    // A rerun can change the listing's status and attempt. Use it only for IDs.
    const endpoint = `${actions}/runs/${id}/attempts/1`;
    const run = ghApi(endpoint, runAttemptSchema);
    if (run.id !== id) {
      throw new Error(`GitHub returned a different run for ${endpoint}.`);
    }
    if (run.event !== "pull_request" || run.status !== "completed") continue;

    const jobPages = ghApi(
      `${endpoint}/jobs?per_page=100`,
      jobsSchema,
      pagination,
    );
    runs.push({
      id: String(id),
      attempt: run.run_attempt,
      event: run.event,
      headSha: run.head_sha,
      createdAt: run.created_at,
      status: run.status,
      jobs: jobPages.flatMap(({ jobs }) =>
        jobs.map(({ name, status, conclusion, completed_at }) => ({
          name,
          status,
          conclusion,
          completedAt: completed_at,
        })),
      ),
    });
  }
  const report = reportPrTiming(runs);
  return {
    ...report,
    status: publishedStatus[report.disposition],
    thresholdMs,
    runLinks: Object.fromEntries(
      report.samples.map(({ runId }) => [
        runId,
        `https://github.com/${repository}/actions/runs/${runId}/attempts/1`,
      ]),
    ),
  };
}

if (import.meta.main) {
  const [option, repository, ...extra] = process.argv.slice(2);
  if (
    option !== "--repo" ||
    !repository ||
    !/^[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+$/.test(repository) ||
    extra.length
  ) {
    console.error("Expected --repo <owner/repo>.");
    process.exitCode = 1;
  } else {
    try {
      console.log(JSON.stringify(collectPrTiming(repository), null, 2));
    } catch {
      console.log(
        JSON.stringify(
          {
            status: "blocked",
            reason: "github-history-unavailable",
            samples: [],
            firstRunId: null,
            p95Ms: null,
            disposition: null,
            thresholdMs,
            runLinks: {},
          },
          null,
          2,
        ),
      );
      process.exitCode = 1;
    }
  }
}
