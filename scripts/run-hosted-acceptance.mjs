import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import {
  appendFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual, parseArgs, parseEnv } from "node:util";

const root = fileURLToPath(new URL("../", import.meta.url));

const reviewKey = process.env.PILOT_REVIEW_API_KEY;
delete process.env.PILOT_REVIEW_API_KEY;
const { PILOT_CONVEX_ACCESS_TOKEN, PILOT_KILO_API_KEY } = process.env;
const deploymentEnv = Object.fromEntries(
  [
    "PATH",
    "HOME",
    "CI",
    "PLAYWRIGHT_BROWSERS_PATH",
    "XDG_CACHE_HOME",
    "TMPDIR",
  ].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])),
);

function run(cwd, command, args, env = deploymentEnv, quiet = false) {
  const output = quiet ? "pipe" : "inherit";
  const result = spawnSync(command, args, {
    cwd,
    env,
    stdio: ["ignore", output, output],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Hosted acceptance step failed (${command} ${args[0]}).`);
  }
  return result.stdout;
}

async function update(file, before, after) {
  const original = await readFile(file, "utf8");
  if (!original.includes(before)) throw new Error(`Could not prepare ${file}.`);
  await writeFile(file, original.replace(before, after));
}

export function selectHostedRevision(cwd, { branch, appSource, promptSource }) {
  function git(...args) {
    return spawnSync("git", args, {
      cwd,
      env: deploymentEnv,
      encoding: "utf8",
    });
  }

  if (branch !== undefined || appSource !== undefined) {
    if (!branch || !appSource)
      throw new Error(
        "Candidate branch and app source must be provided together.",
      );
    if (!/^[a-f0-9]{40}$/.test(appSource))
      throw new Error("Candidate app source must be a full Git commit SHA.");
    if (git("check-ref-format", `refs/heads/${branch}`).status !== 0)
      throw new Error("Candidate branch is not a valid branch name.");
    const tip = git(
      "show-ref",
      "--verify",
      "--hash",
      `refs/remotes/origin/${branch}`,
    );
    if (tip.status !== 0 || tip.stdout.trim() !== appSource)
      throw new Error("Candidate SHA must match the origin branch tip.");
    if (
      git("merge-base", "--is-ancestor", "refs/remotes/origin/main", appSource)
        .status !== 0
    )
      throw new Error("Candidate commit must contain origin/main.");
    if (promptSource !== undefined && promptSource !== appSource)
      throw new Error("Candidate app and prompt must use the same commit.");
    return { appCommit: appSource, source: appSource };
  }

  const head = git("rev-parse", "--verify", "HEAD^{commit}");
  const appCommit = head.stdout?.trim() ?? "";
  if (head.status !== 0 || !/^[a-f0-9]{40}$/.test(appCommit))
    throw new Error("Could not resolve HEAD.");
  return { appCommit, source: promptSource ?? appCommit };
}

async function prepareHostedDependencies(directory) {
  for (const manifest of ["package.json", "package-lock.json"]) {
    const [driver, candidate] = await Promise.all([
      readFile(join(root, manifest)),
      readFile(join(directory, manifest)),
    ]);
    if (!driver.equals(candidate)) {
      const env = {
        PATH: process.env.PATH,
        CI: process.env.CI,
        PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH,
      };
      run(directory, "npm", ["ci"], env, true);
      run(
        directory,
        join(directory, "node_modules/.bin/playwright"),
        ["install", "chromium"],
        env,
        true,
      );
      return;
    }
  }
  await symlink(
    join(root, "node_modules"),
    join(directory, "node_modules"),
    "dir",
  );
}

export async function stagePromptCapture(directory) {
  const convex = join(directory, "convex");
  for (const file of [
    "acceptanceEvidence.ts",
    "acceptanceEvidence.test.ts",
    "acceptanceProjection.ts",
  ]) {
    await cp(
      join(root, "scripts/hosted-acceptance/convex", file),
      join(convex, file),
    );
  }
  await update(
    join(convex, "schema.ts"),
    "export default defineSchema({",
    `import { projectedStep } from "./acceptanceProjection";
export default defineSchema({
  acceptanceFixtures: defineTable({accountId:v.id("users")}).index("by_account",["accountId"]),
  acceptanceTurns: defineTable({
    accountId:v.id("users"), ...turnFields,
    revisionId:v.union(v.id("coachPromptRevisions"),v.null()),
    steps:v.array(projectedStep)
  }).index("by_turn",["accountId","recordId","conversationId","turnId"]),`,
  );
  await update(
    join(convex, "coachTurns.ts"),
    "export const reserve = internalMutation({",
    `import { expectTurn } from "./acceptanceEvidence";
export const reserve = internalMutation({`,
  );
  await update(
    join(convex, "coachTurns.ts"),
    'const id = await ctx.db.insert("coachTurns", {',
    `await expectTurn(ctx,record.accountId,turn,prompt?.revisionId);
    const id = await ctx.db.insert("coachTurns", {`,
  );
  await update(
    join(convex, "coach.ts"),
    "export const sendTurn = action({",
    `import { projectStep } from "./acceptanceProjection";
export const sendTurn = action({`,
  );
  await update(
    join(convex, "coach.ts"),
    "stopWhen: isStepCount(6),",
    `stopWhen: isStepCount(6),
        include: { responseBody: true },
        onStepEnd: async (step) => {
          await ctx.runMutation(internal.acceptanceEvidence.capture, {...turn, step: projectStep(step)});
        },`,
  );
}

async function prepare(directory, appCommit, capture) {
  const entries = [
    "convex",
    "web",
    "package.json",
    "index.html",
    "vite.config.ts",
    ...(capture ? ["vitest.config.ts"] : []),
    "tsconfig.json",
  ];
  if (appCommit) {
    const archive = join(directory, "snapshot.tar");
    run(root, "git", [
      "archive",
      "--output",
      archive,
      appCommit,
      ...entries,
      "package-lock.json",
      "scripts/hosted-acceptance",
      "playwright.config.ts",
      "e2e",
    ]);
    run(directory, "tar", ["-xf", archive]);
    await rm(archive);
  } else {
    for (const entry of entries) {
      await cp(join(root, entry), join(directory, entry), { recursive: true });
    }
  }
  if (appCommit) await prepareHostedDependencies(directory);
  else
    await symlink(
      join(root, "node_modules"),
      join(directory, "node_modules"),
      "dir",
    );
  await cp(
    join(appCommit ? directory : root, "scripts/hosted-acceptance"),
    directory,
    {
      recursive: true,
      filter: (path) =>
        !/\/acceptance(?:Evidence|Projection)(?:\.test)?\.ts$/.test(path),
    },
  );
  if (capture) await stagePromptCapture(directory);
  const config = join(directory, "convex/convex.config.ts");
  await update(
    config,
    'import { defineApp } from "convex/server";',
    `import acceptancePassword from "@convex-dev/auth/components/password/convex.config.js";
import acceptanceUsername from "@convex-dev/auth/components/username/convex.config.js";
import { defineApp } from "convex/server";`,
  );
  await update(
    config,
    "app.use(staticHosting);",
    `app.use(staticHosting);
app.use(acceptancePassword, { name: "acceptancePassword" });
app.use(acceptanceUsername, { name: "acceptanceUsername" });`,
  );
  const main = join(directory, "web/main.tsx");
  await update(
    main,
    'import App from "./App";',
    `import App from "./App";
import { AcceptanceSignIn } from "./AcceptanceSignIn";`,
  );
  await update(
    main,
    "      <App />",
    '      {location.pathname === "/acceptance-sign-in" ? <AcceptanceSignIn /> : <App />}',
  );
}

async function verifyStaged(directory) {
  const localEnv = { PATH: process.env.PATH, CONVEX_AGENT_MODE: "anonymous" };
  const convex = join(root, "node_modules/convex/bin/main.js");
  run(directory, process.execPath, [convex, "init"], localEnv);
  const selected = parseEnv(
    await readFile(join(directory, ".env.local"), "utf8"),
  );
  if (
    !/^anonymous:anonymous-[a-z0-9-]+$/.test(
      selected.CONVEX_DEPLOYMENT ?? "",
    ) ||
    !/^http:\/\/127\.0\.0\.1:\d+$/.test(selected.VITE_CONVEX_URL ?? "")
  ) {
    throw new Error(
      "Staged verification requires an anonymous local Convex deployment.",
    );
  }
  run(
    directory,
    process.execPath,
    [convex, "codegen", "--typecheck", "enable"],
    localEnv,
  );
  run(
    directory,
    "npm",
    ["test", "--", "convex/acceptanceEvidence.test.ts"],
    localEnv,
  );
  run(directory, "npm", ["run", "typecheck"], localEnv);
  run(directory, "npm", ["run", "build"], localEnv);
}

async function readRequiredTitles(directory) {
  const titles = await readFile(
    join(directory, "e2e/required-cases.json"),
    "utf8",
  ).then(JSON.parse);
  validateRequiredTitles(titles);
  return titles;
}

function validateRequiredTitles(titles, allowEmpty = false) {
  if (
    !Array.isArray(titles) ||
    (!allowEmpty && titles.length === 0) ||
    new Set(titles).size !== titles.length ||
    !titles.every((title) => typeof title === "string" && title.trim())
  ) {
    throw new Error("Invalid required hosted browser cases.");
  }
}

export async function browserSmoke(
  directory,
  env,
  executable = join(root, "node_modules/.bin/playwright"),
  baseline = [],
  { workers = 1, collectEvidence } = {},
) {
  if (workers !== 1 && workers !== 2)
    throw new Error("Supply --browser-workers 1 or 2.");
  validateRequiredTitles(baseline, true);
  const titles = [
    ...new Set([...baseline, ...(await readRequiredTitles(directory))]),
  ];
  const report = join(directory, "report.json");
  const result = spawnSync(
    executable,
    [
      "test",
      "--reporter=json",
      "--workers",
      String(workers),
      `--output=${join(directory, "test-results")}`,
    ],
    {
      cwd: directory,
      env: {
        ...env,
        PILOT_BROWSER_WORKERS: String(workers),
        PLAYWRIGHT_JSON_OUTPUT_FILE: report,
      },
      stdio: "ignore",
    },
  );
  if (result.error) throw result.error;
  const outcomes = await readFile(report, "utf8").catch(() => {
    throw new Error("Playwright did not produce a hosted acceptance report.");
  });
  const { assessBrowserCases } = await import("./hosted-acceptance-report.mts");
  let suites;
  try {
    suites = JSON.parse(outcomes).suites;
  } catch {
    throw new Error("Invalid Playwright report.");
  }
  const { passed, retries, lines, cases } = assessBrowserCases(suites, titles);
  for (const line of lines) console.log(line);
  if (retries > 0) console.log(`Required browser retries ${retries}`);
  if (result.status !== 0 || !passed)
    throw new Error("Hosted browser acceptance did not pass.");
  if (collectEvidence) {
    if (cases === null)
      throw new Error("Invalid required hosted browser case result.");
    collectEvidence(cases, titles);
  }
  return lines;
}

function scope() {
  const project = process.env.PILOT_CONVEX_PROJECT;
  const invalid = [];
  if (!project || !/^[a-z0-9-]+:[a-z0-9-]+$/.test(project))
    invalid.push("PILOT_CONVEX_PROJECT");
  if (!PILOT_CONVEX_ACCESS_TOKEN?.trim())
    invalid.push("PILOT_CONVEX_ACCESS_TOKEN");
  if (!PILOT_KILO_API_KEY?.trim()) invalid.push("PILOT_KILO_API_KEY");
  if (invalid.length)
    throw new Error(
      `Hosted acceptance deployment is disabled because these settings are missing or invalid (${invalid.join(", ")}).`,
    );
  return project;
}

async function provision(directory, project, runId) {
  const convex = join(root, "node_modules/.bin/convex");
  const provisionEnv = {
    ...deploymentEnv,
    CONVEX_OVERRIDE_ACCESS_TOKEN: PILOT_CONVEX_ACCESS_TOKEN,
  };
  run(
    directory,
    convex,
    [
      "deployment",
      "create",
      `${project}:dev/hosted-acceptance-${runId}`,
      "--type",
      "dev",
      "--select",
      "--expiration",
      "in 2 hours",
    ],
    provisionEnv,
  );
  const selected = parseEnv(
    await readFile(join(directory, ".env.local"), "utf8"),
  );
  const deployment = /^dev:([a-z0-9-]+)$/.exec(
    selected.CONVEX_DEPLOYMENT ?? "",
  )?.[1];
  if (!deployment)
    throw new Error(
      "Convex did not select the new cloud development deployment.",
    );

  const keyPath = join(directory, ".acceptance-deploy-key");
  await writeFile(keyPath, "", { mode: 0o600 });
  run(
    directory,
    convex,
    [
      "deployment",
      "token",
      "create",
      "hosted-acceptance",
      "--deployment",
      deployment,
      "--save-env",
      keyPath,
    ],
    provisionEnv,
    true,
  );
  const { CONVEX_DEPLOY_KEY: key } = parseEnv(await readFile(keyPath, "utf8"));
  await rm(keyPath);
  if (!key?.startsWith(`dev:${deployment}|`))
    throw new Error(
      "Convex did not issue a key for the disposable development deployment.",
    );
  return {
    key,
    deployment,
    baseUrl: `https://${deployment}.convex.site`,
    cloudUrl: `https://${deployment}.convex.cloud`,
  };
}

const hostedPersonas = {
  alice: "alice",
  bob: "bob",
  uninvited: "uninvited",
  shared: "alice",
  decisions: "alice",
  reflections: "alice",
  duration: "alice",
};

async function provisionAccounts(
  cloudUrl,
  bindProfile,
  personas = hostedPersonas,
  request,
) {
  const [{ ConvexHttpClient }, { makeFunctionReference }] = await Promise.all([
    import("convex/browser"),
    import("convex/server"),
  ]);
  const client = new ConvexHttpClient(cloudUrl, {
    logger: false,
    fetch: request,
  });
  const signUp = makeFunctionReference(
    "acceptanceAuth:signUpWithUsernamePassword",
  );
  const signOut = makeFunctionReference("auth:signOut");
  const accounts = {};
  for (const [role, persona] of Object.entries(personas)) {
    const account = {
      username: `${persona}-${randomUUID()}`,
      password: randomBytes(32).toString("base64url"),
    };
    const { userId, refreshToken } = await client
      .mutation(signUp, account)
      .then((result) => {
        if (result.status !== "complete")
          throw new Error("Registration was rejected.");
        return result.tokens;
      })
      .catch(() => {
        throw new Error(`Could not create the ${role} fixture account.`);
      });
    await client.mutation(signOut, { refreshToken }).catch(() => {
      throw new Error(`Could not close the ${role} setup session.`);
    });
    await bindProfile(userId, account.username, role);
    accounts[role] = account;
  }
  return accounts;
}

async function checkVisibility(cloudUrl, account, capture) {
  const { ConvexHttpClient } = await import("convex/browser");
  const { makeFunctionReference: ref } = await import("convex/server");
  const client = new ConvexHttpClient(cloudUrl, { logger: false });
  const session = await client.mutation(
    ref("acceptanceAuth:signInWithUsernamePassword"),
    account,
  );
  if (session.status !== "complete") throw new Error();
  const { accessToken, refreshToken } = session.tokens;
  try {
    client.setAuth(accessToken);
    const viewer = await client.query(ref("pilot:viewer"), {});
    if (viewer.status !== "admitted") throw new Error();
    for (const [method, name] of [
      ["mutation", "coachPrompts:prepareStage"],
      ["mutation", "coachPrompts:stage"],
      ["query", "coachPrompts:status"],
      ["mutation", "coachPrompts:activate"],
      ["mutation", "acceptancePrompt:activateCandidate"],
      ["query", "coachPrompts:liveVerificationTarget"],
      ["action", "coach:verifyLivePrompt"],
      ["mutation", "planDeclines:backfill"],
      ["mutation", "planDeclines:decline"],
      ["mutation", "acceptanceDecisions:seedLegacyDecline"],
      ["mutation", "acceptanceDecisions:cleanupLegacyDecline"],
      ...(capture
        ? [
            ["mutation", "acceptanceEvidence:register"],
            ["mutation", "acceptanceEvidence:capture"],
            ["query", "acceptanceEvidence:read"],
            ["query", "acceptanceEvidence:snapshot"],
            ["query", "acceptanceEvidence:removed"],
            ["mutation", "acceptanceEvidence:purge"],
          ]
        : []),
    ]) {
      try {
        await client[method](ref(name), {});
      } catch (error) {
        if (
          error.message.includes(`Could not find public function for '${name}'`)
        )
          continue;
      }
      throw new Error();
    }
  } finally {
    await client.mutation(ref("auth:signOut"), { refreshToken });
  }
}

async function reviewWindow(minutes, baseUrl, accounts) {
  const directory = join(root, ".local");
  await mkdir(directory, { recursive: true });
  const file = join(directory, `review-${randomUUID()}.json`);
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  try {
    await writeFile(file, JSON.stringify({ baseUrl, accounts }), {
      mode: 0o600,
      flag: "wx",
    });
    console.log(
      `Review window open for ${minutes} minutes. Sign-in details in ${file}`,
    );
    await delay(minutes * 60000, undefined, { signal: controller.signal });
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
    await rm(file, { force: true });
  }
}

export async function evaluateCandidate({
  appCommit,
  source,
  deployment,
  deploy,
  operator,
  browser,
}) {
  const startedAt = new Date().toISOString();
  await deploy();
  const staged = await operator.stage(source ?? appCommit);
  const { activationId, revision, selection } = await operator.invoke(
    "acceptancePrompt:activateCandidate",
    {
      revisionId: staged.revisionId,
      expectedActivationId: null,
      requestId: randomUUID(),
      operatorId: "hosted-acceptance",
    },
  );
  if (
    !isDeepStrictEqual(staged, revision) ||
    !/^[a-zA-Z0-9_-]+$/.test(activationId ?? "") ||
    !/^[a-zA-Z0-9._/-]+$/.test(selection.model ?? "") ||
    !selection.providers.every((provider) => /^[a-zA-Z0-9._-]+$/.test(provider))
  )
    throw new Error("Unexpected candidate activation.");
  const metadata = {
    deployment,
    appCommit,
    ...staged,
    activationId,
    gateway: "kilo",
    model: selection.model,
    providers: selection.providers,
    startedAt,
  };
  console.log("Hosted candidate", JSON.stringify(metadata));
  const cases = await browser(metadata);
  const closing = await operator.invoke("coachPrompts:status", {});
  if (
    closing.active?.activationId !== activationId ||
    !isDeepStrictEqual(closing.selection, selection)
  )
    throw new Error(
      "Hosted evidence incomplete. Activation or model selection changed.",
    );
  return {
    ...metadata,
    visibility: "passed",
    cases,
    finishedAt: new Date().toISOString(),
  };
}

export function invokeHostedFunction(convex, name, args) {
  // The Convex CLI emits no stdout for a successful null result.
  const output = convex(["run", name, JSON.stringify(args)]).toString();
  return output === "" ? null : JSON.parse(output);
}

export function purgePromptEvidence(invoke) {
  for (let i = 0; i < 20; i++) {
    const clean = invoke("acceptanceEvidence:purge", {});
    if (clean === true) return;
    if (clean !== false) break;
  }
  throw new Error("Private evidence purge unconfirmed.");
}

async function main() {
  const { values } = parseArgs({
    options: {
      "check-config": { type: "boolean" },
      "browser-workers": { type: "string", default: "1" },
      "evidence-file": { type: "string" },
      "prompt-evidence-file": { type: "string" },
      "build-only": { type: "boolean" },
      "verify-staged": { type: "boolean" },
      "prompt-evals": { type: "boolean" },
      "smoke-local": { type: "boolean" },
      "candidate-branch": { type: "string" },
      "app-source": { type: "string" },
      "prompt-source": { type: "string" },
      "review-minutes": { type: "string" },
    },
  });
  const promptFile = values["prompt-evidence-file"];
  if (promptFile !== undefined) {
    if (
      !promptFile.trim() ||
      !values["evidence-file"] ||
      values["candidate-branch"] ||
      values["app-source"] ||
      values["review-minutes"] ||
      values["browser-workers"] !== "1" ||
      process.env.GITHUB_REF !== "refs/heads/main" ||
      !process.env.GITHUB_SHA ||
      process.env.GITHUB_SHA !== values["prompt-source"]
    )
      throw new Error("Prompt evidence requires a trusted main run.");
    values["prompt-evals"] = true;
  }
  let browserCaseIds = [];
  if (values["prompt-evals"]) {
    const { loadPromptBrowser } = await import("./prompt-evals.mts");
    browserCaseIds = (await loadPromptBrowser()).browserCaseIds;
  }
  const browserWorkers = values["browser-workers"];
  if (browserWorkers !== "1" && browserWorkers !== "2")
    throw new Error("Supply --browser-workers 1 or 2.");
  const workers = Number(browserWorkers);
  const evidenceFile = values["evidence-file"];
  const { GITHUB_ACTIONS, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT } = process.env;
  const runAttempt = Number(GITHUB_RUN_ATTEMPT);
  if (
    evidenceFile !== undefined &&
    (!evidenceFile.trim() ||
      values["check-config"] ||
      values["build-only"] ||
      values["verify-staged"] ||
      values["smoke-local"] ||
      GITHUB_ACTIONS !== "true" ||
      !/^[1-9][0-9]*$/.test(GITHUB_RUN_ID ?? "") ||
      !/^[1-9][0-9]*$/.test(GITHUB_RUN_ATTEMPT ?? "") ||
      !Number.isSafeInteger(runAttempt))
  ) {
    throw new Error(
      "--evidence-file requires hosted GitHub Actions with a valid run ID and attempt.",
    );
  }
  const candidate = {
    branch: values["candidate-branch"],
    appSource: values["app-source"],
    promptSource: values["prompt-source"],
  };
  const hasCandidate =
    candidate.branch !== undefined || candidate.appSource !== undefined;
  if (values["check-config"]) {
    if (hasCandidate) selectHostedRevision(root, candidate);
    scope();
    return;
  }
  const minutes = values["review-minutes"];
  if (minutes !== undefined && !/^(?:[1-9]|[1-5][0-9]|60)$/.test(minutes))
    throw new Error("Supply --review-minutes from 1 to 60.");
  const project =
    values["build-only"] || values["verify-staged"] || values["smoke-local"]
      ? undefined
      : scope();
  if (workers === 2 && !project)
    throw new Error("Two browser workers require hosted acceptance.");
  if (hasCandidate && !project)
    throw new Error("Candidate selection requires hosted acceptance.");
  const setupStart = performance.now();
  const revision = project ? selectHostedRevision(root, candidate) : undefined;
  const directory = await mkdtemp(
    join(tmpdir(), "coach-jack-hosted-acceptance-"),
  );
  let diagnostic;
  let promptOutcomes;
  let benchmark;
  let evidence;
  let browserEvidence;
  let setupMs = null;
  let deployMs = null;
  let fixtureProvisionMs = null;
  let browserMs = null;
  let inviteCleanupMs = 0;
  try {
    if (promptFile) {
      const { startPromptDiagnostic } = await import(
        "./verify-prompt-evidence.mts"
      );
      if (revision.appCommit !== process.env.GITHUB_SHA)
        throw new Error("Prompt candidate mismatch.");
      diagnostic = startPromptDiagnostic(reviewKey, PILOT_KILO_API_KEY);
    }
    await prepare(
      directory,
      revision?.appCommit,
      values["prompt-evals"] || values["verify-staged"],
    );
    if (values["smoke-local"]) {
      const { runLocalAcceptance } = await import("./local-acceptance.mts");
      await runLocalAcceptance({
        directory,
        provisionAccounts,
        requiredCases: [
          "an invited account shares a saved activity across sessions and keeps it private",
          "a signed-in uninvited account cannot start a record",
        ],
      });
      return;
    }
    if (values["verify-staged"]) {
      await verifyStaged(directory);
      return;
    }
    if (!project) {
      run(directory, "npm", ["run", "build"], {
        ...deploymentEnv,
        VITE_CONVEX_URL: "https://fictional.convex.cloud",
      });
      return;
    }

    if (!revision) throw new Error("Missing hosted app revision.");
    const runId = randomUUID();
    const deployStart = performance.now();
    const { baseUrl, cloudUrl, key, deployment } = await provision(
      directory,
      project,
      runId,
    );
    const scopedEnv = { ...deploymentEnv, CONVEX_DEPLOY_KEY: key };
    const convex = (args) =>
      run(
        directory,
        join(root, "node_modules/.bin/convex"),
        args,
        scopedEnv,
        true,
      );
    const settings = {
      SITE_URL: baseUrl,
      AUTH_GOOGLE_CLIENT_ID:
        "000000000000-acceptance.apps.googleusercontent.com",
      AUTH_GOOGLE_CLIENT_SECRET: "fictional-acceptance-client",
      KILO_API_KEY: PILOT_KILO_API_KEY,
      ...(process.env.PILOT_COACH_MODEL
        ? { COACH_MODEL: process.env.PILOT_COACH_MODEL }
        : {}),
    };
    const settingsDirectory = await mkdtemp(
      join(tmpdir(), "coach-hosted-settings-"),
    );
    try {
      const settingsFile = join(settingsDirectory, "convex.env");
      await writeFile(
        settingsFile,
        Object.entries(settings)
          .map(([name, value]) => `${name}=${JSON.stringify(value)}`)
          .join("\n"),
        { mode: 0o600 },
      );
      convex(["env", "set", "--force", "--from-file", settingsFile]);
    } finally {
      await rm(settingsDirectory, { recursive: true, force: true });
    }
    const { createPromptOperator } = await import(
      "./coach-prompt-operator.mjs"
    );
    const operator = createPromptOperator({
      root,
      target: deployment,
      deployKey: key,
    });
    let backfill;
    const metadata = await evaluateCandidate({
      appCommit: revision.appCommit,
      deployment,
      operator,
      source: revision.source,
      deploy: () =>
        run(
          directory,
          join(directory, "node_modules/.bin/convex"),
          ["dev", "--once", "--typecheck", "enable", "--tail-logs", "disable"],
          scopedEnv,
          true,
        ),
      browser: async (candidate) => {
        deployMs = performance.now() - deployStart;
        const backfillStart = performance.now();
        const invoke = (name, args) => invokeHostedFunction(convex, name, args);
        const { rehearseHostedBackfill } = await import(
          "./hosted-backfill.mts"
        );
        const fixture = invoke("acceptanceDecisions:seedLegacyDecline", {});
        try {
          backfill = rehearseHostedBackfill(
            (args) => invoke("planDeclines:backfill", args),
            1,
          );
        } finally {
          let clean = false;
          for (let attempt = 0; !clean && attempt < 15; attempt++) {
            clean = invoke("acceptanceDecisions:cleanupLegacyDecline", fixture);
            if (!clean) await delay(1000);
          }
          if (!clean) {
            // biome-ignore lint/correctness/noUnsafeFinally: Acceptance requires confirmed fixture purge.
            throw new Error("Could not confirm legacy fixture cleanup.");
          }
        }
        console.log("Hosted legacy decline rehearsal and purge passed.");
        const uploadStart = performance.now();
        run(
          directory,
          "npx",
          ["--no-install", "@convex-dev/static-hosting", "upload", "--build"],
          scopedEnv,
          true,
        );

        const fixtureStart = performance.now();
        deployMs = Math.round(deployMs + fixtureStart - uploadStart);
        const capture = values["prompt-evals"];
        const fixtures = new Map();
        const personas = { ...hostedPersonas };
        for (const caseId of browserCaseIds) personas[caseId] = "alice";
        const accounts = await provisionAccounts(
          cloudUrl,
          (userId, username, role) => {
            fixtures.set(role, userId);
            convex([
              "run",
              "acceptanceAuth:setFixtureEmail",
              JSON.stringify({ userId, username }),
            ]);
          },
          personas,
        );
        const addresses = Object.entries(accounts)
          .filter(([role]) => role !== "uninvited")
          .map(([, { username }]) => `${username}@example.test`);
        const setInvite = (email, enabled) =>
          convex([
            "run",
            "pilot:setInvite",
            JSON.stringify({ email, enabled }),
          ]);
        try {
          for (const email of addresses) setInvite(email, true);
          if (capture) {
            for (const accountId of fixtures.values())
              invoke("acceptanceEvidence:register", { accountId });
          }
          await checkVisibility(cloudUrl, accounts.alice, capture).catch(() => {
            throw new Error(
              "Admitted session internal function visibility check failed.",
            );
          });
          console.log(
            "Admitted session internal function visibility check passed.",
          );
          const browserEnv = {
            ...deploymentEnv,
            PILOT_BASE_URL: baseUrl,
            PILOT_TEST_ACCOUNTS: JSON.stringify(
              Object.fromEntries(
                Object.keys(hostedPersonas).map((role) => [
                  role,
                  accounts[role],
                ]),
              ),
            ),
          };
          const requiredTitles = await readRequiredTitles(root);
          const browserStart = performance.now();
          setupMs = Math.round(browserStart - setupStart);
          fixtureProvisionMs = Math.round(
            uploadStart - backfillStart + browserStart - fixtureStart,
          );
          let cases;
          try {
            cases = await browserSmoke(
              directory,
              browserEnv,
              join(directory, "node_modules/.bin/playwright"),
              requiredTitles,
              {
                workers,
                collectEvidence: evidenceFile
                  ? (cases, requiredCases) => {
                      browserEvidence = { cases, requiredCases };
                    }
                  : undefined,
              },
            );
          } finally {
            browserMs = Math.round(performance.now() - browserStart);
          }
          if (capture) {
            const { checkPromptSuite } = await import("./prompt-evals.mts");
            promptOutcomes = await checkPromptSuite(
              {
                candidate,
                ...diagnostic?.hooks(candidate),
                fixtures,
                baseUrl,
                accounts,
                invoke,
              },
              directory,
            ).catch(() => {
              throw new Error("Prompt acceptance blocked or failed.");
            });
          }
          if (minutes) await reviewWindow(Number(minutes), baseUrl, accounts);
          return cases;
        } finally {
          const inviteCleanupStart = performance.now();
          let cleanupError;
          if (capture) {
            try {
              purgePromptEvidence(invoke);
            } catch {
              cleanupError = new Error("Private evidence purge unconfirmed.");
            }
          }
          for (const email of addresses) {
            try {
              setInvite(email, false);
            } catch (error) {
              cleanupError = error;
            }
          }
          inviteCleanupMs = performance.now() - inviteCleanupStart;
          // biome-ignore lint/correctness/noUnsafeFinally: Failed invite cleanup must fail the run even when the browser check also failed.
          if (cleanupError) throw cleanupError;
        }
      },
    });
    console.log(
      "Hosted evidence",
      JSON.stringify({
        ...metadata,
        ...(values["candidate-branch"]
          ? { candidateBranch: values["candidate-branch"] }
          : {}),
        backfill,
      }),
    );
    if (evidenceFile) {
      if (!browserEvidence) throw new Error("Missing hosted browser evidence.");
      const { verifyHostedEvidence } = await import(
        "./hosted-release-evidence.mts"
      );
      const { appCommit, sourceCommit, fingerprint } = metadata;
      const identity = {
        runId: GITHUB_RUN_ID,
        runAttempt,
        appCommit: revision.appCommit,
        sourceCommit,
        fingerprint,
      };
      evidence = verifyHostedEvidence(
        {
          version: 1,
          ...identity,
          appCommit,
          deployment: metadata.deployment,
          activationId: metadata.activationId,
          model: metadata.model,
          providers: metadata.providers,
          startedAt: metadata.startedAt,
          finishedAt: metadata.finishedAt,
          visibility: metadata.visibility,
          cases: browserEvidence.cases,
          backfill,
        },
        { ...identity, requiredCases: browserEvidence.requiredCases },
      );
    }
    benchmark = {
      deployment: metadata.deployment,
      appCommit: metadata.appCommit,
      fingerprint: metadata.fingerprint,
      model: metadata.model,
      providers: metadata.providers,
      workers,
      browserMs,
      requiredCasesPassed: true,
      cleanupPassed: true,
      gateway429: null,
    };
  } finally {
    diagnostic?.close();
    const directoryCleanupStart = performance.now();
    try {
      await rm(directory, { recursive: true, force: true });
    } finally {
      if (project) {
        const cleanupMs = Math.round(
          inviteCleanupMs + (performance.now() - directoryCleanupStart),
        );
        if (diagnostic && process.env.GITHUB_STEP_SUMMARY) {
          const { calibrationMs, promptCasesMs, providerLookupMs, reviewerMs } =
            diagnostic.timing;
          await appendFile(
            process.env.GITHUB_STEP_SUMMARY,
            `Prompt cases ${promptCasesMs} ms · provider lookup ${providerLookupMs} ms · review ${reviewerMs} ms · calibration during setup ${calibrationMs} ms\n`,
          );
        }
        console.log(
          "Hosted phase timing",
          JSON.stringify({
            workers,
            setupMs,
            deployMs,
            fixtureProvisionMs,
            browserMs,
            cleanupMs,
            ...diagnostic?.timing,
          }),
        );
      }
    }
  }
  if (evidenceFile) {
    const promptEvidence = diagnostic?.project(evidence, promptOutcomes);
    await writeFile(evidenceFile, `${JSON.stringify(evidence)}\n`, {
      flag: "wx",
      mode: 0o600,
    });
    if (promptFile && promptEvidence)
      await writeFile(promptFile, `${JSON.stringify(promptEvidence)}\n`, {
        flag: "wx",
        mode: 0o600,
      });
  }
  console.log("Hosted worker benchmark", JSON.stringify(benchmark));
}

if (import.meta.main) await main();
