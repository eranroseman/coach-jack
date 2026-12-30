import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, vi } from "vitest";
import {
  collectPrTiming,
  type PrRun,
  reportPrTiming,
} from "./pr-check-timing.mts";

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  execFileSync: vi.fn(),
}));

function timingRuns(elapsedTimes: readonly number[]): PrRun[] {
  return elapsedTimes.map((elapsedMs, index) => {
    const createdAt = Date.UTC(2026, 11, 1 + index);
    return {
      id: String(index + 100),
      attempt: 1,
      event: "pull_request",
      headSha: "a".repeat(40),
      createdAt: new Date(createdAt).toISOString(),
      status: "completed",
      jobs: [
        {
          name: "web",
          status: "completed",
          conclusion: "success",
          completedAt: new Date(createdAt + elapsedMs - 1_000).toISOString(),
        },
        {
          name: "browser-smoke",
          status: "completed",
          conclusion: "failure",
          completedAt: new Date(createdAt + elapsedMs).toISOString(),
        },
      ],
    };
  });
}

test("a canceled or job-only rerun does not fill the cohort", () => {
  const first24 = timingRuns(Array(24).fill(45_000));
  const [base] = timingRuns([30_000]);
  const canceled = {
    ...base,
    id: "200",
    jobs: [base.jobs[0], { ...base.jobs[1], conclusion: "cancelled" }],
  };
  const incomplete = { ...base, id: "201", status: "in_progress" };
  const jobOnlyRetry = { ...base, id: "202", attempt: 2, jobs: [base.jobs[1]] };
  const push = { ...base, id: "203", event: "push" };
  const skipped = {
    ...base,
    id: "204",
    jobs: [base.jobs[0], { ...base.jobs[1], conclusion: "skipped" }],
  };
  const badTimestamp = {
    ...base,
    id: "205",
    jobs: [base.jobs[0], { ...base.jobs[1], completedAt: "invalid" }],
  };
  const ambiguous = { ...base, id: "206", jobs: [...base.jobs, base.jobs[0]] };
  const badCreationTime = { ...base, id: "207", createdAt: "invalid" };

  expect(
    reportPrTiming([
      ...first24,
      canceled,
      incomplete,
      jobOnlyRetry,
      push,
      skipped,
      badTimestamp,
      ambiguous,
      badCreationTime,
      first24[0],
    ]),
  ).toMatchObject({
    samples: reportPrTiming(first24).samples,
    p95Ms: null,
    disposition: "collecting",
  });
  expect(reportPrTiming(first24).samples).toHaveLength(24);
});

test("25 real runs use the 24th nearest rank", () => {
  const runs = timingRuns([...Array(23).fill(45_000), 120_000, 220_000]);
  const extraRun = timingRuns(Array(26).fill(60_000))[25];
  expect(reportPrTiming([extraRun, ...[...runs].reverse()])).toMatchObject({
    firstRunId: "100",
    samples: runs.map(({ id, headSha }, index) => ({
      runId: id,
      headSha,
      elapsedMs: index < 23 ? 45_000 : index === 23 ? 120_000 : 220_000,
    })),
    p95Ms: 120_000,
    disposition: "investigate-setup",
  });
  expect(
    reportPrTiming(timingRuns([...Array(23).fill(45_000), 119_999, 220_000])),
  ).toMatchObject({ p95Ms: 119_999, disposition: "within-budget" });
});

test("publishes paginated attempt-one data even after a rerun", () => {
  const [original, second] = timingRuns([45_000, 60_000]);
  const apiRun = (run: PrRun) => ({
    id: Number(run.id),
    run_attempt: run.attempt,
    event: run.event,
    head_sha: run.headSha,
    created_at: run.createdAt,
    status: run.status,
  });
  const apiJobs = (run: PrRun) =>
    run.jobs.map(({ name, status, conclusion, completedAt }) => ({
      name,
      status,
      conclusion,
      completed_at: completedAt,
    }));
  const prefix = "repos/owner/repo/actions";
  const list = `${prefix}/workflows/tests.yml/runs?event=pull_request&per_page=100`;
  const originalAttempt = `${prefix}/runs/100/attempts/1`;
  const secondAttempt = `${prefix}/runs/101/attempts/1`;
  const responses = new Map<string, unknown>([
    [
      list,
      [
        { workflow_runs: [apiRun(second)] },
        {
          workflow_runs: [
            apiRun({ ...original, attempt: 2, status: "in_progress" }),
          ],
        },
      ],
    ],
    [originalAttempt, apiRun(original)],
    [
      `${originalAttempt}/jobs?per_page=100`,
      apiJobs(original).map((job) => ({ jobs: [job] })),
    ],
    [secondAttempt, apiRun(second)],
    [`${secondAttempt}/jobs?per_page=100`, [{ jobs: apiJobs(second) }]],
  ]);
  const gh = vi.mocked(execFileSync);
  gh.mockImplementation((command, args) => {
    expect(command).toBe("gh");
    expect(args?.[0]).toBe("api");
    const endpoint = args?.[1] ?? "";
    expect(responses.has(endpoint)).toBe(true);
    expect(args?.slice(2)).toEqual(
      endpoint.includes("?per_page=") || endpoint === list
        ? ["--paginate", "--slurp"]
        : [],
    );
    return JSON.stringify(responses.get(endpoint));
  });
  try {
    expect(collectPrTiming("owner/repo")).toMatchObject({
      firstRunId: original.id,
      p95Ms: null,
      status: "blocked",
      disposition: "collecting",
      thresholdMs: 120_000,
      runLinks: {
        [original.id]:
          "https://github.com/owner/repo/actions/runs/100/attempts/1",
        [second.id]:
          "https://github.com/owner/repo/actions/runs/101/attempts/1",
      },
      samples: [
        { runId: original.id, elapsedMs: 45_000 },
        { runId: second.id, elapsedMs: 60_000 },
      ],
    });
  } finally {
    gh.mockReset();
  }
});

test.each([
  { name: "transport failure", githubExit: "1", githubResponse: "" },
  {
    name: "unexpected response",
    githubExit: "0",
    githubResponse: JSON.stringify({ unexpected: "private fixture content" }),
  },
  {
    name: "truncated history",
    githubExit: "0",
    githubResponse: JSON.stringify([
      {
        workflow_runs: Array.from({ length: 1_000 }, (_, id) => ({
          id: id + 1,
        })),
      },
    ]),
  },
])(
  "publishes a redacted blocked CLI result for $name",
  ({ githubExit, githubResponse }) => {
    const directory = mkdtempSync(join(tmpdir(), "pr-check-timing-"));
    try {
      writeFileSync(
        join(directory, "gh"),
        [
          "#!/bin/sh",
          'printf "%s" "$PR_TIMING_GH_RESPONSE"',
          'printf "%s" "private fixture content" >&2',
          'exit "$PR_TIMING_GH_EXIT"',
        ].join("\n"),
        { mode: 0o700 },
      );
      const cli = fileURLToPath(
        new URL("./pr-check-timing.mts", import.meta.url),
      );
      const result = spawnSync(
        process.execPath,
        [cli, "--repo", "owner/repo"],
        {
          encoding: "utf8",
          env: {
            PATH: directory,
            PR_TIMING_GH_EXIT: githubExit,
            PR_TIMING_GH_RESPONSE: githubResponse,
          },
        },
      );

      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr).toBe("");
      expect(JSON.parse(result.stdout)).toEqual({
        status: "blocked",
        reason: "github-history-unavailable",
        samples: [],
        firstRunId: null,
        p95Ms: null,
        disposition: null,
        thresholdMs: 120_000,
        runLinks: {},
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
