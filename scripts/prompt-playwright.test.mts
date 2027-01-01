import { spawn, execFileSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import {
  runPromptPlaywright,
  parsePromptPlaywrightReport,
  coachingEnvironment,
  workerContext,
  type PromptPlaywrightInput,
} from "./prompt-playwright.mts";

vi.mock("node:child_process", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:child_process")>();
  return {
    ...real,
    spawn: vi.fn(real.spawn),
    execFileSync: vi.fn(() => "[]"),
  };
});

function spec(caseId: string) {
  const attachment = {
    caseId,
    turns: [],
    failures: [
      { caseId, outcome: "failed", stage: "setup", reason: "fixture-record" },
    ],
    verdict: {
      caseId,
      outcome: "failed",
      stage: "setup",
      reason: "fixture-record",
    },
  };
  return {
    title: caseId,
    tests: [
      {
        annotations: [{ type: "coaching-cleanup", description: "confirmed" }],
        results: [
          {
            retry: 0,
            status: "failed",
            attachments: [
              {
                name: "coaching-case",
                contentType: "application/json",
                body: Buffer.from(JSON.stringify(attachment)).toString(
                  "base64",
                ),
              },
            ],
          },
        ],
      },
    ],
  };
}
const first = "consent-first-log";
const second = "strength-intake";
describe("native coaching report", () => {
  const summary = {
    week: "2026-W01",
    start: "2025-12-29",
    end: "2026-01-04",
    open: true,
    recorded: true,
    hasPlan: false,
    completedCount: 1,
    undatedCount: 0,
    excludedUndatedCount: 0,
    totalActivities: 1,
    activeDays: 1,
    knownMinutes: 20,
    missingDurations: 0,
    counts: { fulfilled: 0, partial: 0, skipped: 0, unknown: 0 },
    declinedSubstitutions: [],
    planned: [],
    rescheduled: 0,
    activities: [
      {
        id: "activity",
        entryLabel: "Entry #1",
        type: "Walk",
        pillar: "movement",
        date: "2025-12-30",
        week: "2026-W01",
        minutes: 20,
      },
    ],
  };
  const context: PromptPlaywrightInput = {
    candidate: {
      appCommit: "0".repeat(40),
      fingerprint: "0".repeat(64),
      model: "fictional/local",
      revisionId: "fixture-revision",
    },
    caseIds: [first],
    fixtures: [[first, "disposable-id"]],
    accounts: {
      [first]: { username: "alice", password: "fictional-password" },
    },
    baseUrl: "http://127.0.0.1:3000",
    mode: "strict",
  };
  function passingSpec(summaryValue: unknown, assertion: boolean) {
    const entry = spec(first);
    const result = entry.tests[0].results[0];
    result.status = "passed";
    const snapshot = {
      recordId: "record",
      revision: 1,
      weeklyReminder: false,
      starts: [null],
      summary: summaryValue,
      goals: [],
      profileVersion: 0,
      answers: {},
      review: null,
      reflections: [],
    };
    const turn = {
      caseId: first,
      turn: 1,
      recordId: "record",
      conversationId: "conversation",
      turnId: "turn",
      user: "Log my walk",
      assistant: "Review the walk.",
      writes: 1,
      assertions: [assertion],
      facts: {
        before: snapshot,
        after: snapshot,
        route: { required: ["draftActivities"] },
        reviewed: true,
        factsReviewed: false,
        week: "2026-W01",
        receipts: 1,
        knownMinutes: 20,
      },
    };
    result.attachments[0].body = Buffer.from(
      JSON.stringify({
        caseId: first,
        turns: [turn],
        failures: [],
        verdict: { caseId: first, outcome: "passed" },
      }),
    ).toString("base64");
    return entry;
  }
  it.each([
    [0, "passed", "completed"],
    [1, "passed", "blocked"],
    [130, "passed", "interrupted"],
    [1, "failed", "completed"],
    [130, "failed", "interrupted"],
  ] as const)(
    "CLI exit %i with %s report is %s after drain",
    async (code, outcome, status) => {
      const { mkdtemp, rm } = await import("node:fs/promises");
      const { tmpdir } = await import("node:os");
      const { join } = await import("node:path");
      const real =
        await vi.importActual<typeof import("node:child_process")>(
          "node:child_process",
        );
      const directory = await mkdtemp(join(tmpdir(), "coaching-exit-"));
      const entry =
        outcome === "passed" ? passingSpec(summary, true) : spec(first);
      const report = JSON.stringify({ suites: [{ specs: [entry] }] });
      vi.mocked(spawn).mockImplementationOnce(() =>
        real.spawn(
          process.execPath,
          [
            "-e",
            `
      const fs = require("node:fs");
      fs.writeFileSync("prompt-report.json", process.argv[1]);
      fs.writeFileSync("prompt-processes", "launch\\ngroup " + process.pid + "\\n");
      process.exitCode = ${code};
    `,
            report,
          ],
          { cwd: directory, detached: true, stdio: "ignore" },
        ),
      );
      vi.mocked(execFileSync).mockImplementationOnce(real.execFileSync);
      try {
        expect(
          await runPromptPlaywright({
            directory,
            env: {},
            context,
            signal: new AbortController().signal,
          }),
        ).toMatchObject({
          status,
          drained: true,
          cases: [
            { caseId: first, cleanupConfirmed: true, verdict: { outcome } },
          ],
        });
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  );
  function observed(summaryValue: unknown, assertion: boolean, drained = true) {
    return parsePromptPlaywrightReport(
      { suites: [{ specs: [passingSpec(summaryValue, assertion)] }] },
      [first],
      drained,
    );
  }
  it("rejects confirmed case cleanup when browser drain is unverifiable", () => {
    expect(observed(summary, true, false).cases[0]).toMatchObject({
      cleanupConfirmed: false,
      verdict: { outcome: "blocked", stage: "cleanup" },
    });
    expect(observed(summary, false, false).cases[0]).toMatchObject({
      cleanupConfirmed: false,
      verdict: { outcome: "failed" },
    });
  });
  it("rejects incomplete summaries and nested capture data", () => {
    expect(observed(summary, true).valid).toBe(true);
    for (const bad of [
      {},
      { ...summary, activities: [{ ...summary.activities[0], steps: [] }] },
      { ...summary, counts: { ...summary.counts, responseId: "fictional" } },
    ]) {
      expect(observed(bad, true)).toEqual({ valid: false, cases: [] });
    }
  });
  it("preserves the observed failed assertion when the reported verdict contradicts it", () => {
    expect(observed(summary, false)).toMatchObject({
      valid: false,
      cases: [
        {
          caseId: first,
          verdict: { outcome: "failed", reason: "case-assertion" },
          cleanupConfirmed: true,
        },
      ],
    });
  });
  it("accepts the synthetic coaching attachment and cleanup annotation", () => {
    expect(
      parsePromptPlaywrightReport({ suites: [{ specs: [spec(first)] }] }, [
        first,
      ]),
    ).toMatchObject({
      valid: true,
      cases: [
        {
          caseId: first,
          cleanupConfirmed: true,
          verdict: { outcome: "failed" },
        },
      ],
    });
  });
  it("retains a failure without cleanup proof and leaves an unrun case absent", () => {
    const incomplete = spec(first);
    incomplete.tests[0].annotations = [];
    expect(
      parsePromptPlaywrightReport({ suites: [{ specs: [incomplete] }] }, [
        first,
        second,
      ]),
    ).toMatchObject({
      valid: true,
      cases: [
        {
          caseId: first,
          verdict: { outcome: "failed" },
          cleanupConfirmed: false,
        },
      ],
    });
  });
  it("invalid case attachments cannot erase a valid earlier failure", () => {
    for (const change of [
      "duplicate",
      "title",
      "id",
      "retry",
      "steps",
      "json",
    ]) {
      const later = spec(second);
      const result = later.tests[0].results[0];
      const attachment = result.attachments[0];
      if (change === "duplicate") result.attachments.push(attachment);
      if (change === "title") later.title = "unknown";
      if (change === "retry") result.retry = 1;
      if (change === "json")
        attachment.body = Buffer.from("{").toString("base64");
      if (change === "id" || change === "steps") {
        const data = JSON.parse(
          Buffer.from(attachment.body, "base64").toString(),
        );
        if (change === "id") data.caseId = first;
        else data.steps = [];
        attachment.body = Buffer.from(JSON.stringify(data)).toString("base64");
      }
      expect(
        parsePromptPlaywrightReport(
          { suites: [{ specs: [spec(first), later] }] },
          [first, second],
        ),
      ).toMatchObject({
        valid: false,
        cases: expect.arrayContaining([
          {
            caseId: first,
            verdict: expect.objectContaining({ outcome: "failed" }),
            cleanupConfirmed: true,
            turns: expect.any(Array),
            failures: expect.any(Array),
          },
        ]),
      });
    }
  });
  it("the coaching CLI receives only scoped fixture access", () => {
    const env = {
      CONVEX_DEPLOY_KEY: "fixture-only-deployment-value",
      PILOT_REVIEW_API_KEY: "private-reviewer-value",
      PILOT_KILO_ROUTE_BINDING: "private-route-reader-value",
    };
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    try {
      const worker = workerContext(context, first);
      expect(() =>
        worker.invoke("acceptanceEvidence:read", {
          accountId: "different-account",
        }),
      ).toThrow();
      expect(() =>
        worker.invoke("acceptanceEvidence:purge", {
          accountId: "disposable-id",
        }),
      ).toThrow();
      worker.invoke("acceptanceEvidence:read", { accountId: "disposable-id" });
      const [, args, options] = vi.mocked(execFileSync).mock.lastCall!;
      expect(options).toMatchObject({
        env: { CONVEX_DEPLOY_KEY: env.CONVEX_DEPLOY_KEY },
      });
      expect(JSON.stringify(options)).not.toContain(env.PILOT_REVIEW_API_KEY);
      expect(JSON.stringify(options)).not.toContain(
        env.PILOT_KILO_ROUTE_BINDING,
      );
      const output = parsePromptPlaywrightReport(
        { suites: [{ specs: [spec(first)] }] },
        [first],
      );
      const chromium = coachingEnvironment(process.env, false);
      for (const value of Object.values(env)) {
        expect(JSON.stringify({ args, output, chromium })).not.toContain(value);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

it("comparison continues only after confirmed teardown", async () => {
  const { mkdtemp, writeFile, readFile, rm } = await import("node:fs/promises");
  const { resolve, join } = await import("node:path");
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const directory = await mkdtemp(resolve(".coaching-policy-"));
  try {
    await writeFile(
      join(directory, "playwright.config.mjs"),
      "export default {workers:1,retries:0,maxFailures:1};",
    );
    await writeFile(
      join(directory, "policy.spec.ts"),
      `
      import {test} from '@playwright/test';
      import {appendFileSync} from 'node:fs';
      import {finishCoachingCase} from '../scripts/prompt-playwright.mts';
      for (const name of ['first','second']) test(name,async({},info)=>{
        appendFileSync(process.env.STARTED,name+'\\n');
        if(name==='first') finishCoachingCase(process.env.MODE,process.env.OUTCOME,process.env.CLEAN==='true',info);
      });
    `,
    );
    for (const [mode, outcome, clean] of [
      ["comparison", "failed", true],
      ["comparison", "blocked", true],
      ["strict", "failed", true],
      ["comparison", "failed", false],
    ] as const) {
      const startedFile = join(directory, "started");
      await writeFile(startedFile, "");
      const exitCode = await promisify(execFile)(
        process.execPath,
        [
          resolve("node_modules/@playwright/test/cli.js"),
          "test",
          "--reporter=dot",
        ],
        {
          cwd: directory,
          env: {
            ...process.env,
            STARTED: startedFile,
            MODE: mode,
            OUTCOME: outcome,
            CLEAN: String(clean),
          },
        },
      ).then(
        () => 0,
        (error) => error.code,
      );
      expect(exitCode).toBe(mode === "comparison" && clean ? 0 : 1);
      const started = (await readFile(startedFile, "utf8")).trim().split("\n");
      expect(started).toEqual(
        mode === "comparison" && clean ? ["first", "second"] : ["first"],
      );
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 60000);

it("detects a launch interrupted before its PID and a separate group surviving worker exit", async () => {
  const { mkdtemp, rm, writeFile, readFile } = await import("node:fs/promises");
  const { join, resolve } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const { drainCoachingGroups } = await import("./prompt-playwright.mts");
  const directory = await mkdtemp(join(tmpdir(), "coach-drain-"));
  const journal = join(directory, "groups");
  let pid = 0;
  const real =
    await vi.importActual<typeof import("node:child_process")>(
      "node:child_process",
    );
  vi.mocked(execFileSync).mockImplementation(real.execFileSync);
  try {
    await expect(
      promisify(execFile)(process.execPath, [
        "--input-type=module",
        "-e",
        `
        import {spawn} from "node:child_process";
        import {tracingChannel} from "node:diagnostics_channel";
        import {trackCoachingLaunches} from ${JSON.stringify(resolve("scripts/prompt-playwright.mts"))};
        trackCoachingLaunches(process.argv[1]);
        tracingChannel("child_process.spawn").start.subscribe(()=>process.kill(process.pid,"SIGTERM"));
        spawn(process.execPath,["-e",""],{detached:true,stdio:"ignore"});
      `,
        journal,
      ]),
    ).rejects.toMatchObject({ signal: "SIGTERM" });
    expect(await readFile(journal, "utf8")).toBe("launch\n");
    expect(await drainCoachingGroups(journal, new Set(), true)).toBe(false);
    await writeFile(journal, "");
    await promisify(execFile)(process.execPath, [
      "--input-type=module",
      "-e",
      `
      import {spawn} from 'node:child_process';
      import {writeFileSync} from 'node:fs';
      import {trackCoachingLaunches} from ${JSON.stringify(resolve("scripts/prompt-playwright.mts"))};
      trackCoachingLaunches(process.argv[1]);
      const child=spawn(process.execPath,["-e","setTimeout(()=>{},30000)"],{detached:true,stdio:"ignore"});
      writeFileSync(process.argv[2],String(child.pid));
      child.unref();
    `,
      journal,
      join(directory, "pid"),
    ]);
    pid = Number(await readFile(join(directory, "pid"), "utf8"));
    process.kill(pid, 0);
    expect(await drainCoachingGroups(journal, new Set(), true)).toBe(false);
    const { stdout } = await promisify(execFile)("ps", [
      "-o",
      "stat=",
      "-p",
      String(pid),
    ]).catch(() => ({ stdout: "" }));
    expect(stdout.trim()).toMatch(/^[^Z]/);
  } finally {
    vi.mocked(execFileSync).mockReset();
    if (pid)
      try {
        process.kill(-pid, "SIGKILL");
      } catch {}
    await rm(directory, { force: true, recursive: true });
  }
});

it("a journal-only group stays alive until its owner cleans it up", async () => {
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { once } = await import("node:events");
  const { spawn } = await import("node:child_process");
  const { drainCoachingGroups } = await import("./prompt-playwright.mts");
  const real =
    await vi.importActual<typeof import("node:child_process")>(
      "node:child_process",
    );
  vi.mocked(execFileSync).mockImplementation(real.execFileSync);
  const dir = await mkdtemp(join(tmpdir(), "coach-independent-"));
  const child = spawn(process.execPath, ["-e", "setTimeout(()=>{},30000)"], {
    stdio: "ignore",
    detached: true,
  });
  const closed = once(child, "close");
  try {
    await once(child, "spawn");
    const file = join(dir, "groups");
    await writeFile(file, `launch\ngroup ${child.pid}\n`);
    expect(await drainCoachingGroups(file, new Set(), true)).toBe(false);
    expect(
      real
        .execFileSync("ps", ["-o", "stat=", "-p", String(child.pid)], {
          encoding: "utf8",
        })
        .trim(),
    ).toMatch(/^[^Z]/);
  } finally {
    child.kill("SIGKILL");
    await closed;
    await rm(dir, { recursive: true, force: true });
    vi.mocked(execFileSync).mockReset();
  }
});
