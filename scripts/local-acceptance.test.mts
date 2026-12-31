// @vitest-environment node
import { execFile } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseEnv, promisify } from "node:util";
import { expect, test } from "vitest";
import type { ReportedPromptCase } from "./prompt-playwright.mts";
import {
  localConvexTarget,
  withLocalServices,
  stageLocalCoach,
} from "./local-acceptance.mts";

test("only the local smoke copy uses the scripted gateway and consent fixture", async () => {
  const directory = await mkdtemp(join(tmpdir(), "coach-local-staging-"));
  try {
    const source = await readFile("convex/coach.ts", "utf8");
    expect(source).not.toContain("scriptedCoach");
    await mkdir(join(directory, "convex"));
    const staged = join(directory, "convex/coach.ts");
    await writeFile(staged, source);
    await stageLocalCoach(directory);
    expect(await readFile(staged, "utf8")).toContain("scriptedFetch as fetch");
    for (const file of ["scriptedCoach.ts", "localFixtures.ts"]) {
      expect(await readFile(join(directory, "convex", file), "utf8")).toBe(
        await readFile(join("scripts/local-acceptance", file), "utf8"),
      );
      await expect(
        readFile(join("scripts/hosted-acceptance/convex", file)),
      ).rejects.toMatchObject({ code: "ENOENT" });
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

const project = { directory: "/tmp/agent", cloudPort: 3210, sitePort: 3211 };

test("selects only this project's anonymous loopback Convex deployment", () => {
  const env =
    "CONVEX_DEPLOYMENT=anonymous:anonymous-agent\nVITE_CONVEX_URL=http://127.0.0.1:3210\nVITE_CONVEX_SITE_URL=http://127.0.0.1:3211";
  expect(localConvexTarget(env, project).cloudUrl).toBe(
    "http://127.0.0.1:3210",
  );
  for (const other of [
    { ...project, directory: "/tmp/other" },
    { ...project, cloudPort: 3220 },
    { ...project, sitePort: 3221 },
  ]) {
    expect(() => localConvexTarget(env, other)).toThrow();
  }
});

test.each([
  ["prod:accident", "https://fictional.convex.cloud"],
  [
    "anonymous:anonymous-agent",
    "http://127.0.0.1:3210@fictional.example.test/",
  ],
  ["anonymous:anonymous-agent", "http://127.0.0.1:65536"],
  ["anonymous:anonymous-agent", "http://127.0.0.1:3210/path"],
  ["prod:accident", "http://127.0.0.1:3210"],
])(
  "rejects a target outside anonymous loopback (%s, %s)",
  (deployment, url) => {
    expect(() =>
      localConvexTarget(
        `CONVEX_DEPLOYMENT=${deployment}\nVITE_CONVEX_URL=${url}\nVITE_CONVEX_SITE_URL=http://127.0.0.1:3211`,
        project,
      ),
    ).toThrow("Local acceptance requires an anonymous loopback deployment.");
  },
);

test("cleans up started services in reverse order after startup fails", async () => {
  const stopped: string[] = [];
  await expect(
    withLocalServices(async (register) => {
      register(async () => {
        stopped.push("convex");
      });
      register(async () => {
        stopped.push("vite");
        throw new Error("Fixture cleanup failure.");
      });
      throw new Error("Local acceptance did not pass.");
    }),
  ).rejects.toThrow("Local acceptance did not pass.");
  expect(stopped).toEqual(["vite", "convex"]);
});

test("isolates concurrent acceptance runs, checks reports and cleans up on interruption", async () => {
  const fictionalPassword = "fictional-password-never-log";
  const cloudSentinel = "https://sentinel.convex.cloud";
  let childEnv: NodeJS.ProcessEnv | undefined;
  let backendArgs: string[] | undefined;
  let backendPort: number | undefined;
  let stalledResponseReleased = false;
  let cancelHarness: (() => boolean) | undefined;
  let cancelledAtStall = false;
  let releaseFirstProject: (() => void) | undefined;
  const recorder = createServer(async (request, response) => {
    // Force both projects to finish initialization while neither backend
    // is listening, the gap where Convex used to reuse the same ports.
    if (request.url === "/initialized") {
      if (!releaseFirstProject) {
        releaseFirstProject = () => response.end();
        return;
      }
      releaseFirstProject();
      response.end();
      return;
    }
    let body = "";
    for await (const chunk of request) body += chunk;
    if (request.url === "/browser") childEnv = JSON.parse(body);
    if (request.url === "/backend") {
      ({ args: backendArgs, port: backendPort } = JSON.parse(body));
    }
    if (request.url === "/stall") {
      cancelledAtStall = cancelHarness?.() ?? false;
      const fallback = setTimeout(() => {
        stalledResponseReleased = true;
        response.end("fixture fallback");
      }, 1000);
      response.once("close", () => clearTimeout(fallback));
      return;
    }
    response.end();
  });
  const fixture = await mkdtemp(join(tmpdir(), "coach-jack-local-test-"));
  try {
    await new Promise<void>((listen, reject) => {
      recorder.once("error", reject);
      recorder.listen(0, "127.0.0.1", listen);
    });
    const address = recorder.address();
    if (!address || typeof address === "string")
      throw new Error("Missing fixture port.");
    const origin = `http://127.0.0.1:${address.port}`;

    await mkdir(join(fixture, "incomplete"));
    await mkdir(join(fixture, "staged"));
    await mkdir(join(fixture, "failed"));
    await mkdir(join(fixture, "complete"));
    await mkdir(join(fixture, "cancelled"));
    await mkdir(join(fixture, "node_modules/convex/bin"), { recursive: true });
    await mkdir(join(fixture, "node_modules/.bin"));
    for (const path of [
      "scripts/local-acceptance.mts",
      "convex/domain/actions.ts",
      "scripts/prompt-playwright.mts",
      "scripts/prompt-evals.mts",
      "scripts/prompt-suite.mts",
      "scripts/prompt-case-coverage.mts",
      "scripts/run-hosted-acceptance.mjs",
      "scripts/hosted-acceptance-report.mts",
      "e2e/fixtures/hostedDiagnostics.ts",
      "e2e/fixtures/hostedTiming.ts",
    ]) {
      await cp(path, join(fixture, path));
    }
    // The driver imports published modules. The fake CLI lives alongside these
    // package entries, while Vite starts the same way it does in a real smoke.
    for (const dependency of ["vite", "zod"]) {
      const path = join("node_modules", dependency);
      await symlink(resolve(path), join(fixture, path));
    }
    await cp(
      resolve("node_modules/convex/package.json"),
      join(fixture, "node_modules/convex/package.json"),
    );
    await symlink(
      resolve("node_modules/convex/dist"),
      join(fixture, "node_modules/convex/dist"),
    );

    const bin = join(fixture, "node_modules/.bin");
    const executable = async (name: string, source: string) =>
      writeFile(join(bin, name), `#!${process.execPath}\n${source}`, {
        mode: 0o700,
      });
    await executable(
      "convex-local-backend",
      `
      const { createServer } = require("node:http");
      let ready = false;
      const server = createServer((request, response) => {
        if (!ready || request.url !== "/api/query") return response.writeHead(503).end();
        response.end(JSON.stringify({ status: "success", value: { status: "signedOut" } }));
      });
      server.listen(Number(process.env.CLOUD_PORT), "127.0.0.1", async () => {
        await fetch("${origin}/backend", {
          method: "POST",
          body: JSON.stringify({ args: process.argv.slice(2), port: server.address().port }),
        });
        ready = true;
      });
    `,
    );
    await writeFile(
      join(fixture, "node_modules/convex/bin/main.js"),
      `
      import { spawn } from "node:child_process";
      import { mkdtempSync, writeFileSync } from "node:fs";
      import { tmpdir } from "node:os";
      import { basename, join } from "node:path";
      // Convex leaves a scratch directory behind each time a backend starts.
      mkdtempSync(join(tmpdir(), "backend-scratch-"));
      const subcommand = process.argv[2];
      const port = (flag, fallback) => process.argv.includes(flag)
        ? process.argv[process.argv.indexOf(flag) + 1] : fallback;
      const cloud = port("--local-cloud-port", 3210);
      const site = port("--local-site-port", 3211);
      if (subcommand === "init" || process.argv.includes("--skip-push")) {
        const name = process.env.CONVEX_AGENT_MODE === "anonymous" ? "agent" : basename(process.cwd());
        writeFileSync(".env.local", [
          "CONVEX_DEPLOYMENT=anonymous:anonymous-" + name,
          "VITE_CONVEX_URL=http://127.0.0.1:" + cloud,
          "VITE_CONVEX_SITE_URL=http://127.0.0.1:" + site,
        ].join("\\n"));
        if (["incomplete", "staged"].includes(basename(process.cwd()))) {
          await fetch("${origin}/initialized");
        }
      } else if (subcommand === "dev") {
        spawn(${JSON.stringify(join(bin, "convex-local-backend"))}, ["fixture"], {
          stdio: "ignore",
          env: { ...process.env, CLOUD_PORT: cloud },
        });
        setInterval(() => {}, 1000);
      }
    `,
    );
    await executable(
      "npm",
      `require("node:fs").mkdirSync("dist", { recursive: true });`,
    );
    await executable(
      "playwright",
      `
      const { writeFileSync } = require("node:fs");
      fetch("${origin}/browser", {
        method: "POST",
        body: JSON.stringify({
          CONVEX_DEPLOY_KEY: process.env.CONVEX_DEPLOY_KEY,
          VITE_CONVEX_URL: process.env.VITE_CONVEX_URL,
          LOCAL_ACCEPTANCE_CLOUD_URL: process.env.LOCAL_ACCEPTANCE_CLOUD_URL,
          roles: Object.keys(JSON.parse(process.env.LOCAL_ACCEPTANCE_ACCOUNTS)).join(","),
        }),
      }).then(() => {
        const failed = process.env.PLAYWRIGHT_JSON_OUTPUT_FILE.endsWith("/failed/report.json");
        writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_FILE, JSON.stringify({
          suites: [{
            specs: [{
              title: "one case",
              file: "coach.spec.ts",
              tests: [{ results: [failed ? {
                status: "failed",
                duration: 25,
                errors: [{location: {line: 72}, message: "private assertion"}],
              } : {status: "passed"}] }],
            }],
          }],
        }));
        if (failed) process.exitCode = 1;
        console.error(JSON.parse(process.env.LOCAL_ACCEPTANCE_ACCOUNTS).alice.password);
      });
    `,
    );
    const harness = join(fixture, "harness.mts");
    await writeFile(
      harness,
      `
      import { runLocalAcceptance } from "./scripts/local-acceptance.mts";
      if (process.argv[2].endsWith("/staged")) {
        const { verifyStaged } = await import("./scripts/run-hosted-acceptance.mjs");
        await verifyStaged(process.argv[2]);
      } else await runLocalAcceptance({
        directory: process.argv[2],
        provisionAccounts: async (cloudUrl, bindProfile, personas, request = fetch) => {
          if (process.argv[2].endsWith("/cancelled")) {
            await request("${origin}/stall");
            throw new Error("Cancellation fixture unexpectedly completed the request.");
          }
          return Object.fromEntries(
            await Promise.all(Object.entries(personas).map(async ([role, username]) => {
              await bindProfile("fictional-id", username);
              return [role, { username, password: ${JSON.stringify(fictionalPassword)} }];
            })),
          );
        },
        requiredCases: process.argv.slice(3),
      });
    `,
    );
    const runHarness = (stage: string, ...cases: string[]) => {
      backendPort = undefined;
      const running = promisify(execFile)(
        process.execPath,
        [harness, join(fixture, stage), ...cases],
        {
          env: {
            HOME: process.env.HOME,
            TMPDIR: fixture,
            PATH: `${bin}:${process.env.PATH}`,
            CONVEX_DEPLOY_KEY: "fictional-cloud-key",
            VITE_CONVEX_URL: cloudSentinel,
          },
          timeout: 10_000,
        },
      );
      if (stage === "cancelled")
        cancelHarness = () => running.child.kill("SIGTERM");
      return running.then(
        ({ stdout, stderr }) => ({ exitCode: 0, log: stdout + stderr }),
        ({ code, stdout, stderr }) => ({
          exitCode: code,
          log: stdout + stderr,
        }),
      );
    };
    const [result, staged] = await Promise.all([
      runHarness("incomplete", "one case", "missing case"),
      runHarness("staged"),
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.log).toContain("Local acceptance did not pass.");
    expect(result.log).not.toContain(fictionalPassword);
    expect(childEnv).toBeDefined();
    expect(childEnv?.roles?.split(",")).toEqual(
      expect.arrayContaining([
        "movement",
        "nutrition",
        "sleep",
        "stress",
        "connection",
        "substances",
        "privacy",
        "beforeIntake",
        "movementHistory",
      ]),
    );
    expect(childEnv?.CONVEX_DEPLOY_KEY).toBeUndefined();
    expect(childEnv?.VITE_CONVEX_URL).not.toBe(cloudSentinel);
    expect(backendArgs).toEqual(["--interface", "127.0.0.1", "fixture"]);
    expect(staged.exitCode).toBe(0);
    const targets = await Promise.all(
      ["incomplete", "staged"].map(async (stage) =>
        parseEnv(await readFile(join(fixture, stage, ".env.local"), "utf8")),
      ),
    );
    expect(targets[0].CONVEX_DEPLOYMENT).not.toBe(targets[1].CONVEX_DEPLOYMENT);
    expect(
      new Set(
        targets.flatMap((target) => [
          target.VITE_CONVEX_URL,
          target.VITE_CONVEX_SITE_URL,
        ]),
      ).size,
    ).toBe(4);
    expect(childEnv?.LOCAL_ACCEPTANCE_CLOUD_URL).toBe(
      `http://127.0.0.1:${backendPort}`,
    );
    const complete = await runHarness("complete", "one case");
    expect(complete.exitCode).toBe(0);
    expect(complete.log).toContain("passed one case");
    expect(complete.log).not.toContain(fictionalPassword);

    const failed = await runHarness("failed", "one case");
    expect(failed.exitCode).toBe(1);
    expect(failed.log).toContain("failed one case (coach.spec.ts:72) 25ms");
    expect(failed.log).not.toContain("private assertion");
    expect(failed.log).not.toContain(fictionalPassword);

    const cancelled = await runHarness("cancelled", "one case");
    expect(cancelled.exitCode).toBe(1);
    expect(cancelledAtStall).toBe(true);
    expect(backendPort).toBeDefined();
    await expect(fetch(`http://127.0.0.1:${backendPort}`)).rejects.toThrow();
    expect(stalledResponseReleased).toBe(false);
    expect(
      (await readdir(fixture)).filter(
        (name) =>
          name.startsWith("coach-jack-convex-") ||
          name.startsWith("backend-scratch-"),
      ),
    ).toEqual([]);
  } finally {
    recorder.closeAllConnections();
    recorder.close();
    await rm(fixture, { recursive: true, force: true });
  }
}, 15_000);

test("cancellation drains the worker before verified purge", async () => {
  const { finishLocalPilot } = await import("./local-acceptance.mts");
  for (const [signal, late, drained] of [
    ["SIGTERM", false, true],
    ["SIGHUP", false, true],
    ["SIGTERM", true, true],
    ["SIGTERM", false, false],
  ] as const) {
    const controller = new AbortController();
    const events: string[] = [];
    const failed: ReportedPromptCase = {
      caseId: "consent-first-log",
      turns: [],
      failures: [],
      cleanupConfirmed: drained,
      verdict: {
        caseId: "consent-first-log",
        outcome: late ? "passed" : "failed",
      },
    };
    const cases = signal === "SIGHUP" ? [] : [failed];
    let readVerdict: string | undefined;
    const outcome = await finishLocalPilot(
      controller.signal,
      async () => {
        if (!late) controller.abort(signal);
        events.push("worker exit");
        return {
          status: late ? "completed" : "interrupted",
          drained,
          cases,
        };
      },
      async (run) => {
        readVerdict = run.cases[0]?.verdict.outcome;
        events.push("read");
      },
      async () => {
        events.push("purge");
        controller.abort(signal);
        await Promise.resolve();
        return { clean: true };
      },
    );
    expect(readVerdict).toBe(
      signal === "SIGHUP" ? undefined : late ? "passed" : "failed",
    );
    expect(events).toEqual(["worker exit", "read", "purge"]);
    expect(events.indexOf("worker exit")).toBeLessThan(events.indexOf("purge"));
    expect(outcome).toMatchObject({
      status: "interrupted",
      drained,
      purged: true,
    });
  }
});
