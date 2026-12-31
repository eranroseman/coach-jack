import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import {
  copyFile,
  mkdir,
  readFile,
  rmdir,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { z } from "zod";
import {
  invokeCoachingCli,
  runPromptPlaywright,
  type PromptPlaywrightInput,
  type PromptPlaywrightRun,
} from "./prompt-playwright.mts";
import {
  caseVerdict,
  type EvalContext,
  type CaseOutcome,
} from "./prompt-evals.mts";
import { caseEvidence } from "./prompt-suite.mts";
import { assessBrowserCases } from "./hosted-acceptance-report.mts";

const root = fileURLToPath(new URL("../", import.meta.url));
const failure = "Local acceptance did not pass.";
const personas = {
  alice: "alice",
  bob: "bob",
  uninvited: "uninvited",
  draft: "alice",
  consent: "alice",
  progress: "alice",
  movement: "alice",
  nutrition: "alice",
  sleep: "alice",
  stress: "alice",
  connection: "alice",
  substances: "alice",
  beforeIntake: "alice",
  movementHistory: "alice",
  privacy: "alice",
};
type Account = { username: string; password: string };
type Stop = () => Promise<void>;
type RegisterStop = (stop: Stop) => void;

// Shadow fetch only inside the temporary Coach module. No build flag or
// deployment setting can enable the scripted transport on the real app.
export async function stageLocalCoach(directory: string) {
  const convex = join(directory, "convex");
  const coach = join(convex, "coach.ts");
  const source = await readFile(coach, "utf8");
  for (const file of ["scriptedCoach.ts", "localFixtures.ts"]) {
    await copyFile(
      join(root, "scripts/local-acceptance", file),
      join(convex, file),
    );
  }
  await writeFile(
    coach,
    `import { scriptedFetch as fetch } from "./scriptedCoach";\n${source}`,
  );
}

export function localConvexTarget(
  envFile: string,
  {
    directory,
    cloudPort,
    sitePort,
  }: { directory: string; cloudPort: number; sitePort: number },
) {
  const env = parseEnv(envFile);
  const deployment = `anonymous:anonymous-${basename(directory)}`;
  const cloudUrl = `http://127.0.0.1:${cloudPort}`;
  if (
    env.CONVEX_DEPLOYMENT !== deployment ||
    env.VITE_CONVEX_URL !== cloudUrl ||
    env.VITE_CONVEX_SITE_URL !== `http://127.0.0.1:${sitePort}`
  ) {
    throw new Error(
      "Local acceptance requires an anonymous loopback deployment.",
    );
  }
  return { deployment, cloudUrl };
}

export async function withLocalServices<T>(
  start: (register: RegisterStop) => Promise<T>,
): Promise<T> {
  const stops: Stop[] = [];
  let completed = false;
  try {
    const result = await start((stop) => stops.push(stop));
    completed = true;
    return result;
  } finally {
    let cleanupFailed = false;
    for (const stop of stops.reverse()) {
      try {
        await stop();
      } catch {
        cleanupFailed = true;
      }
    }
    if (completed && cleanupFailed) {
      // biome-ignore lint/correctness/noUnsafeFinally: A successful smoke requires successful cleanup.
      throw new Error(failure);
    }
  }
}

// Convex 1.52 starts the backend without an interface option, whose default is
// 0.0.0.0. Scope the loopback override to the backend launched by the local CLI.
const loopbackPreload = `
  import childProcess from "node:child_process";
  import { basename } from "node:path";
  import { syncBuiltinESMExports } from "node:module";

  const spawn = childProcess.spawn;
  childProcess.spawn = function (executable, args, options) {
    if (basename(executable) === "convex-local-backend") {
      args = ["--interface", "127.0.0.1", ...args];
    }
    return spawn.call(this, executable, args, options);
  };
  syncBuiltinESMExports();
`;

// Convex releases both sockets between initialization, env set and dev/codegen.
// Keep an exclusive claim across those gaps, including in other runner processes.
async function reservePort(register: RegisterStop) {
  for (;;) {
    await using probe = createServer((socket) => socket.destroy());
    probe.listen(0, "127.0.0.1");
    await once(probe, "listening");
    const address = probe.address();
    if (!address || typeof address === "string") throw new Error(failure);
    const claim = join(tmpdir(), `coach-jack-convex-${address.port}`);
    try {
      await mkdir(claim, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
    register(() => rmdir(claim));
    return address.port;
  }
}

export async function prepareLocalConvex(
  directory: string,
  register: RegisterStop,
  invoke: (args: string[], env: NodeJS.ProcessEnv) => Promise<void> | void,
) {
  const cliHome = join(directory, "cli-home");
  const cache = join(cliHome, ".cache", "convex");
  await mkdir(cache, { recursive: true });
  const binaryCache = join(homedir(), ".cache", "convex", "binaries");
  if (existsSync(binaryCache)) {
    await symlink(binaryCache, join(cache, "binaries"), "dir");
  }
  const toolEnv = {
    PATH: process.env.PATH,
    HOME: cliHome,
    TMPDIR: process.env.TMPDIR,
    CI: process.env.CI,
  };
  // A fresh CLI home and closed stdin select anonymous development. Setting
  // CONVEX_AGENT_MODE would give every project the same "anonymous-agent" name.
  const convexEnv = { ...toolEnv, TMPDIR: cliHome, DISABLE_BEACON: "1" };
  const cli = [
    "--import",
    `data:text/javascript,${encodeURIComponent(loopbackPreload)}`,
    join(root, "node_modules/convex/bin/main.js"),
  ];
  const runConvex = (...args: string[]) => invoke([...cli, ...args], convexEnv);
  const cloudPort = await reservePort(register);
  const sitePort = await reservePort(register);
  const dev = [
    "dev",
    "--local-cloud-port",
    String(cloudPort),
    "--local-site-port",
    String(sitePort),
  ];
  // The CLI's init command is dev --once --skip-push without port options.
  await runConvex(...dev, "--once", "--skip-push");
  const { cloudUrl } = localConvexTarget(
    await readFile(join(directory, ".env.local"), "utf8"),
    { directory, cloudPort, sitePort },
  );
  return {
    cloudUrl,
    runConvex,
    toolEnv,
    startBackend: () =>
      startChild(
        process.execPath,
        [...cli, ...dev, "--typecheck", "enable", "--tail-logs", "disable"],
        directory,
        convexEnv,
      ),
  };
}

function startChild(
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  ipc = false,
) {
  const child = spawn(command, args, {
    cwd,
    env,
    detached: true,
    stdio: ipc ? ["ignore", "ignore", "ignore", "ipc"] : "ignore",
  });
  let running = true;
  const exitCode = new Promise<number | null>((resolve) => {
    child.once("error", () => resolve(null));
    child.once("close", resolve);
  }).finally(() => {
    running = false;
  });

  function signalGroup(signal: NodeJS.Signals) {
    if (!child.pid) return;
    try {
      process.kill(-child.pid, signal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  }

  return {
    child,
    exitCode,
    running: () => running,
    async stop() {
      signalGroup("SIGTERM");
      await Promise.race([exitCode, delay(1000, undefined, { ref: false })]);
      signalGroup("SIGKILL");
      await exitCode;
    },
  };
}

async function runChild(
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  abort: AbortSignal,
  timeoutMs = 60_000,
) {
  await withLocalServices(async (register) => {
    abort.throwIfAborted();
    const child = startChild(command, args, cwd, env);
    register(child.stop);
    const deadline = AbortSignal.any([abort, AbortSignal.timeout(timeoutMs)]);
    let onAbort: () => void = () => {};
    const timeout = new Promise<null>((resolve) => {
      onAbort = () => resolve(null);
      deadline.addEventListener("abort", onAbort, { once: true });
    });
    try {
      if ((await Promise.race([child.exitCode, timeout])) !== 0) {
        throw new Error(failure);
      }
    } finally {
      deadline.removeEventListener("abort", onAbort);
    }
  });
}

async function waitForViewer(
  cloudUrl: string,
  running: () => boolean,
  abort: AbortSignal,
) {
  const deadline = AbortSignal.any([abort, AbortSignal.timeout(30_000)]);
  const client = new ConvexHttpClient(cloudUrl, {
    logger: false,
    fetch: (input, options) =>
      fetch(input, {
        ...options,
        redirect: "error",
        signal: AbortSignal.any([deadline, AbortSignal.timeout(1000)]),
      }),
  });
  while (!deadline.aborted && running()) {
    const viewer = await client
      .query(
        makeFunctionReference<
          "query",
          Record<string, never>,
          { status: string }
        >("pilot:viewer"),
        {},
      )
      .catch(() => null);
    if (viewer?.status === "signedOut") return;
    await delay(200, undefined, { signal: deadline });
  }
  throw new Error(failure);
}

export async function finishLocalPilot(
  signal: AbortSignal,
  worker: () => Promise<PromptPlaywrightRun>,
  read: (run: PromptPlaywrightRun) => Promise<CaseOutcome>,
  purge: () => Promise<{ clean: boolean }>,
) {
  let status: PromptPlaywrightRun["status"] = "blocked";
  let drained = false;
  let verdict: CaseOutcome | undefined;
  try {
    const run = await worker();
    drained = run.drained;
    verdict = run.cases[0]?.verdict;
    const checked = await read(run);
    if (verdict?.outcome !== "failed") verdict = checked;
    status = verdict?.outcome === "passed" ? run.status : "blocked";
  } catch {
    /* An incomplete run still requires verified fixture purge. */
  }
  const { clean } = await purge().catch(() => ({ clean: false }));
  return {
    status: signal.aborted ? "interrupted" : status,
    drained,
    purged: clean,
    verdict,
  };
}

export async function runLocalAcceptance({
  directory,
  provisionAccounts,
  requiredCases,
  promptPilot = false,
  purgeFixtures,
}: {
  directory: string;
  promptPilot?: boolean;
  purgeFixtures: (
    invoke: (name: string, args: object) => unknown,
    registered: Map<string, string>,
  ) => Promise<{ clean: boolean }>;
  provisionAccounts: (
    cloudUrl: string,
    bindProfile: (userId: string, username: string) => Promise<void>,
    roles: Record<string, string>,
    request: typeof fetch,
  ) => Promise<Record<string, Account>>;
  requiredCases: readonly string[];
}): Promise<void> {
  if (process.platform === "win32") {
    throw new Error(failure);
  }
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  const { signal } = controller;
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  for (const name of signals) process.on(name, interrupt);
  try {
    const retries = await withLocalServices(async (register) => {
      const { cloudUrl, runConvex, startBackend, toolEnv } =
        await prepareLocalConvex(directory, register, (args, env) =>
          runChild(process.execPath, args, directory, env, signal),
        );
      const settings = join(directory, "convex.env");
      await writeFile(
        settings,
        [
          "AUTH_GOOGLE_CLIENT_ID=000000000000-acceptance.apps.googleusercontent.com",
          "AUTH_GOOGLE_CLIENT_SECRET=fictional-acceptance-client",
          "COACH_MODEL=fictional/local",
          "KILO_API_KEY=fictional-local",
        ].join("\n"),
      );
      await runConvex("env", "set", "--from-file", settings);
      signal.throwIfAborted();
      const backend = startBackend();
      register(backend.stop);
      await waitForViewer(cloudUrl, backend.running, signal);
      const profiles: { userId: string; username: string }[] = [];
      const accounts = await provisionAccounts(
        cloudUrl,
        async (userId, username) => {
          profiles.push({ userId, username });
        },
        promptPilot ? { "consent-first-log": "alice" } : personas,
        (input, options) =>
          fetch(input, {
            ...options,
            redirect: "error",
            signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
          }),
      );
      await runConvex(
        "run",
        "localFixtures:initialize",
        JSON.stringify({ profiles }),
      );

      await runChild(
        "npm",
        ["run", "build"],
        directory,
        {
          ...toolEnv,
          VITE_CONVEX_URL: cloudUrl,
        },
        signal,
      );
      signal.throwIfAborted();
      // Vite preview installs a SIGTERM handler that exits its process.
      // Its own process leaves the launcher alive to drain and purge.
      const app = startChild(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `
        import { preview } from "vite";
        const server = await preview({logLevel:"silent",preview:{host:"127.0.0.1",port:0}});
        process.send(server.httpServer.address().port);
      `,
        ],
        directory,
        toolEnv,
        true,
      );
      register(app.stop);
      const address = await Promise.race([
        once(app.child, "message", {
          signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        }).then(([port]) => port),
        app.exitCode.then(() => undefined),
      ]);
      if (!Number.isInteger(address)) throw new Error(failure);

      if (promptPilot) {
        const caseId = "consent-first-log";
        const accountId = profiles[0].userId;
        const invoke = (name: string, args: object) =>
          invokeCoachingCli(directory, toolEnv, name, args);
        let context: PromptPlaywrightInput;
        const outcome = await finishLocalPilot(
          signal,
          async () => {
            invoke("acceptanceEvidence:register", { accountId });
            const status = invoke("coachPrompts:status", {
              targetUrl: cloudUrl,
            }) as {
              targetUrl: string;
              active: {
                revision: {
                  revisionId: string;
                  fingerprint: string;
                  sourceCommit: string;
                };
              };
              selection: { model: string };
            };
            if (status.targetUrl !== cloudUrl || profiles.length !== 1)
              throw new Error(failure);
            const { revisionId, fingerprint, sourceCommit } =
              status.active.revision;
            context = {
              caseIds: [caseId],
              candidate: {
                revisionId,
                fingerprint,
                appCommit: sourceCommit,
                model: status.selection.model,
              },
              accounts,
              baseUrl: `http://127.0.0.1:${address}`,
              fixtures: [[caseId, accountId]],
              mode: "strict",
            };
            return runPromptPlaywright({
              directory,
              context,
              signal,
              env: {
                ...toolEnv,
                PLAYWRIGHT_BROWSERS_PATH:
                  process.env.PLAYWRIGHT_BROWSERS_PATH ??
                  join(
                    process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"),
                    "ms-playwright",
                  ),
              },
            });
          },
          async (run) => {
            const [result] = run.cases;
            if (!result) throw new Error(failure);
            const ctx: EvalContext = {
              ...context,
              fixtures: new Map(context.fixtures),
              invoke,
            };
            const { evidence, failures } = await caseEvidence(ctx, result);
            const verdict = caseVerdict({
              ...result,
              failures,
              rows: evidence?.observations,
            });
            if (verdict.outcome !== "passed") return verdict;
            const facts = result.turns[0]?.facts;
            const walk = z
              .object({
                before: z.object({
                  summary: z.object({ totalActivities: z.literal(0) }),
                }),
                after: z.object({
                  summary: z.object({
                    totalActivities: z.literal(1),
                    activities: z.tuple([
                      z.object({
                        date: z.iso.date(),
                        type: z.string().regex(/walk/i),
                        minutes: z.literal(20),
                      }),
                    ]),
                  }),
                }),
              })
              .safeParse(facts);
            if (
              !run.drained ||
              !result.cleanupConfirmed ||
              result.verdict.outcome !== "passed" ||
              !walk.success ||
              walk.data.after.summary.activities[0].date !== facts.date ||
              facts.reviewed !== true ||
              facts.receipts !== 1 ||
              facts.knownMinutes !== 20 ||
              result.turns[0].writes !== 1 ||
              invoke("acceptanceEvidence:removed", {
                accountId,
                recordId: result.turns[0].recordId,
              }) !== true
            )
              throw new Error(failure);
            return verdict;
          },
          () =>
            purgeFixtures(invoke, new Map([[accountId, profiles[0].username]])),
        );
        console.log(
          "Local coaching worker",
          outcome.status,
          "drained",
          outcome.drained,
          "purge confirmed",
          outcome.purged,
          "case verdict",
          outcome.verdict ?? "unavailable",
        );
        if (
          outcome.status !== "completed" ||
          !outcome.drained ||
          !outcome.purged
        )
          throw Error(failure);
        return 0;
      }

      const report = join(directory, "report.json");
      // Playwright writes its report even when an assertion fails. Only print
      // the known cases and locations, never the raw error or browser output.
      const exitedCleanly = await runChild(
        join(root, "node_modules/.bin/playwright"),
        [
          "test",
          "--config",
          "playwright.local.config.ts",
          "--reporter=json",
          `--output=${join(directory, "test-results")}`,
        ],
        root,
        {
          ...toolEnv,
          HOME: homedir(),
          TMPDIR: directory,
          XDG_CACHE_HOME: process.env.XDG_CACHE_HOME,
          PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH,
          PLAYWRIGHT_JSON_OUTPUT_FILE: report,
          LOCAL_ACCEPTANCE_BASE_URL: `http://127.0.0.1:${address}`,
          LOCAL_ACCEPTANCE_CLOUD_URL: cloudUrl,
          LOCAL_ACCEPTANCE_ACCOUNTS: JSON.stringify(accounts),
        },
        signal,
        // The full browser suite runs serially across independent accounts.
        180_000,
      ).then(
        () => true,
        () => false,
      );
      const { suites } = JSON.parse(await readFile(report, "utf8"));
      const assessment = assessBrowserCases(suites, requiredCases);
      if (!exitedCleanly || !assessment.passed) {
        for (const line of assessment.lines) console.error(line);
        throw new Error(failure);
      }
      signal.throwIfAborted();
      return assessment.retries;
    });
    signal.throwIfAborted();
    if (promptPilot) {
      console.log(
        "Local coaching consent-first-log passed. Cleanup confirmed.",
      );
      return;
    }
    for (const title of requiredCases) console.log(`passed ${title}`);
    if (retries > 0) console.log(`Required browser retries ${retries}`);
  } catch {
    throw new Error(failure);
  } finally {
    for (const name of signals) process.off(name, interrupt);
  }
}
