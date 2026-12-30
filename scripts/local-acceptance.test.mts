// @vitest-environment node
import { execFile } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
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

test("selects an anonymous loopback Convex deployment", () => {
  expect(
    localConvexTarget(
      "CONVEX_DEPLOYMENT=anonymous:anonymous-agent\nVITE_CONVEX_URL=http://127.0.0.1:3210",
    ),
  ).toEqual({
    deployment: "anonymous:anonymous-agent",
    cloudUrl: "http://127.0.0.1:3210",
  });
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
        `CONVEX_DEPLOYMENT=${deployment}\nVITE_CONVEX_URL=${url}`,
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

test("validates browser reports and tears down when provisioning is interrupted", async () => {
  const fictionalPassword = "fictional-password-never-log";
  const cloudSentinel = "https://sentinel.convex.cloud";
  let childEnv: NodeJS.ProcessEnv | undefined;
  let backendArgs: string[] | undefined;
  let backendPort: number | undefined;
  let stalledResponseReleased = false;
  let cancelHarness: (() => boolean) | undefined;
  let cancelledAtStall = false;
  const recorder = createServer(async (request, response) => {
    if (request.url === "/api/query") {
      // The recorder starts before the child. A real backend cannot answer
      // the viewer query until it is listening on its own port.
      if (backendPort === undefined) {
        response.writeHead(503).end();
        return;
      }
      response.end(
        JSON.stringify({ status: "success", value: { status: "signedOut" } }),
      );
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
    await mkdir(join(fixture, "failed"));
    await mkdir(join(fixture, "complete"));
    await mkdir(join(fixture, "cancelled"));
    await mkdir(join(fixture, "node_modules/convex/bin"), { recursive: true });
    await mkdir(join(fixture, "node_modules/.bin"));
    for (const path of [
      "scripts/local-acceptance.mts",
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
      const server = createServer((_, response) => response.end("fixture ready"));
      server.listen(0, "127.0.0.1", () => {
        fetch("${origin}/backend", {
          method: "POST",
          body: JSON.stringify({ args: process.argv.slice(2), port: server.address().port }),
        });
      });
    `,
    );
    await writeFile(
      join(fixture, "node_modules/convex/bin/main.js"),
      `
      import { spawn } from "node:child_process";
      import { writeFileSync } from "node:fs";
      const subcommand = process.argv[2];
      if (subcommand === "init") {
        writeFileSync(".env.local", "CONVEX_DEPLOYMENT=anonymous:anonymous-agent\\nVITE_CONVEX_URL=${origin}");
      }
      if (subcommand === "dev") {
        spawn(${JSON.stringify(join(bin, "convex-local-backend"))}, ["fixture"], { stdio: "ignore" });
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
      await runLocalAcceptance({
        directory: process.argv[2],
        provisionAccounts: async (cloudUrl, bindProfile, personas, request = fetch) => {
          if (process.argv[2].endsWith("/cancelled")) {
            await request(new URL("/stall", cloudUrl));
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
            PATH: `${bin}:${process.env.PATH}`,
            CONVEX_DEPLOY_KEY: "fictional-cloud-key",
            VITE_CONVEX_URL: cloudSentinel,
          },
          timeout: 10_000,
        },
      );
      cancelHarness = () => running.child.kill("SIGTERM");
      return running.then(
        ({ stdout, stderr }) => ({ exitCode: 0, log: stdout + stderr }),
        ({ code, stdout, stderr }) => ({
          exitCode: code,
          log: stdout + stderr,
        }),
      );
    };
    const result = await runHarness("incomplete", "one case", "missing case");
    expect(result.exitCode).toBe(1);
    expect(result.log).toContain("Local acceptance did not pass.");
    expect(result.log).not.toContain(fictionalPassword);
    expect(childEnv).toBeDefined();
    expect(childEnv?.CONVEX_DEPLOY_KEY).toBeUndefined();
    expect(childEnv?.VITE_CONVEX_URL).not.toBe(cloudSentinel);
    expect(backendArgs).toEqual(["--interface", "127.0.0.1", "fixture"]);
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
  } finally {
    recorder.closeAllConnections();
    recorder.close();
    await rm(fixture, { recursive: true, force: true });
  }
}, 15_000);
