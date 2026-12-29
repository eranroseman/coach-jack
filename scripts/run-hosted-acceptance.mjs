import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import {
  cp,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const root = fileURLToPath(new URL("../", import.meta.url));
const buildOnly = process.argv[2] === "--build-only";
const { PILOT_CONVEX_ACCESS_TOKEN, PILOT_KILO_API_KEY, ...deploymentEnv } =
  process.env;
delete deploymentEnv.CONVEX_DEPLOYMENT;
delete deploymentEnv.CONVEX_DEPLOY_KEY;
delete deploymentEnv.CONVEX_DEPLOYMENT_TOKEN;
delete deploymentEnv.CONVEX_SELF_HOSTED_URL;
delete deploymentEnv.CONVEX_SELF_HOSTED_ADMIN_KEY;
delete deploymentEnv.CONVEX_OVERRIDE_ACCESS_TOKEN;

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
}

async function update(file, before, after) {
  const original = await readFile(file, "utf8");
  if (!original.includes(before)) throw new Error(`Could not prepare ${file}.`);
  await writeFile(file, original.replace(before, after));
}

async function prepare(directory) {
  for (const entry of [
    "convex",
    "web",
    "package.json",
    "index.html",
    "vite.config.ts",
    "tsconfig.json",
  ]) {
    await cp(join(root, entry), join(directory, entry), { recursive: true });
  }
  await symlink(
    join(root, "node_modules"),
    join(directory, "node_modules"),
    "dir",
  );
  await cp(join(root, "scripts/hosted-acceptance"), directory, {
    recursive: true,
  });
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

function printResults(suites) {
  for (const suite of suites) {
    for (const spec of suite.specs) {
      for (const test of spec.tests) {
        const result = test.results.at(-1);
        const location = result?.errors?.[0]?.location;
        const failure = location ? ` (${spec.file}:${location.line})` : "";
        console.log(`${result?.status ?? test.status} ${spec.title}${failure}`);
      }
    }
    printResults(suite.suites ?? []);
  }
}

async function browserSmoke(directory, env) {
  const report = join(directory, "report.json");
  const result = spawnSync(
    join(root, "node_modules/.bin/playwright"),
    ["test", "--reporter=json", `--output=${join(directory, "test-results")}`],
    {
      cwd: root,
      env: { ...env, PLAYWRIGHT_JSON_OUTPUT_FILE: report },
      stdio: "ignore",
    },
  );
  if (result.error) throw result.error;
  const outcomes = await readFile(report, "utf8").catch(() => {
    throw new Error("Playwright did not produce a hosted acceptance report.");
  });
  printResults(JSON.parse(outcomes).suites);
  if (result.status !== 0)
    throw new Error("Hosted browser acceptance did not pass.");
}

function scope() {
  const project = deploymentEnv.PILOT_CONVEX_PROJECT;
  if (
    !project ||
    !/^[a-z0-9-]+:[a-z0-9-]+$/.test(project) ||
    !PILOT_CONVEX_ACCESS_TOKEN
  ) {
    throw new Error(
      "Hosted acceptance deployment is disabled without PILOT_CONVEX_PROJECT and PILOT_CONVEX_ACCESS_TOKEN for provisioning disposable development deployments.",
    );
  }
  if (!PILOT_KILO_API_KEY)
    throw new Error("Set PILOT_KILO_API_KEY for the live coaching cases.");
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
    baseUrl: `https://${deployment}.convex.site`,
    cloudUrl: `https://${deployment}.convex.cloud`,
  };
}

async function provisionAccounts(cloudUrl, runId, bindProfile) {
  const [{ ConvexHttpClient }, { makeFunctionReference }] = await Promise.all([
    import("convex/browser"),
    import("convex/server"),
  ]);
  const client = new ConvexHttpClient(cloudUrl, { logger: false });
  const signUp = makeFunctionReference(
    "acceptanceAuth:signUpWithUsernamePassword",
  );
  const signOut = makeFunctionReference("auth:signOut");
  const accounts = {};
  for (const role of ["alice", "bob", "uninvited"]) {
    const account = {
      username: `${role}-${runId}`,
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
    bindProfile(userId, account.username);
    accounts[role] = account;
  }
  return accounts;
}

async function main() {
  const project = buildOnly ? undefined : scope();
  const directory = await mkdtemp(
    join(tmpdir(), "coach-jack-hosted-acceptance-"),
  );
  try {
    await prepare(directory);
    if (!project) {
      run(directory, "npm", ["run", "build"], {
        ...deploymentEnv,
        VITE_CONVEX_URL: "https://fictional.convex.cloud",
      });
      return;
    }

    const runId = randomUUID();
    const { baseUrl, cloudUrl, key } = await provision(
      directory,
      project,
      runId,
    );
    const scopedEnv = { ...deploymentEnv, CONVEX_DEPLOY_KEY: key };
    const convex = (args, quiet) =>
      run(
        directory,
        join(root, "node_modules/.bin/convex"),
        args,
        scopedEnv,
        quiet,
      );
    const settings = {
      SITE_URL: baseUrl,
      AUTH_GOOGLE_CLIENT_ID:
        "000000000000-acceptance.apps.googleusercontent.com",
      AUTH_GOOGLE_CLIENT_SECRET: "fictional-acceptance-client",
      KILO_API_KEY: PILOT_KILO_API_KEY,
      ...(deploymentEnv.PILOT_COACH_MODEL
        ? { COACH_MODEL: deploymentEnv.PILOT_COACH_MODEL }
        : {}),
    };
    const settingsFile = join(directory, ".acceptance-env");
    await writeFile(
      settingsFile,
      Object.entries(settings)
        .map(([name, value]) => `${name}=${JSON.stringify(value)}`)
        .join("\n"),
      { mode: 0o600 },
    );
    convex(["env", "set", "--force", "--from-file", settingsFile], true);
    await rm(settingsFile);
    convex([
      "dev",
      "--once",
      "--typecheck",
      "enable",
      "--tail-logs",
      "disable",
    ]);
    run(
      directory,
      "npx",
      ["--no-install", "@convex-dev/static-hosting", "upload", "--build"],
      scopedEnv,
    );

    const accounts = await provisionAccounts(
      cloudUrl,
      runId,
      (userId, username) => {
        convex(
          [
            "run",
            "acceptanceAuth:setFixtureEmail",
            JSON.stringify({ userId, username }),
          ],
          true,
        );
      },
    );
    const addresses = [accounts.alice, accounts.bob].map(
      ({ username }) => `${username}@example.test`,
    );
    const setInvite = (email, enabled) =>
      convex(
        ["run", "pilot:setInvite", JSON.stringify({ email, enabled })],
        true,
      );
    try {
      for (const email of addresses) setInvite(email, true);
      const browserEnv = {
        ...deploymentEnv,
        PILOT_BASE_URL: baseUrl,
        PILOT_TEST_ACCOUNTS: JSON.stringify(accounts),
      };
      await browserSmoke(directory, browserEnv);
    } finally {
      let cleanupError;
      for (const email of addresses) {
        try {
          setInvite(email, false);
        } catch (error) {
          cleanupError = error;
        }
      }
      // biome-ignore lint/correctness/noUnsafeFinally: Failed invite cleanup must fail the run even when the browser check also failed.
      if (cleanupError) throw cleanupError;
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

await main();
