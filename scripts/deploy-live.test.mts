// @vitest-environment node
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";

const target = "graceful-hedgehog-203";
const siteUrl = `https://${target}.convex.site`;
const cloudUrl = `https://${target}.convex.cloud`;
const scopedKey = `dev:${target}|fixture-private-key`;
const defaultProd = "prod:woozy-spoonbill-852";
let root: string;
let head: string;

function git(...args: string[]) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (result.status !== 0) throw new Error("Fixture git command failed");
  return result.stdout.trim();
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "coach-deploy-test-"));
  mkdirSync(join(root, "scripts"));
  mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
  for (const file of ["deploy-live.mjs", "convex-target.mjs"]) {
    const path = join("scripts", file);
    if (existsSync(path)) copyFileSync(path, join(root, path));
  }
  writeFileSync(join(root, "package.json"), '{"type":"module"}');
  const log = `
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
const record = (details) => appendFileSync("calls", JSON.stringify({
  args,
  key: process.env.CONVEX_DEPLOY_KEY || null,
  ambient: process.env.CONVEX_DEPLOYMENT || null,
  ambientToken: process.env.CONVEX_DEPLOYMENT_TOKEN || null,
  ...details,
}) + "\\n");`;
  writeFileSync(
    join(root, "node_modules/.bin/convex"),
    `#!/usr/bin/env node
${log}
import { statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
if (args[0] === "run") {
  record({ kind: "preflight" });
  console.log(JSON.stringify({
    siteUrl: process.env.TEST_WRONG_URL === "site" ? "https://wrong.convex.site" : "${siteUrl}",
    cloudUrl: process.env.TEST_WRONG_URL === "cloud" ? "https://wrong.convex.cloud" : "${cloudUrl}",
  }));
} else if (args[0] === "deployment" && args[1] === "token") {
  if (args[2] === "create") {
    const path = args[args.indexOf("--save-env") + 1];
    record({ kind: "create", path, permissions: statSync(dirname(path)).mode & 0o777 });
    writeFileSync(path, "CONVEX_DEPLOY_KEY=${scopedKey}\\n");
  } else if (args[2] === "delete") {
    record({ kind: "delete" });
  } else {
    process.exitCode = 1;
  }
} else {
  process.exitCode = 1;
}`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(root, "node_modules/.bin/static-hosting"),
    `#!/usr/bin/env node
${log}
record({ kind: "deploy", releaseSha: process.env.COACH_JACK_RELEASE_SHA });
if (process.env.TEST_DEPLOY_FAILURE) {
  console.error(process.env.CONVEX_DEPLOY_KEY);
  process.exitCode = 1;
}`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(root, ".gitignore"),
    "calls\nnode_modules/\n/.local/\ndist/\n",
  );
  git("init", "--quiet");
  git("add", ".gitignore", "scripts", "package.json");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "Fixture",
  );
  head = git("rev-parse", "HEAD");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function deploy(env: Record<string, string> = {}) {
  return spawnSync(process.execPath, ["scripts/deploy-live.mjs"], {
    cwd: root,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      TMPDIR: root,
      CONVEX_DEPLOYMENT: defaultProd,
      CONVEX_DEPLOYMENT_TOKEN: "fixture-ambient-token",
      ...env,
    },
  });
}

function calls() {
  const path = join(root, "calls");
  return existsSync(path)
    ? readFileSync(path, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];
}

test("preflights and deploys the serving app with the same deployment key", () => {
  const result = deploy({ CONVEX_DEPLOY_KEY: scopedKey });
  expect(result.status).toBe(0);
  expect(result.stdout).toContain(siteUrl);
  expect(result.stdout + result.stderr).not.toContain(scopedKey);
  expect(calls()).toEqual([
    {
      kind: "preflight",
      args: [
        "run",
        "--component",
        "staticHosting",
        "lib:getUrls",
        "{}",
        "--typecheck=disable",
        "--codegen=disable",
        "--prod",
      ],
      key: scopedKey,
      ambient: null,
      ambientToken: null,
    },
    {
      kind: "deploy",
      releaseSha: head,
      args: ["deploy", "--component", "staticHosting"],
      key: scopedKey,
      ambient: null,
      ambientToken: null,
    },
  ]);
});

test("rejects a key for the default production deployment before invoking Convex", () => {
  const result = deploy({
    CONVEX_DEPLOY_KEY: `${defaultProd}|fixture-private-key`,
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("deployment key");
  expect(result.stdout + result.stderr).not.toContain("fixture-private-key");
  expect(calls()).toEqual([]);
});

test.each(["site", "cloud"])(
  "rejects a mismatched %s URL before creating a key or deploying",
  (kind) => {
    const result = deploy({ TEST_WRONG_URL: kind });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("live binding");
    expect(calls().map(({ kind }) => kind)).toEqual(["preflight"]);
  },
);

test("uses the existing login with the exact deployment name and revokes its temporary key even if deploy fails", () => {
  const result = deploy({ TEST_DEPLOY_FAILURE: "1" });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("deployment failed");
  expect(result.stdout + result.stderr).not.toContain("fixture-private-key");
  const [preflight, create, keyedPreflight, hosting, cleanup] = calls();
  expect(calls().map(({ kind }) => kind)).toEqual([
    "preflight",
    "create",
    "preflight",
    "deploy",
    "delete",
  ]);
  expect(preflight.args.slice(-2)).toEqual(["--deployment", target]);
  expect(preflight.key).toBeNull();
  expect(create.args.slice(0, 3)).toEqual(["deployment", "token", "create"]);
  expect(create.args.slice(4)).toEqual([
    "--deployment",
    target,
    "--save-env",
    create.path,
  ]);
  expect(create.key).toBeNull();
  expect(create.permissions).toBe(0o700);
  expect(existsSync(create.path)).toBe(false);
  expect(keyedPreflight.key).toBe(scopedKey);
  expect(keyedPreflight.args.at(-1)).toBe("--prod");
  expect(hosting.key).toBe(scopedKey);
  expect(cleanup.args).toEqual([
    "deployment",
    "token",
    "delete",
    create.args[3],
    "--deployment",
    target,
  ]);
  expect(cleanup.key).toBeNull();
});

test("a deployment builds with the actual clean checkout SHA and allows ignored output", () => {
  for (const directory of [".local", "dist"]) {
    mkdirSync(join(root, directory));
    writeFileSync(join(root, directory, "fixture.txt"), "ignored");
  }
  expect(deploy({ CONVEX_DEPLOY_KEY: scopedKey }).status).toBe(0);
  expect(calls().at(-1).releaseSha).toBe(head);
});

test.each(["different requested SHA", "dirty tracked files"])(
  "rejects %s before invoking Convex",
  (reason) => {
    const env: Record<string, string> = { CONVEX_DEPLOY_KEY: scopedKey };
    if (reason === "different requested SHA") {
      env.COACH_JACK_RELEASE_SHA = "a".repeat(40);
    } else {
      writeFileSync(join(root, "package.json"), "{}");
    }
    expect(deploy(env).status).toBe(1);
    expect(calls()).toEqual([]);
  },
);

test("rejects untracked Convex source before invoking Convex", () => {
  mkdirSync(join(root, "convex"));
  writeFileSync(
    join(root, "convex", "untracked.ts"),
    "export const fixture = true;",
  );
  expect(deploy({ CONVEX_DEPLOY_KEY: scopedKey }).status).toBe(1);
  expect(calls()).toEqual([]);
});
