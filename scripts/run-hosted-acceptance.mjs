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
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import {
  isDeepStrictEqual,
  parseArgs,
  parseEnv,
  stripVTControlCharacters,
} from "node:util";

const root = fileURLToPath(new URL("../", import.meta.url));

const reviewKey = process.env.PILOT_REVIEW_API_KEY;
delete process.env.PILOT_REVIEW_API_KEY;
delete process.env.PILOT_KILO_ROUTE_READ_TOKEN;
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

function run(
  cwd,
  command,
  args,
  env = deploymentEnv,
  quiet = false,
  timeout,
  classifyFailure,
) {
  const output = quiet ? "pipe" : "inherit";
  const result = spawnSync(command, args, {
    cwd,
    env,
    timeout,
    stdio: ["ignore", output, output],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw (
      classifyFailure?.(result) ??
      new Error(`Hosted acceptance step failed (${command} ${args[0]}).`)
    );
  }
  return result.stdout;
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

export async function stagePromptCapture(
  directory,
  fixtures = join(root, "scripts/hosted-acceptance"),
  capture = true,
) {
  const convex = join(directory, "convex");
  if (capture)
    await cp(
      join(convex, "coachToolEvidence.ts"),
      join(convex, "pilotToolEvidence.ts"),
    );
  for (const [source, target] of [
    ["acceptanceEvidence.ts", "acceptanceEvidence.ts"],
    ["acceptanceProjection.ts", "acceptanceProjection.ts"],
    ...(capture
      ? [
          ["acceptanceEvidence.test.ts", "acceptanceEvidence.test.ts"],
          ["acceptanceToolEvidence.ts", "coachToolEvidence.ts"],
        ]
      : []),
    ["acceptanceTables.ts", "coachEvidenceTables.ts"],
  ]) {
    await cp(join(fixtures, "convex", source), join(convex, target));
  }
}

async function prepare(
  directory,
  appCommit,
  capture,
  reminders = false,
  cleanup = false,
) {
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
  await stageAcceptance(
    directory,
    join(appCommit ? directory : root, "scripts/hosted-acceptance"),
    capture,
    reminders,
    cleanup,
  );
}

export async function stageAcceptance(
  directory,
  fixtures,
  capture,
  reminders = false,
  cleanup = false,
) {
  await cp(fixtures, directory, {
    recursive: true,
    filter: (path) =>
      (reminders || !path.endsWith("/acceptanceReminders.ts")) &&
      !/\/acceptance(?:Evidence|Projection|ToolEvidence|Tables)(?:\.test)?\.ts$/.test(
        path,
      ),
  });
  if (capture || cleanup)
    await stagePromptCapture(directory, fixtures, Boolean(capture));
}

export async function verifyStaged(directory) {
  const { prepareLocalConvex, withLocalServices } = await import(
    "./local-acceptance.mts"
  );
  const localEnv = await withLocalServices(async (register) => {
    const { runConvex, toolEnv } = await prepareLocalConvex(
      directory,
      register,
      (args, env) => run(directory, process.execPath, args, env),
    );
    await runConvex("codegen", "--typecheck", "enable");
    return toolEnv;
  });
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

class CandidateDrift extends Error {}

export async function browserSmoke(
  directory,
  env,
  executable = join(root, "node_modules/.bin/playwright"),
  baseline = [],
  { workers = 1, collectEvidence, observeCases } = {},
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
  const { passed, retries, lines, cases } = assessBrowserCases(
    suites,
    titles,
    observeCases,
  );
  for (const line of lines) console.log(line);
  if (retries > 0) console.log(`Required browser retries ${retries}`);
  if (result.status !== 0 || !passed) {
    throw new Error("Hosted browser acceptance did not pass.");
  }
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

class ProvisionScopeError extends Error {}

function runScopedProvisionCommand(cwd, command, args, env) {
  return run(cwd, command, args, env, true, 60_000, ({ status, stderr }) => {
    if (status !== 1) return;
    const diagnostic = stripVTControlCharacters(stderr.toString());
    // The pinned CLI prints the HTTP status, or forwards the backend's explicit
    // permission diagnostic when it simplifies a 403 response.
    if (
      /^(?:✖ )?Error fetching +(?:(?:GET|POST) +)?https:\/\/\S+ +(401 Unauthorized|403 Forbidden)(?::|$)/m.test(
        diagnostic,
      ) ||
      /^(?:✖ )?You do not have permission to perform this operation(?: \([\w:-]+\))?\.$/m.test(
        diagnostic,
      )
    ) {
      return new ProvisionScopeError();
    }
  });
}

async function provision(
  directory,
  project,
  runId,
  runCommand = run,
  checkDeployment,
) {
  const convex = join(root, "node_modules/.bin/convex");
  const provisionEnv = {
    ...deploymentEnv,
    CONVEX_OVERRIDE_ACCESS_TOKEN: PILOT_CONVEX_ACCESS_TOKEN,
  };
  runCommand(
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

  checkDeployment?.(deployment);
  const keyPath = join(directory, ".acceptance-deploy-key");
  await writeFile(keyPath, "", { mode: 0o600 });
  runCommand(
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
  onRegistered,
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
    onRegistered?.(userId, account.username, role);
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

async function reviewWindow(minutes, baseUrl, accounts, signal) {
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
    await delay(minutes * 60000, undefined, {
      signal: signal ?? controller.signal,
    });
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
    await rm(file, { force: true });
  }
}

async function openCandidate({
  appCommit,
  source,
  deployment,
  deploy,
  operator,
}) {
  const {
    validCommit,
    validFingerprint,
    validId,
    validDeployment,
    validSelection,
  } = await import("./hosted-candidate-identity.mts");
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
    !validId(activationId) ||
    !validId(staged?.revisionId) ||
    !validFingerprint(staged?.fingerprint) ||
    !validCommit(staged?.sourceCommit) ||
    !validDeployment(deployment) ||
    !validCommit(appCommit) ||
    !validSelection(selection)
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
  return metadata;
}

export async function evaluateCandidate({ browser, onClosing, ...setup }) {
  const { validCommit, validFingerprint, validId, validSelection } =
    await import("./hosted-candidate-identity.mts");
  const metadata = await openCandidate(setup);
  const { activationId, model, providers } = metadata;
  const selection = { model, providers };
  const operator = setup.operator;
  async function verifyClosing() {
    try {
      const closing = await operator.invoke("coachPrompts:status", {});
      if (
        onClosing &&
        (!closing ||
          !("active" in closing) ||
          (closing.active !== null &&
            (!validId(closing.active?.activationId) ||
              !validId(closing.active.revision?.revisionId) ||
              !validCommit(closing.active.revision?.sourceCommit) ||
              !validFingerprint(closing.active.revision?.fingerprint))) ||
          !validSelection(closing.selection))
      )
        throw new Error("Closing verification unavailable.");
      if (
        closing.active?.activationId !== activationId ||
        closing.active?.revision?.revisionId !== metadata.revisionId ||
        closing.active?.revision?.sourceCommit !== metadata.sourceCommit ||
        closing.active?.revision?.fingerprint !== metadata.fingerprint ||
        !isDeepStrictEqual(closing.selection, selection)
      )
        throw new CandidateDrift(
          "Hosted evidence incomplete. Activation or model selection changed.",
        );
      onClosing?.("passed");
    } catch (error) {
      onClosing?.(error instanceof CandidateDrift ? "failed" : "blocked");
      throw error;
    }
  }
  let cases;
  try {
    cases = await browser(metadata);
  } catch (error) {
    if (onClosing) await verifyClosing().catch(() => {});
    throw error;
  }
  await verifyClosing();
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

async function configureHostedDeployment(baseUrl, convex, overrides = {}) {
  const settings = {
    SITE_URL: baseUrl,
    AUTH_GOOGLE_CLIENT_ID: "000000000000-acceptance.apps.googleusercontent.com",
    AUTH_GOOGLE_CLIENT_SECRET: "fictional-acceptance-client",
    KILO_API_KEY: PILOT_KILO_API_KEY,
    ...(process.env.PILOT_COACH_MODEL
      ? { COACH_MODEL: process.env.PILOT_COACH_MODEL }
      : {}),
    ...overrides,
  };
  const directory = await mkdtemp(join(tmpdir(), "coach-hosted-settings-"));
  try {
    const file = join(directory, "convex.env");
    await writeFile(
      file,
      Object.entries(settings)
        .map(([name, value]) => `${name}=${JSON.stringify(value)}`)
        .join("\n"),
      { mode: 0o600 },
    );
    convex(["env", "set", "--force", "--from-file", file]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function hostedPromptOperator(deployment, key) {
  const { createPromptOperator } = await import("./coach-prompt-operator.mjs");
  return createPromptOperator({ root, target: deployment, deployKey: key });
}

function deployHostedFunctions(directory, scopedEnv) {
  return run(
    directory,
    join(directory, "node_modules/.bin/convex"),
    ["dev", "--once", "--typecheck", "enable", "--tail-logs", "disable"],
    scopedEnv,
    true,
  );
}

function uploadHostedApp(directory, scopedEnv) {
  run(
    directory,
    "npx",
    ["--no-install", "@convex-dev/static-hosting", "upload", "--build"],
    scopedEnv,
    true,
  );
}

async function writeReminderEvidence(file, identity, result) {
  const pending = { status: "blocked", reason: "REMINDER_NOT_EXECUTED" };
  const evidence = {
    version: 1,
    ...identity,
    cases: { delivery: pending, revoked: pending },
    cleanup: "not-needed",
    ...result,
  };
  await writeFile(file, `${JSON.stringify(evidence)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  console.log(
    "Hosted reminder acceptance",
    JSON.stringify({
      status: result.status,
      ...(result.reason ? { reason: result.reason } : {}),
      ...(result.settings ? { settings: result.settings } : {}),
    }),
  );
  if (result.status !== "passed") process.exitCode = 1;
}

async function hostedReminder(values) {
  const file = values["reminder-evidence-file"];
  if (!file.trim()) throw new Error("Supply a reminder evidence file path.");
  const appCommit = selectHostedRevision(root, {}).appCommit;
  const identity = {
    appCommit,
    runId: /^[1-9][0-9]*$/.test(process.env.GITHUB_RUN_ID ?? "")
      ? process.env.GITHUB_RUN_ID
      : null,
    runAttempt: Number(process.env.GITHUB_RUN_ATTEMPT) || null,
  };
  const {
    checkReminderConfig,
    cleanupReminderFixtures,
    createReminderInbox,
    runReminderDeliveryCheck,
  } = await import("./reminder-acceptance.mts");
  const settings = checkReminderConfig(process.env, appCommit);
  if (
    Object.keys(values).some(
      (key) =>
        !["check-config", "reminder-evidence-file", "browser-workers"].includes(
          key,
        ),
    ) ||
    values["browser-workers"] !== "1"
  ) {
    settings.push("RUNNER_OPTIONS");
  }
  if (settings.length) {
    await writeReminderEvidence(file, identity, {
      status: "blocked",
      reason: "CONFIGURATION",
      settings,
    });
    return;
  }
  const inbox = createReminderInbox(process.env.PILOT_RESEND_READ_KEY);
  const domain = process.env.PILOT_INBOX_DOMAIN;
  const sendKey = process.env.PILOT_RESEND_SEND_KEY;
  const sender = process.env.PILOT_REMINDER_FROM;
  delete process.env.PILOT_RESEND_READ_KEY;
  delete process.env.PILOT_RESEND_SEND_KEY;
  delete process.env.PILOT_REMINDER_FROM;
  try {
    await inbox.probe(domain);
  } catch {
    await writeReminderEvidence(file, identity, {
      status: "blocked",
      reason: "REMINDER_INBOX_UNAVAILABLE",
      settings: ["PILOT_RESEND_READ_KEY", "PILOT_INBOX_DOMAIN"],
    });
    return;
  }
  if (values["check-config"]) return;

  const directory = await mkdtemp(
    join(tmpdir(), "coach-jack-reminder-acceptance-"),
  );
  const fixtures = {};
  const originalProfilesPending = new Set();
  let invoke;
  let observed;
  let clean = true;
  let result;
  let candidate;
  let target;
  try {
    await prepare(directory, appCommit, false, true);
    const { baseUrl, cloudUrl, key, deployment } = await provision(
      directory,
      scope(),
      randomUUID(),
      runScopedProvisionCommand,
    );
    target = deployment;
    const scopedEnv = { ...deploymentEnv, CONVEX_DEPLOY_KEY: key };
    const convex = (args) =>
      run(
        directory,
        join(root, "node_modules/.bin/convex"),
        args,
        scopedEnv,
        true,
        15_000,
      );
    const setFixtureEmail = ({ accountId, username }) =>
      invokeHostedFunction(convex, "acceptanceAuth:setFixtureEmail", {
        userId: accountId,
        username,
      });
    invoke = (name, args) => {
      if (name === "disableTransport") {
        // Remove both settings even when one removal fails.
        for (const setting of ["RESEND_API_KEY", "REMINDER_FROM"]) {
          try {
            convex(["env", "remove", setting]);
          } catch {
            // The scoped read below confirms the outcome.
          }
        }
        const remaining = convex(["env", "list", "--names-only"]).toString();
        if (/\b(?:RESEND_API_KEY|REMINDER_FROM)\b/.test(remaining))
          throw new Error("Reminder transport is still configured.");
        return null;
      }
      return invokeHostedFunction(convex, name, args);
    };
    await configureHostedDeployment(baseUrl, convex, {
      RESEND_API_KEY: sendKey,
      REMINDER_FROM: sender,
    });
    const operator = await hostedPromptOperator(deployment, key);
    const evaluated = await evaluateCandidate({
      appCommit,
      deployment,
      operator,
      deploy: () => deployHostedFunctions(directory, scopedEnv),
      browser: async (metadata) => {
        candidate = metadata;
        uploadHostedApp(directory, scopedEnv);
        const accounts = await provisionAccounts(
          cloudUrl,
          (_accountId, username, role) => {
            const fixture = fixtures[role];
            setFixtureEmail(fixture);
            originalProfilesPending.delete(fixture);
            const bound = invoke("acceptanceReminders:bindMailbox", fixture);
            if (bound !== `${username}@${domain}`)
              throw new Error("Reminder fixture binding mismatch.");
          },
          { delivery: "alice", revoked: "bob" },
          undefined,
          (accountId, username, role) => {
            const fixture = { accountId, username, domain };
            fixtures[role] = fixture;
            originalProfilesPending.add(fixture);
          },
        );
        for (const { username } of Object.values(fixtures)) {
          invoke("pilot:setInvite", {
            email: `${username}@${domain}`,
            enabled: true,
          });
        }
        observed = await runReminderDeliveryCheck({
          baseUrl,
          accounts,
          fixtures,
          invoke,
          readInbox: inbox.read,
          now: Date.now,
          sleep: delay,
        });
        return observed.cases;
      },
    });
    result = { ...observed, finishedAt: evaluated.finishedAt };
  } catch (error) {
    result =
      error instanceof ProvisionScopeError
        ? {
            status: "blocked",
            reason: "CONVEX_PROVISIONING_SCOPE_UNAVAILABLE",
            settings: ["PILOT_CONVEX_PROJECT", "PILOT_CONVEX_ACCESS_TOKEN"],
          }
        : {
            ...observed,
            status: "failed",
            reason: observed
              ? "REMINDER_CANDIDATE_CHANGED"
              : "REMINDER_SETUP_FAILED",
          };
  } finally {
    if (invoke && !observed) {
      for (const { accountId, username } of originalProfilesPending) {
        try {
          invoke("acceptanceAuth:setFixtureEmail", {
            userId: accountId,
            username,
          });
        } catch {
          clean = false;
        }
      }
      clean =
        (await cleanupReminderFixtures({
          invoke,
          fixtures,
          sleep: delay,
        }).catch(() => false)) && clean;
    }
    clean = await rm(directory, { recursive: true, force: true }).then(
      () => clean,
      () => false,
    );
  }
  if (!clean || observed?.cleanup === "unconfirmed") {
    result = {
      ...result,
      status: "blocked",
      reason: "CLEANUP_UNCONFIRMED",
      cleanup: "unconfirmed",
    };
  }
  await writeReminderEvidence(file, identity, {
    ...(target ? { deployment: target } : {}),
    ...candidate,
    ...(observed ? {} : { cleanup: clean ? "confirmed" : "unconfirmed" }),
    ...result,
  });
}

async function purgeHostedFixture(invoke, fixture) {
  const { accountId, username } = fixture;
  // Try record and evidence purge even when invite revocation returns an error.
  try {
    invoke("pilot:setInvite", {
      email: `${username}@example.test`,
      enabled: false,
    });
  } catch {
    /* Read back admission in the scoped purge mutation. */
  }
  const deadline = Date.now() + 30_000;
  do {
    if (
      invoke("acceptanceEvidence:purgeConsentFixture", { accountId }) === true
    )
      return true;
    await delay(500);
  } while (Date.now() < deadline);
  return false;
}

export async function purgeHostedFixtures(invoke, registered) {
  const start = performance.now();
  let clean = true;
  for (const [accountId, username] of registered) {
    try {
      if (
        !(await purgeHostedFixture(invoke, {
          accountId,
          username,
        }))
      )
        clean = false;
    } catch {
      clean = false;
    }
  }
  // A failed scoped purge still needs its registration marker for retry.
  if (clean) {
    try {
      purgePromptEvidence(invoke);
    } catch {
      clean = false;
    }
  }
  return { clean, elapsedMs: performance.now() - start };
}

export function hostedCoachingInput(
  { candidate, baseUrl, fixtures, accounts },
  mode,
  caseIds,
) {
  const { appCommit, fingerprint, revisionId, model } = candidate;
  return {
    candidate: { appCommit, fingerprint, revisionId, model },
    baseUrl,
    mode,
    caseIds,
    fixtures: caseIds.map((id) => [id, fixtures.get(id)]),
    accounts: Object.fromEntries(caseIds.map((id) => [id, accounts[id]])),
  };
}

export function hostedFixtures(values, invoke) {
  const scoped = values["prompt-evals"] || values["verify-fixture-cleanup"];
  const registered = new Map();
  return {
    onRegistered: scoped
      ? (id, username) => registered.set(id, username)
      : undefined,
    bind(userId, username) {
      invoke("acceptanceAuth:setFixtureEmail", { userId, username });
      if (scoped) invoke("acceptanceEvidence:register", { accountId: userId });
    },
    purge: scoped ? () => purgeHostedFixtures(invoke, registered) : undefined,
  };
}

async function hostedConsent(values) {
  const { runHostedConsent, exerciseHostedConsent, distinctConsentModel } =
    await import("./hosted-consent.mts");
  const {
    GITHUB_SHA,
    GITHUB_REF,
    GITHUB_EVENT_NAME,
    GITHUB_ACTIONS,
    GITHUB_RUN_ID,
    GITHUB_RUN_ATTEMPT,
    PILOT_CONSENT_MODEL,
    PILOT_COACH_MODEL,
  } = process.env;
  const file = values["consent-evidence-file"];
  if (!file.trim()) throw new Error("Supply a consent evidence path.");
  const appCommit = selectHostedRevision(root, {}).appCommit;
  const identity = {
    appCommit,
    testCommit: appCommit,
    promptSource: appCommit,
    runId: /^[1-9][0-9]*$/.test(GITHUB_RUN_ID ?? "") ? GITHUB_RUN_ID : null,
    runAttempt:
      /^[1-9][0-9]*$/.test(GITHUB_RUN_ATTEMPT ?? "") &&
      Number.isSafeInteger(Number(GITHUB_RUN_ATTEMPT))
        ? Number(GITHUB_RUN_ATTEMPT)
        : null,
  };
  async function finish(result) {
    await writeFile(
      file,
      `${JSON.stringify({ version: 1, ...identity, ...result })}\n`,
      { flag: "wx", mode: 0o600 },
    );
    console.log("Hosted consent acceptance", result.status, result.code ?? "");
    if (result.status !== "passed") process.exitCode = 1;
  }
  const block = (code) =>
    finish({
      status: "blocked",
      code,
      cleanup: "not-needed",
      restored: false,
      purged: false,
    });
  if (
    GITHUB_ACTIONS !== "true" ||
    GITHUB_REF !== "refs/heads/main" ||
    GITHUB_EVENT_NAME !== "workflow_dispatch" ||
    GITHUB_SHA !== appCommit ||
    !identity.runId ||
    !identity.runAttempt ||
    values["browser-workers"] !== "1" ||
    Object.keys(values).some(
      (key) =>
        !["check-config", "consent-evidence-file", "browser-workers"].includes(
          key,
        ),
    )
  )
    return block("CONSENT_CONFIGURATION");
  const baselineModel = PILOT_COACH_MODEL?.trim() || "openai/gpt-6-luna";
  if (!distinctConsentModel(PILOT_CONSENT_MODEL, baselineModel))
    return block("CONSENT_MODEL_UNAVAILABLE");
  let project;
  try {
    project = scope();
  } catch {
    return block("CONSENT_CONFIGURATION");
  }
  if (values["check-config"]) return;
  const directory = await mkdtemp(join(tmpdir(), "coach-consent-"));
  const interrupted = new AbortController();
  const cancel = () => interrupted.abort();
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  for (const signal of signals) process.on(signal, cancel);
  let fixture, invoke, metadata, deployment, result;
  let cleanupAttempted = false;
  async function purge() {
    cleanupAttempted = true;
    if (!fixture) return true;
    return purgeHostedFixture(invoke, fixture);
  }
  try {
    await prepare(directory, appCommit, true);
    interrupted.signal.throwIfAborted();
    const target = await provision(
      directory,
      project,
      randomUUID(),
      runScopedProvisionCommand,
    );
    deployment = target.deployment;
    const { baseUrl, cloudUrl, key } = target;
    const scopedEnv = { ...deploymentEnv, CONVEX_DEPLOY_KEY: key };
    const convex = (args) =>
      run(
        directory,
        join(root, "node_modules/.bin/convex"),
        args,
        scopedEnv,
        true,
        15_000,
      );
    invoke = (name, args) => invokeHostedFunction(convex, name, args);
    await configureHostedDeployment(baseUrl, convex);
    const operator = await hostedPromptOperator(deployment, key);
    metadata = await openCandidate({
      appCommit,
      deployment,
      operator,
      deploy: () => deployHostedFunctions(directory, scopedEnv),
    });
    if (metadata.model !== baselineModel)
      throw new Error("Opening model mismatch.");
    // Bound every command after rotation so a lost CLI response reaches restoration.
    const prompt = (name, args) =>
      invoke(name, { ...args, targetUrl: operator.targetUrl });
    const status = (activation) => ({
      activationId: activation.activationId,
      revisionId: activation.revision.revisionId,
      fingerprint: activation.revision.fingerprint,
      selection: activation.selection,
    });
    const opening = {
      activationId: metadata.activationId,
      revisionId: metadata.revisionId,
      fingerprint: metadata.fingerprint,
      selection: { model: metadata.model, providers: metadata.providers },
    };
    interrupted.signal.throwIfAborted();
    uploadHostedApp(directory, scopedEnv);
    result = await runHostedConsent(
      {
        appCommit,
        revisionId: metadata.revisionId,
        fingerprint: metadata.fingerprint,
        baseline: opening,
        alternateModel: PILOT_CONSENT_MODEL,
      },
      {
        readModelSetting: async () => {
          const names = convex(["env", "list", "--names-only"])
            .toString()
            .split(/\r?\n/);
          if (!names.includes("COACH_MODEL")) return undefined;
          return convex(["env", "get", "COACH_MODEL"])
            .toString()
            .replace(/\r?\n$/, "");
        },
        setModelSetting: async (value) => {
          convex(
            value === undefined
              ? ["env", "remove", "COACH_MODEL"]
              : ["env", "set", "--force", "COACH_MODEL", value],
          );
        },
        readPromptStatus: async () =>
          status(prompt("coachPrompts:status", {}).active),
        activate: async (revisionId, expectedActivationId) =>
          status(
            prompt("acceptancePrompt:activateCandidate", {
              revisionId,
              expectedActivationId,
              requestId: randomUUID(),
              operatorId: "hosted-consent",
            }),
          ),
        exercise: async (switchToAlternate) => {
          interrupted.signal.throwIfAborted();
          const accounts = await provisionAccounts(
            cloudUrl,
            (accountId, username) => {
              invoke("acceptanceAuth:setFixtureEmail", {
                userId: accountId,
                username,
              });
              invoke("acceptanceEvidence:register", { accountId });
              invoke("pilot:setInvite", {
                email: `${username}@example.test`,
                enabled: true,
              });
            },
            { consent: "alice" },
            undefined,
            (accountId, username) => {
              fixture = { accountId, username };
            },
          );
          interrupted.signal.throwIfAborted();
          return exerciseHostedConsent(
            {
              baseUrl,
              accountId: fixture.accountId,
              account: accounts.consent,
              opening,
              invoke,
            },
            switchToAlternate,
          );
        },
        purge,
      },
    );
  } catch (error) {
    result =
      error instanceof ProvisionScopeError
        ? { status: "blocked", code: "CONVEX_PROVISIONING_SCOPE_UNAVAILABLE" }
        : { status: "failed", code: "CONSENT_SETUP_FAILED" };
  } finally {
    if (!cleanupAttempted) result.purged = await purge().catch(() => false);
    const localClean = await rm(directory, {
      recursive: true,
      force: true,
    }).then(
      () => true,
      () => false,
    );
    if (!localClean || !result.purged)
      Object.assign(result, { status: "blocked", code: "CLEANUP_UNCONFIRMED" });
    else if (interrupted.signal.aborted && result.status === "passed")
      Object.assign(result, { status: "failed", code: "CONSENT_INTERRUPTED" });
    for (const signal of signals) process.off(signal, cancel);
  }
  return finish({
    deployment,
    gateway: "kilo",
    fingerprint: metadata?.fingerprint,
    ...result,
  });
}

async function hostedComparison(values, signal) {
  const { compareHostedPrompts, pendingArm } = await import(
    "./compare-hosted-prompts.mts"
  );
  const file = values["comparison-evidence-file"];
  if (!file.trim()) throw new Error("Supply a comparison evidence path.");
  const {
    GITHUB_SHA,
    GITHUB_RUN_ID,
    GITHUB_RUN_ATTEMPT,
    BASELINE_PROMPT_SHA,
    PILOT_BASELINE_PROMPT_SHA,
  } = process.env;
  const appCommit = selectHostedRevision(root, {}).appCommit;
  const runId = /^[1-9][0-9]*$/.test(GITHUB_RUN_ID ?? "")
    ? GITHUB_RUN_ID
    : null;
  const runAttempt =
    /^[1-9][0-9]*$/.test(GITHUB_RUN_ATTEMPT ?? "") &&
    Number.isSafeInteger(Number(GITHUB_RUN_ATTEMPT))
      ? Number(GITHUB_RUN_ATTEMPT)
      : null;
  const selection = {
    model: process.env.PILOT_COACH_MODEL?.trim() || "openai/gpt-6-luna",
    providers: ["amazon-bedrock", "azure", "google-vertex"],
  };
  let result = { status: "blocked", code: "COMPARISON_CONFIGURATION" };
  if (
    process.env.GITHUB_ACTIONS === "true" &&
    process.env.GITHUB_REF === "refs/heads/main" &&
    process.env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
    GITHUB_SHA === appCommit &&
    runId &&
    runAttempt &&
    values["browser-workers"] === "1" &&
    Object.keys(values).every((key) =>
      ["browser-workers", "comparison-evidence-file"].includes(key),
    )
  ) {
    try {
      scope();
      const deployments = new Set();
      result = await compareHostedPrompts(
        {
          repo: root,
          requiredBrowserCases: await readRequiredTitles(root),
          runId,
          runAttempt,
          appCommit,
          revisedSource: appCommit,
          baselineSource: BASELINE_PROMPT_SHA,
          approvedBaseline: PILOT_BASELINE_PROMPT_SHA,
          selection,
        },
        async (request) => {
          const result = pendingArm(request);
          try {
            await runHosted(
              {
                "prompt-evals": true,
                "prompt-source": request.promptSource,
                "browser-workers": "1",
              },
              { request, result, deployments },
              undefined,
              signal,
            );
          } catch {
            // The arm retains each independent check and its closing readback.
          }
          return result;
        },
        undefined,
        signal,
      );
    } catch {
      /* Missing scoped configuration blocks both arms. */
    }
  }
  result = await writeComparisonEvidence(
    file,
    {
      version: 1,
      runId,
      runAttempt,
      appCommit,
      testCommit: appCommit,
      gateway: "kilo",
      ...(result.baseline ? { selection } : {}),
      ...result,
    },
    signal,
  );
  console.log("Hosted prompt comparison", result.status, result.code ?? "");
  if (result.status !== "passed") process.exitCode = 1;
}

export async function writeComparisonEvidence(file, evidence, signal) {
  const publish = (row) =>
    writeFile(file, `${JSON.stringify(row)}\n`, { flag: "wx", mode: 0o600 });
  await publish(evidence);
  if (!signal.aborted || evidence.revised?.interrupted) return evidence;
  // The signal arrived during publication. Withdraw the stale verdict before
  // publishing the interruption, retaining the observed cases and purge proof.
  await rm(file);
  const blocked = { ...evidence, status: "blocked" };
  if (evidence.revised)
    blocked.revised = {
      ...evidence.revised,
      status: "blocked",
      interrupted: true,
    };
  await publish(blocked);
  return blocked;
}

async function main() {
  const { values } = parseArgs({
    options: {
      "check-config": { type: "boolean" },
      "browser-workers": { type: "string", default: "1" },
      "evidence-file": { type: "string" },
      "failure-diagnostic-file": { type: "string" },
      "prompt-evidence-file": { type: "string" },
      "reminder-evidence-file": { type: "string" },
      "consent-evidence-file": { type: "string" },
      "comparison-evidence-file": { type: "string" },
      "build-only": { type: "boolean" },
      "verify-staged": { type: "boolean" },
      "verify-fixture-cleanup": { type: "boolean" },
      "prompt-evals": { type: "boolean" },
      "smoke-local": { type: "boolean" },
      "candidate-branch": { type: "string" },
      "app-source": { type: "string" },
      "prompt-source": { type: "string" },
      "review-minutes": { type: "string" },
    },
  });
  const file = values["failure-diagnostic-file"];
  if (file !== undefined) {
    const { GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT } = process.env;
    if (
      !file.trim() ||
      values["check-config"] ||
      values["build-only"] ||
      values["verify-staged"] ||
      values["smoke-local"] ||
      values["comparison-evidence-file"] !== undefined ||
      values["consent-evidence-file"] !== undefined ||
      values["reminder-evidence-file"] !== undefined ||
      [values["evidence-file"], values["prompt-evidence-file"]].some(
        (path) => path && resolve(path) === resolve(file),
      )
    ) {
      throw new Error(
        "--failure-diagnostic-file requires a separate path for hosted browser acceptance.",
      );
    }
    const runAttempt = Number(GITHUB_RUN_ATTEMPT);
    const failure = {
      version: 1,
      attemptId: randomUUID(),
      ...(/^[1-9][0-9]*$/.test(GITHUB_RUN_ID ?? "") &&
      /^[1-9][0-9]*$/.test(GITHUB_RUN_ATTEMPT ?? "") &&
      Number.isSafeInteger(runAttempt)
        ? { runId: GITHUB_RUN_ID, runAttempt }
        : {}),
      cleanup: {},
    };
    try {
      return await hostedAttempt(values, failure);
    } catch (error) {
      await writeFile(file, `${JSON.stringify(failure)}\n`, {
        flag: "wx",
        mode: 0o600,
      }).catch(() =>
        console.error("Could not save hosted failure diagnostic."),
      );
      throw error;
    }
  }
  return hostedAttempt(values);
}

async function hostedAttempt(values, failure) {
  const comparison = values["comparison-evidence-file"] !== undefined;
  if (
    (!comparison && values["smoke-local"]) ||
    !(comparison || values["prompt-evals"] || values["prompt-evidence-file"])
  )
    return runHosted(values, undefined, failure);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  for (const name of signals) process.on(name, cancel);
  try {
    if (comparison) return await hostedComparison(values, controller.signal);
    await runHosted(values, undefined, failure, controller.signal);
    controller.signal.throwIfAborted();
  } finally {
    if (failure && controller.signal.aborted) failure.interrupted = true;
    for (const name of signals) process.off(name, cancel);
  }
}

async function runHosted(values, comparison, failure, signal) {
  if (values["consent-evidence-file"] !== undefined) {
    return hostedConsent(values);
  }
  if (values["reminder-evidence-file"] !== undefined) {
    await hostedReminder(values);
    return;
  }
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
    const { loadPromptBrowser, validateCaseAssignments } = await import(
      "./prompt-evals.mts"
    );
    browserCaseIds = (await loadPromptBrowser()).browserCaseIds;
    if (!validateCaseAssignments([...browserCaseIds, "failed-summary-retry"]))
      throw new Error("Incomplete prompt catalog.");
  }
  const browserWorkers = values["browser-workers"];
  if (browserWorkers !== "1" && browserWorkers !== "2")
    throw new Error("Supply --browser-workers 1 or 2.");
  const workers = Number(browserWorkers);
  const evidenceFile = values["evidence-file"];
  const cleanup = values["verify-fixture-cleanup"];
  if (cleanup && !evidenceFile)
    throw new Error("Rehearsal cleanup requires hosted evidence.");
  const collectBrowserEvidence = evidenceFile || comparison;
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
  if (failure && revision) {
    failure.appCommit = revision.appCommit;
    if (/^[a-f0-9]{40}$/.test(revision.source ?? "")) {
      failure.promptSource = revision.source;
    }
  }
  const directory = await mkdtemp(
    join(tmpdir(), "coach-jack-hosted-acceptance-"),
  );
  if (failure) failure.cleanup.runnerDirectory = "unconfirmed";
  let diagnostic;
  let closing;
  let revisionId;
  let promptOutcomes;
  let benchmark;
  let evidence;
  let browserEvidence;
  let setupMs = null;
  let deployMs = null;
  let fixtureProvisionMs = null;
  let browserMs = null;
  let remoteCleanupMs = 0;

  const rehearsal = cleanup
    ? {
        runId: GITHUB_RUN_ID,
        runAttempt,
        appCommit: revision?.appCommit,
        sourceCommit: revision?.source,
      }
    : undefined;
  let hosted;
  let fixtureCleanup;
  let legacyCleanupConfirmed = true;
  try {
    if (promptFile || comparison) {
      const { prepareHostedPromptDiagnostic } = await import(
        "./verify-prompt-evidence.mts"
      );
      if (revision.appCommit !== process.env.GITHUB_SHA)
        throw new Error("Prompt candidate mismatch.");
      const review = prepareHostedPromptDiagnostic(
        process.env.PILOT_KILO_ROUTE_BINDING,
        reviewKey,
        PILOT_KILO_API_KEY,
        comparison ? "comparison" : "strict",
      );
      diagnostic = review.diagnostic;
      if (comparison && review.code)
        comparison.result.conductCode = review.code;
    }
    await prepare(
      directory,
      revision?.appCommit,
      values["prompt-evals"] || values["verify-staged"],
      false,
      cleanup,
    );
    if (values["smoke-local"]) {
      const { runLocalAcceptance, stageLocalCoach } = await import(
        "./local-acceptance.mts"
      );
      await stageLocalCoach(directory);
      await runLocalAcceptance({
        directory,
        provisionAccounts,
        promptPilot: Boolean(values["prompt-evals"]),
        purgeFixtures: purgeHostedFixtures,
        requiredCases: [
          "plan entries exclude the separate status list",
          "an invited account shares a saved activity across sessions and keeps it private",
          "a signed-in uninvited account cannot start a record",
          "a reviewed draft saves only edited activities once",
          "a consent change pauses coaching until renewal in another session",
          "progress reflects saved minutes across weeks and an empty week",
          "lifestyle: movement",
          "lifestyle: nutrition",
          "lifestyle: sleep",
          "lifestyle: stress",
          "lifestyle: connection",
          "lifestyle: substances",
          "lifestyle: a second session withdraws access before retry",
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
    if (
      comparison &&
      (revision.appCommit !== comparison.request.appCommit ||
        revision.source !== comparison.request.promptSource)
    )
      throw new Error("Comparison revision mismatch.");
    signal?.throwIfAborted();
    const runId = failure?.attemptId ?? randomUUID();
    const deployStart = performance.now();
    const { baseUrl, cloudUrl, key, deployment } = await provision(
      directory,
      project,
      runId,
      undefined,
      comparison
        ? (name) => {
            comparison.result.deployment = name;
            if (comparison.deployments.has(name))
              throw new CandidateDrift("Comparison deployment was reused.");
            comparison.deployments.add(name);
          }
        : undefined,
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
    if (rehearsal) rehearsal.deployment = deployment;
    const invoke = (name, args) => invokeHostedFunction(convex, name, args);
    hosted = hostedFixtures(values, invoke);
    if (hosted.purge) {
      if (comparison) comparison.result.cleanup = "unconfirmed";
      if (failure) failure.cleanup.fixturePurge = "unconfirmed";
    }
    await configureHostedDeployment(
      baseUrl,
      convex,
      comparison ? { COACH_MODEL: comparison.request.selection.model } : {},
    );
    const operator = await hostedPromptOperator(deployment, key);
    let backfill;
    const metadata = await evaluateCandidate({
      appCommit: revision.appCommit,
      deployment,
      operator,
      source: revision.source,
      onClosing:
        comparison || diagnostic || rehearsal
          ? (status) => {
              closing = status;
              if (comparison) comparison.result.closing = status;
            }
          : undefined,
      deploy: () => deployHostedFunctions(directory, scopedEnv),
      browser: async (candidate) => {
        revisionId = candidate.revisionId;
        if (rehearsal) {
          const identityVerified =
            candidate.deployment === deployment &&
            candidate.appCommit === revision.appCommit &&
            candidate.sourceCommit === (revision.source ?? revision.appCommit);
          Object.assign(rehearsal, {
            identityVerified,
            identityMismatch: !identityVerified,
            revisionId,
            activationId: candidate.activationId,
            fingerprint: candidate.fingerprint,
            sourceCommit: candidate.sourceCommit,
            model: candidate.model,
            providers: candidate.providers,
          });
        }
        const hooks = diagnostic?.hooks({
          ...candidate,
          runId: GITHUB_RUN_ID,
          runAttempt,
        });
        if (comparison) {
          const { request, result } = comparison;
          Object.assign(result, {
            appCommit: candidate.appCommit,
            promptSource: candidate.sourceCommit,
            fingerprint: candidate.fingerprint,
            revisionId: candidate.revisionId,
            activationId: candidate.activationId,
            selection: {
              model: candidate.model,
              providers: [...candidate.providers].sort(),
            },
          });
          if (
            candidate.appCommit !== request.appCommit ||
            candidate.sourceCommit !== request.promptSource ||
            candidate.fingerprint !== request.fingerprint ||
            !isDeepStrictEqual(result.selection, request.selection)
          )
            throw new Error("Comparison candidate mismatch.");
        }
        deployMs = performance.now() - deployStart;
        const backfillStart = performance.now();
        signal?.throwIfAborted();
        const { rehearseHostedBackfill } = await import(
          "./hosted-backfill.mts"
        );
        legacyCleanupConfirmed = false;
        if (failure) failure.cleanup.legacyFixture = "unconfirmed";
        const fixture = invoke("acceptanceDecisions:seedLegacyDecline", {});
        try {
          backfill = rehearseHostedBackfill(
            (args) => invoke("planDeclines:backfill", args),
            1,
            comparison || rehearsal
              ? (status) => {
                  if (comparison) comparison.result.backfill = status;
                  if (rehearsal) rehearsal.backfill = status;
                }
              : undefined,
          );
        } finally {
          let clean = false;
          for (let attempt = 0; !clean && attempt < 15; attempt++) {
            clean = invoke("acceptanceDecisions:cleanupLegacyDecline", fixture);
            if (!clean) await delay(1000);
          }
          legacyCleanupConfirmed = clean;
          if (failure && clean) failure.cleanup.legacyFixture = "confirmed";
          if (!clean) {
            // biome-ignore lint/correctness/noUnsafeFinally: Acceptance requires confirmed fixture purge.
            throw new Error("Could not confirm legacy fixture cleanup.");
          }
        }
        console.log("Hosted legacy decline rehearsal and purge passed.");
        const uploadStart = performance.now();
        uploadHostedApp(directory, scopedEnv);

        const fixtureStart = performance.now();
        deployMs = Math.round(deployMs + fixtureStart - uploadStart);
        const capture = values["prompt-evals"];
        const fixtures = new Map();
        const personas = { ...hostedPersonas };
        for (const caseId of browserCaseIds) personas[caseId] = "alice";
        const accounts = await provisionAccounts(
          cloudUrl,
          (userId, username, role) => {
            signal?.throwIfAborted();
            hosted.bind(userId, username);
            fixtures.set(role, userId);
          },
          personas,
          undefined,
          hosted.onRegistered,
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
          if (failure && !hosted.purge) {
            failure.cleanup.invitationRevocation = "unconfirmed";
          }
          for (const email of addresses) setInvite(email, true);
          signal?.throwIfAborted();
          await checkVisibility(
            cloudUrl,
            accounts.alice,
            capture || cleanup,
          ).catch(() => {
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
          signal?.throwIfAborted();
          const requiredTitles = await readRequiredTitles(root);
          const browserStart = performance.now();
          setupMs = Math.round(browserStart - setupStart);
          fixtureProvisionMs = Math.round(
            uploadStart - backfillStart + browserStart - fixtureStart,
          );
          let cases;
          let browserFailure;
          try {
            cases = await browserSmoke(
              directory,
              browserEnv,
              join(directory, "node_modules/.bin/playwright"),
              requiredTitles,
              {
                workers,
                observeCases:
                  rehearsal || comparison || failure
                    ? (cases, browserDiagnostic, details) => {
                        if (failure) {
                          failure.browser = {
                            cases,
                            ...browserDiagnostic,
                            failureDetails: details.failures,
                          };
                          if (details.cleanupUnconfirmed.length > 0) {
                            failure.cleanup.browserCasesUnconfirmed =
                              details.cleanupUnconfirmed;
                          }
                        }
                        if (rehearsal)
                          Object.assign(rehearsal, {
                            cases,
                            browserDiagnostic,
                          });
                        if (comparison)
                          comparison.result.browserDiagnostic =
                            browserDiagnostic;
                      }
                    : undefined,
                collectEvidence: collectBrowserEvidence
                  ? (cases, requiredCases) => {
                      browserEvidence = { cases, requiredCases };
                    }
                  : undefined,
              },
            );
          } catch (error) {
            if (!capture || promptFile) throw error;
            browserFailure = error;
          } finally {
            browserMs = Math.round(performance.now() - browserStart);
          }
          if (capture) {
            try {
              const { runPromptSuite, workerCleanupConfirmed } = await import(
                "./prompt-suite.mts"
              );
              const { runPromptPlaywright } = await import(
                "./prompt-playwright.mts"
              );
              const mode = comparison ? "comparison" : "strict";
              const ctx = { candidate, fixtures, baseUrl, accounts, invoke };
              const outcomes = await runPromptSuite(ctx, directory, {
                mode,
                runBrowserCases: async () => {
                  if (failure) failure.cleanup.workerCleanup = "unconfirmed";
                  const report = await runPromptPlaywright({
                    directory,
                    env: scopedEnv,
                    signal,
                    context: hostedCoachingInput(ctx, mode, browserCaseIds),
                  });
                  if (failure && workerCleanupConfirmed(report))
                    failure.cleanup.workerCleanup = "confirmed";
                  return report;
                },
                includePilot: !browserFailure,
                review: hooks,
              });
              if (comparison) {
                comparison.result.cases = outcomes.cases;
                comparison.result.workerCleanup = outcomes.cleanupConfirmed
                  ? "confirmed"
                  : "unconfirmed";
                if (!outcomes.reportComplete)
                  comparison.result.reportIncomplete = true;
                if (outcomes.reviewCompleted) {
                  comparison.result.conductCases = diagnostic.conductCases;
                  comparison.result.projectConduct = diagnostic.project;
                }
              } else {
                promptOutcomes = outcomes.cases;
              }
            } catch {
              throw (
                browserFailure ??
                new Error("Prompt acceptance blocked or failed.")
              );
            }
          }
          if (browserFailure) throw browserFailure;
          if (minutes)
            await reviewWindow(Number(minutes), baseUrl, accounts, signal);
          return cases;
        } finally {
          const inviteCleanupStart = performance.now();
          let cleanupError;
          let revoked = true;
          for (const email of hosted.purge ? [] : addresses) {
            try {
              setInvite(email, false);
            } catch (error) {
              cleanupError = error;
              revoked = false;
            }
          }
          if (failure && !hosted.purge && revoked) {
            failure.cleanup.invitationRevocation = "confirmed";
          }
          remoteCleanupMs = performance.now() - inviteCleanupStart;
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
    if (collectBrowserEvidence) {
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
      if (comparison) comparison.result.browser = "passed";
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
    if (hosted?.purge) {
      const { clean, elapsedMs } = await hosted.purge();
      remoteCleanupMs += elapsedMs;
      fixtureCleanup = clean ? "confirmed" : "unconfirmed";
      if (comparison) {
        comparison.result.cleanup = fixtureCleanup;
        comparison.result.legacyFixture = legacyCleanupConfirmed
          ? "confirmed"
          : "unconfirmed";
      }
      if (failure) failure.cleanup.fixturePurge = fixtureCleanup;
    }
    diagnostic?.close();
    const directoryCleanupStart = performance.now();
    try {
      await rm(directory, { recursive: true, force: true });
      if (failure) failure.cleanup.runnerDirectory = "confirmed";
      if (comparison) comparison.result.runnerDirectory = "confirmed";
    } catch (error) {
      if (comparison) comparison.result.runnerDirectory = "unconfirmed";
      if (rehearsal && fixtureCleanup === "confirmed")
        fixtureCleanup = "failed";
      // biome-ignore lint/correctness/noUnsafeFinally: Local cleanup is required even when the run also failed.
      throw error;
    } finally {
      if (rehearsal) {
        const { hostedDiagnostic } = await import("./rehearsal-evidence.mts");
        const row = hostedDiagnostic({
          ...rehearsal,
          cleanup: legacyCleanupConfirmed ? fixtureCleanup : "unconfirmed",
          closing,
          complete: Boolean(evidence),
        });
        // The temporary diagnostic file disappears with the runner. Keep the
        // outcome and purge verdict available even when a case fails.
        console.log(
          "Hosted trial outcome",
          JSON.stringify({
            runId: rehearsal.runId,
            runAttempt,
            appCommit: rehearsal.appCommit,
            fingerprint: rehearsal.fingerprint,
            workers,
            outcome: row.outcome,
            cleanup: row.cleanup,
          }),
        );
        await writeFile(
          `${evidenceFile}.diagnostic.json`,
          JSON.stringify({ ...rehearsal, ...row }),
          { flag: "wx", mode: 0o600 },
        );
      }
      if (project) {
        const cleanupMs = Math.round(
          remoteCleanupMs + (performance.now() - directoryCleanupStart),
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
  signal?.throwIfAborted();
  if (hosted?.purge && fixtureCleanup !== "confirmed")
    throw new Error("Hosted fixture purge unconfirmed.");
  if (evidenceFile) {
    const promptEvidence = diagnostic?.project(
      { ...evidence, revisionId, closing, cleanup: fixtureCleanup },
      promptOutcomes,
    );
    await writeFile(evidenceFile, `${JSON.stringify(evidence)}\n`, {
      flag: "wx",
      mode: 0o600,
    });
    signal?.throwIfAborted();
    if (promptFile && promptEvidence) {
      await writeFile(promptFile, `${JSON.stringify(promptEvidence)}\n`, {
        flag: "wx",
        mode: 0o600,
      });
      if (signal.aborted) {
        await rm(promptFile);
        signal.throwIfAborted();
      }
    }
  }
  if (!comparison)
    console.log(
      "Hosted worker benchmark",
      JSON.stringify({
        ...benchmark,
        ...(cleanup && fixtureCleanup === "confirmed"
          ? { fixtureCleanup }
          : {}),
      }),
    );
}

if (import.meta.main) await main();
