import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import {
  convexCommandEnvironment,
  isScopedDeployKey,
  liveConvexTarget,
} from "./convex-target.mjs";

class LiveDeploymentError extends Error {}

const root = fileURLToPath(new URL("../", import.meta.url));
const component = "staticHosting";

function releaseCommit() {
  const options = { cwd: root, encoding: "utf8" };
  const revision = spawnSync("git", ["rev-parse", "HEAD"], options);
  const head = revision.stdout?.trim();
  const status = spawnSync(
    "git",
    ["status", "--porcelain", "--untracked-files=no"],
    options,
  );
  if (
    revision.status !== 0 ||
    !/^[a-f0-9]{40}$/.test(head ?? "") ||
    status.status !== 0 ||
    status.stdout
  ) {
    throw new LiveDeploymentError(
      "Deploying requires a checkout with clean tracked files.",
    );
  }
  const requested = process.env.COACH_JACK_RELEASE_SHA;
  if (requested !== undefined && requested !== head) {
    throw new LiveDeploymentError(
      "The requested release SHA does not match the checkout.",
    );
  }
  return head;
}

function run(bin, args, deployKey, buildEnvironment = {}) {
  return spawnSync(join(root, "node_modules/.bin", bin), args, {
    cwd: root,
    env: { ...convexCommandEnvironment(deployKey), ...buildEnvironment },
    encoding: "utf8",
    stdio: ["ignore", bin === "convex" ? "pipe" : "ignore", "ignore"],
  });
}

function verifyHostingUrls(binding, deployKey) {
  const selection = deployKey ? ["--prod"] : ["--deployment", binding.target];
  const result = run(
    "convex",
    [
      "run",
      "--component",
      component,
      "lib:getUrls",
      "{}",
      "--typecheck=disable",
      "--codegen=disable",
      ...selection,
    ],
    deployKey,
  );
  let urls;
  try {
    if (result.status === 0) urls = JSON.parse(result.stdout);
  } catch {
    throw new LiveDeploymentError("Could not read the live hosting URLs.");
  }
  if (result.status !== 0) {
    throw new LiveDeploymentError(
      "Could not verify the live hosting URLs. Check Convex access and static hosting.",
    );
  }
  if (
    urls?.siteUrl !== binding.siteUrl ||
    urls?.cloudUrl !== binding.cloudUrl
  ) {
    throw new LiveDeploymentError(
      "The Convex hosting URLs do not match the live binding.",
    );
  }
}

function deploy(binding, key, appCommit) {
  if (!isScopedDeployKey(key, binding.target)) {
    throw new LiveDeploymentError(
      "The deployment key must be scoped to the live Convex deployment.",
    );
  }
  // Static hosting uses --prod internally. The deployment key takes precedence.
  verifyHostingUrls(binding, key);
  console.log(`Deploying Coach at ${binding.siteUrl}`);
  const result = run(
    "static-hosting",
    ["deploy", "--component", component],
    key,
    { COACH_JACK_RELEASE_SHA: appCommit },
  );
  if (result.status !== 0) {
    throw new LiveDeploymentError("The live Convex deployment failed.");
  }
}

function deployWithExistingLogin(binding, appCommit) {
  verifyHostingUrls(binding);
  const directory = mkdtempSync(join(tmpdir(), "coach-live-release-"));
  const keyPath = join(directory, "deploy.env");
  const name = `coach-live-release-${randomUUID()}`;
  const selection = ["--deployment", binding.target];
  try {
    writeFileSync(keyPath, "", { flag: "wx", mode: 0o600 });
    try {
      const created = run("convex", [
        "deployment",
        "token",
        "create",
        name,
        ...selection,
        "--save-env",
        keyPath,
      ]);
      if (created.status !== 0) {
        throw new LiveDeploymentError(
          "Could not create a temporary key for the live Convex deployment.",
        );
      }
      deploy(
        binding,
        parseEnv(readFileSync(keyPath, "utf8")).CONVEX_DEPLOY_KEY,
        appCommit,
      );
    } finally {
      const removed = run("convex", [
        "deployment",
        "token",
        "delete",
        name,
        ...selection,
      ]);
      if (removed.status !== 0) {
        console.error(
          `Could not confirm revocation of deploy key ${name} on ${binding.target}.`,
        );
        process.exitCode = 1;
      }
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

try {
  if (process.argv.length !== 2) {
    throw new LiveDeploymentError(
      "The live deploy command takes no arguments.",
    );
  }
  const binding = liveConvexTarget();
  const appCommit = releaseCommit();
  const key = process.env.CONVEX_DEPLOY_KEY;
  if (key) deploy(binding, key, appCommit);
  else deployWithExistingLogin(binding, appCommit);
  console.log(`Deployed Coach at ${binding.siteUrl}`);
} catch (error) {
  console.error(
    error instanceof LiveDeploymentError
      ? error.message
      : "The live deploy command failed.",
  );
  process.exitCode = 1;
}
