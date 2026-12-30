import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { githubTrials } from "./run-worker-benchmark.mts";
import { expect, test, vi } from "vitest";
import {
  runWorkerBenchmark,
  type BenchmarkTrial,
  type BenchmarkPin,
} from "./run-worker-benchmark.mts";

test("verified cleanup timing includes invite revocation, a pending purge retry and evidence purge", async () => {
  const runner = "./run-hosted-acceptance.mjs";
  const { purgeHostedFixtures } = await import(runner);
  vi.useFakeTimers();
  try {
    vi.advanceTimersByTime(10000); // Setup and browser work precede cleanup.
    let attempts = 0;
    const invoke = (name: string) => {
      if (name === "pilot:setInvite") {
        vi.advanceTimersByTime(20);
        return null;
      }
      if (name === "acceptanceEvidence:purgeConsentFixture") {
        vi.advanceTimersByTime(30);
        return ++attempts === 2;
      }
      expect(name).toBe("acceptanceEvidence:purge");
      vi.advanceTimersByTime(10);
      return true;
    };
    const result = purgeHostedFixtures(
      invoke,
      new Map([["fixture", "fictional"]]),
    );
    expect(attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(await result).toEqual({ clean: true, elapsedMs: 590 });
    expect(attempts).toBe(2);
  } finally {
    vi.useRealTimers();
  }
});

const pin: BenchmarkPin = {
  repository: "fixture/project",
  branch: "candidate",
  appCommit: "a".repeat(40),
  fingerprint: "b".repeat(64),
  model: "fixture/model",
  providers: ["test"],
  gatewayAccount: "dedicated",
  runnerClass: "ubuntu-latest",
};
function fixture(
  change?: (trial: BenchmarkTrial) => void,
  count: number | null = 0,
) {
  const order: number[] = [];
  let active = 0,
    peak = 0;
  const statuses = {
    available: vi.fn(async () => true),
    count429: vi.fn(async () => count),
  };
  const runTrial = vi.fn(async (_: BenchmarkPin, workers: 1 | 2) => {
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    order.push(workers);
    const browserMs = workers === 1 ? 100000 : 80000;
    const time = Date.UTC(2026, 0, 1, order.length);
    const trial = {
      runId: String(order.length),
      attempt: 1,
      gatewayAccount: pin.gatewayAccount,
      runnerClass: pin.runnerClass,
      window: {
        startedAt: new Date(time).toISOString(),
        finishedAt: new Date(time + 200000).toISOString(),
      },
      timing: {
        queueMs: 1000,
        setupMs: 100,
        browserMs,
        cleanupMs: 100,
      },
      row: {
        deployment: `test-${order.length}`,
        appCommit: pin.appCommit,
        fingerprint: pin.fingerprint,
        model: pin.model,
        providers: [...pin.providers],
        workers,
        browserMs,
        requiredCasesPassed: true,
        cleanupPassed: true,
        gateway429: null,
      },
    };
    change?.(trial);
    active--;
    return trial;
  });
  return { runTrial, statuses, order, peak: () => peak };
}
test("missing attempt coverage blocks without spending a ten-run trial", async () => {
  const ports = fixture();
  ports.statuses.available.mockResolvedValue(false);
  expect(await runWorkerBenchmark(pin, ports)).toMatchObject({
    status: "blocked",
    trials: [],
  });
  expect(ports.runTrial).not.toHaveBeenCalled();
});
test("five pairs alternate and compare only complete matched trials", async () => {
  const ports = fixture();
  expect(await runWorkerBenchmark(pin, ports)).toMatchObject({
    status: "passed",
  });
  expect(ports.order).toEqual([1, 2, 2, 1, 1, 2, 2, 1, 1, 2]);
  expect(ports.peak()).toBe(1);
  expect(ports.statuses.count429).toHaveBeenCalledTimes(10);
  const binding = {
    repository: pin.repository,
    environment: "hosted-acceptance",
    secretName: "PILOT_KILO_API_KEY",
  };
  expect(ports.statuses.available).toHaveBeenCalledWith(
    pin.gatewayAccount,
    binding,
  );
  expect(ports.statuses.count429).toHaveBeenNthCalledWith(1, {
    ...binding,
    account: pin.gatewayAccount,
    runId: "1",
    attempt: 1,
    startedAt: "2026-01-01T01:00:00.000Z",
    finishedAt: "2026-01-01T01:03:20.000Z",
  });
  for (const change of [
    (t: BenchmarkTrial) => {
      t.row.deployment = "reused";
    },
    (t: BenchmarkTrial) => {
      t.row.appCommit = "f".repeat(40);
    },
    (t: BenchmarkTrial) => {
      t.row.fingerprint = "e".repeat(64);
    },
    (t: BenchmarkTrial) => {
      t.gatewayAccount = "another";
    },
    (t: BenchmarkTrial) => {
      t.runnerClass = "another";
    },
    (t: BenchmarkTrial) => {
      t.runId = "1";
    },
  ])
    expect((await runWorkerBenchmark(pin, fixture(change))).status).not.toBe(
      "passed",
    );
  expect(
    (
      await runWorkerBenchmark(
        pin,
        fixture((t) => {
          if (t.row.workers === 2) t.row.browserMs = t.timing.browserMs = 80001;
        }),
      )
    ).status,
  ).toBe("failed");
});
test("an unknown or positive 429 count cannot qualify", async () => {
  for (const [count, status] of [
    [null, "blocked"],
    [1, "failed"],
  ] as const) {
    expect(
      await runWorkerBenchmark(pin, fixture(undefined, count)),
    ).toMatchObject({ status, trials: [{ row: { gateway429: count } }] });
  }
});

// The adapter starts a fresh local gh subprocess for each request.
test("authenticated gh adapter consumes only its dispatch receipt and exact attempt summaries", {
  timeout: 20_000,
}, async () => {
  const directory = mkdtempSync(join(tmpdir(), "benchmark-gh-"));
  const repo = `repos/${pin.repository}`;
  const controller = "c".repeat(40);
  const attempt = `${repo}/actions/runs/73/attempts/1`;
  const receipt = [
    "api",
    "-H",
    "X-GitHub-Api-Version: 2026-03-10",
    "--method",
    "POST",
    `${repo}/actions/workflows/hosted-acceptance.yml/dispatches`,
    "--input",
    "-",
  ];
  const logArgs = ["api", `${repo}/actions/jobs/701/logs`];
  const run = {
    id: 73,
    run_attempt: 1,
    path: ".github/workflows/hosted-acceptance.yml",
    head_sha: controller,
    head_branch: "main",
    event: "workflow_dispatch",
    status: "completed",
    conclusion: "success",
    created_at: "2026-01-01T01:00:00Z",
  };
  const step = (name: string, second: number) => ({
    name,
    started_at: new Date(Date.UTC(2026, 0, 1, 1, 0, second)).toISOString(),
    completed_at: new Date(
      Date.UTC(2026, 0, 1, 1, 0, second + 1),
    ).toISOString(),
    conclusion: "success",
  });
  const job = {
    id: 701,
    name: "acceptance",
    run_id: 73,
    run_attempt: 1,
    status: "completed",
    conclusion: "success",
    labels: ["ubuntu-latest"],
    started_at: "2026-01-01T01:00:02Z",
    steps: [
      "Run actions/checkout@v7",
      "Run actions/setup-node@v7",
      "Check hosted acceptance configuration",
      "Run npm ci",
      "Run npx playwright install --with-deps chromium",
      'Run args=(--prompt-source "$GITHUB_SHA")',
    ].map((n, i) => step(n, i + 3)),
  };
  const target = {
    deployment: "fixture-73",
    appCommit: pin.appCommit,
    fingerprint: pin.fingerprint,
    model: pin.model,
    providers: pin.providers,
  };
  const logs = [
    [
      "Hosted evidence",
      {
        ...target,
        candidateBranch: pin.branch,
        sourceCommit: pin.appCommit,
        gateway: "kilo",
        startedAt: "2026-01-01T01:00:08.500Z",
        finishedAt: "2026-01-01T01:00:09.999Z",
        visibility: "passed",
        backfill: {
          dryRun: { eligible: 1, inserted: 0 },
          apply: { eligible: 1, inserted: 1 },
          replay: { eligible: 0, inserted: 0 },
        },
      },
    ],
    [
      "Hosted worker benchmark",
      {
        ...target,
        workers: 1,
        browserMs: 500,
        requiredCasesPassed: true,
        cleanupPassed: true,
        gateway429: null,
        fixtureCleanup: "confirmed",
        privateFixture: "discard",
      },
    ],
    [
      "Hosted phase timing",
      { workers: 1, setupMs: 100, browserMs: 500, cleanupMs: 10 },
    ],
  ]
    .map(([label, value]) => `${label} ${JSON.stringify(value)}`)
    .join("\n");
  const responses: Record<string, unknown> = Object.fromEntries(
    [
      [["api", `${repo}/branches/main`], { commit: { sha: controller } }],
      [
        ["api", `${repo}/branches/candidate`],
        { commit: { sha: pin.appCommit } },
      ],
      [receipt, { workflow_run_id: 73 }],
      [["api", attempt], run],
      [
        ["api", `${attempt}/jobs?per_page=100`],
        { total_count: 1, jobs: [job] },
      ],
      [logArgs, logs],
    ].map(([args, value]) => [JSON.stringify(args), value]),
  );
  const config = join(directory, "responses.json");
  const history = join(directory, "calls");
  writeFileSync(
    join(directory, "gh"),
    `#!/usr/bin/env node
const fs=require("node:fs");
const args=process.argv.slice(2);
const body=args.includes("POST") ? JSON.parse(fs.readFileSync(0,"utf8")) : null;
fs.appendFileSync(${JSON.stringify(history)}, JSON.stringify({args,body})+"\\n");
const value=JSON.parse(fs.readFileSync(${JSON.stringify(config)}))[JSON.stringify(args)];
if(value===undefined)process.exit(1);
console.log(typeof value==="string" ? value : JSON.stringify(value));
`,
    { mode: 0o700 },
  );
  vi.stubEnv("PATH", `${directory}:${process.env.PATH}`);
  try {
    writeFileSync(config, JSON.stringify(responses));
    const trial = await githubTrials()(pin, 1);
    expect(trial).toMatchObject({
      runId: "73",
      attempt: 1,
      gatewayAccount: "dedicated",
      runnerClass: "ubuntu-latest",
      timing: {
        queueMs: 2000,
        installMs: 2000,
        jobSetupMs: 3000,
        setupMs: 100,
        browserMs: 500,
        cleanupMs: 10,
      },
      window: {
        startedAt: job.steps.at(-1)?.started_at,
        finishedAt: "2026-01-01T01:00:10.000Z",
      },
    });
    expect(trial.row).not.toHaveProperty("privateFixture");
    const calls = () =>
      readFileSync(history, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l));
    expect(calls().find((c) => c.body)?.body).toEqual({
      ref: "main",
      inputs: {
        candidate_branch: pin.branch,
        candidate_sha: pin.appCommit,
        browser_workers: "1",
        prompt_evals: "false",
        verify_fixture_cleanup: "true",
      },
    });
    const failure = {
      runId: "73",
      runAttempt: 1,
      appCommit: pin.appCommit,
      fingerprint: pin.fingerprint,
      workers: 1,
      outcome: "failed",
      cleanup: "confirmed",
    };
    for (const [diagnostic, status] of [
      [failure, "failed"],
      [{ ...failure, runAttempt: 2 }, "blocked"],
      [{ ...failure, cleanup: "unconfirmed" }, "blocked"],
    ] as const) {
      const jobs = ["api", `${attempt}/jobs?per_page=100`];
      writeFileSync(
        config,
        JSON.stringify({
          ...responses,
          [JSON.stringify(["api", attempt])]: { ...run, conclusion: "failure" },
          [JSON.stringify(jobs)]: {
            total_count: 1,
            jobs: [{ ...job, conclusion: "failure" }],
          },
          [JSON.stringify(logArgs)]:
            `private fixture\nHosted trial outcome ${JSON.stringify(diagnostic)}`,
        }),
      );
      const { statuses } = fixture();
      const report = await runWorkerBenchmark(pin, {
        runTrial: githubTrials(),
        statuses,
      });
      expect(report).toMatchObject({
        status,
        trials: [],
        dispatches: [{ runId: "73", attempt: 1 }],
      });
      if (status === "failed")
        expect(report.reason).toContain("cleanup confirmed");
      expect(JSON.stringify(report)).not.toContain("private fixture");
      expect(statuses.count429).not.toHaveBeenCalled();
    }
    for (const [args, replacement] of [
      [receipt, ""],
      [["api", attempt], { ...run, run_attempt: 2 }],
      [
        ["api", `${attempt}/jobs?per_page=100`],
        { total_count: 2, jobs: [job, job] },
      ],
      [
        ["api", `${attempt}/jobs?per_page=100`],
        { total_count: 1, jobs: [{ ...job, labels: ["self-hosted"] }] },
      ],
      [logArgs, `${logs}\n${logs}`],
      [logArgs, logs.replace('"finishedAt":"2026-01-01T01:00:09.999Z",', "")],
      [logArgs, logs.replace("01:00:09.999Z", "01:00:08.499Z")],
      [logArgs, logs.replace("01:00:09.999Z", "01:00:10.000Z")],
      [logArgs, logs.replace('"fixtureCleanup":"confirmed",', "")],
      [
        logArgs,
        logs.replace(
          '"fixtureCleanup":"confirmed"',
          '"fixtureCleanup":"unconfirmed"',
        ),
      ],
      [logArgs, logs.replace(pin.branch, "wrong-branch")],
    ]) {
      writeFileSync(history, "");
      writeFileSync(
        config,
        JSON.stringify({ ...responses, [JSON.stringify(args)]: replacement }),
      );
      const { statuses } = fixture();
      expect(
        await runWorkerBenchmark(pin, { runTrial: githubTrials(), statuses }),
      ).toMatchObject({
        status: "blocked",
        trials: [],
        dispatches: args === receipt ? [] : [{ runId: "73", attempt: 1 }],
      });
      expect(statuses.count429).not.toHaveBeenCalled();
      expect(calls().filter((c) => c.body)).toHaveLength(1);
    }
    writeFileSync(history, "");
    const pinPath = join(directory, "pin.json");
    writeFileSync(pinPath, JSON.stringify(pin));
    const cli = spawnSync(
      process.execPath,
      ["scripts/run-worker-benchmark.mts", pinPath],
      { encoding: "utf8" },
    );
    expect(cli.status).toBe(1);
    expect(JSON.parse(cli.stdout)).toMatchObject({
      status: "blocked",
      trials: [],
      gateway429: null,
    });
    expect(calls()).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  }
});
