// @vitest-environment node
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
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

const target = "fictional-otter-123";
const targetUrl = `https://${target}.convex.cloud`;
const bytes = Buffer.from("Fictional A 🌱 {{localDate}} {{isoWeek}}\r\n");
const fingerprint = createHash("sha256").update(bytes).digest("hex");
let root: string;
let sourceCommit: string;

function git(...args: string[]) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (result.status !== 0) throw new Error("Fixture Git operation failed.");
  return result.stdout.trim();
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "coach-prompt-"));
  for (const dir of [
    "scripts",
    "convex/domain",
    "node_modules/.bin",
    "prompts",
  ]) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  const entry = "scripts/coach-prompt-operator.mjs";
  if (existsSync(entry)) copyFileSync(entry, join(root, entry));
  const binding = "scripts/convex-target.mjs";
  if (existsSync(binding)) copyFileSync(binding, join(root, binding));
  const decoder = "convex/domain/coachPrompt.ts";
  copyFileSync(decoder, join(root, decoder));
  writeFileSync(join(root, "package.json"), '{"type":"module"}');
  git("init", "-q");
  git("config", "user.name", "Fictional Operator");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "core.autocrlf", "false");
  writeFileSync(join(root, "prompts/coach-system.md"), bytes);
  git("add", "prompts/coach-system.md");
  git("commit", "-qm", "Synthetic A");
  sourceCommit = git("rev-parse", "HEAD");
  writeFileSync(
    join(root, "prompts/coach-system.md"),
    "B {{localDate}} {{isoWeek}}",
  );
  git("commit", "-qam", "Synthetic B");
  writeFileSync(join(root, "prompts/coach-system.md"), "Dirty fixture");
  writeFileSync(
    join(root, "node_modules/.bin/convex"),
    `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
const [, , command, name, json, ...flags] = process.argv;
const args = JSON.parse(json);
appendFileSync("calls", JSON.stringify({ command, name, args, flags,
  key: process.env.CONVEX_DEPLOY_KEY || null,
  ambient: process.env.CONVEX_DEPLOYMENT || null }) + "\\n");
const revision = { revisionId: "revision-a", sourceCommit: "${sourceCommit}",
  fingerprint: "${fingerprint}", byteLength: ${bytes.byteLength}, storageId: "private-sentinel" };
const selection = { model: "fixture/model", providers: ["fixture-provider"] };
switch (name) {
  case "coach:verifyLivePrompt":
    console.log(JSON.stringify({ ...revision, activationId: "activation-a", reply: "private-sentinel" }));
    break;
  case "coachPrompts:prepareStage":
    console.log(JSON.stringify({ uploadUrl: "${targetUrl}/private-sentinel" }));
    break;
  case "coachPrompts:stage":
    console.log(JSON.stringify(revision));
    break;
  case "coachPrompts:status":
    console.log(JSON.stringify({ targetUrl: args.targetUrl, selection, active: null, history: [],
      uploadUrl: "private-sentinel" }));
    break;
  case "coachPrompts:activate":
    if (process.env.FIXTURE_STALE) {
      console.error("Uncaught ConvexError: STALE_PROMPT_ACTIVATION\\nprivate-sentinel");
      process.exitCode = 1;
    } else {
      console.log(JSON.stringify({ activationId: "activation-a", revision, selection,
        sequence: 1, previousRevisionId: null, activatedAt: 100, operatorId: args.operatorId,
        reviewReference: "gh-run-12345" }));
    }
}`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(root, "upload.cjs"),
    `
const { writeFileSync } = require("node:fs");
globalThis.fetch = async (url, init) => {
  if (String(url) !== "${targetUrl}/private-sentinel" || init.method !== "POST" ||
      process.env.FIXTURE_UPLOAD_ERROR) throw new Error("private-sentinel");
  writeFileSync("upload", init.body);
  return { ok: true, json: async () => ({ storageId: "synthetic-storage" }) };
};`,
  );
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function cli(
  args: string[],
  env: Record<string, string> = {},
  targetArgs = ["--target", target],
) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>(
    (resolve, reject) => {
      const child = spawn(
        process.execPath,
        [
          "--require",
          "./upload.cjs",
          "scripts/coach-prompt-operator.mjs",
          ...args,
          ...targetArgs,
        ],
        {
          cwd: root,
          env: {
            PATH: process.env.PATH,
            CONVEX_DEPLOY_KEY: "",
            CONVEX_DEPLOYMENT: "dev:synthetic-other",
            ...env,
          },
        },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8").on("data", (data) => {
        stdout += data;
      });
      child.stderr.setEncoding("utf8").on("data", (data) => {
        stderr += data;
      });
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    },
  );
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

const activation = [
  "--revision",
  "revision-a",
  "--expect",
  "none",
  "--request-id",
  "request-a",
  "--operator",
  "fictional-operator",
  "--confirm-compatible",
];
const publish = [
  "publish",
  ...activation,
  "--review",
  "gh-run-12345",
  "--evaluated-fingerprint",
  fingerprint,
  "--evaluated-model",
  "fixture/model",
  "--evaluated-providers",
  "fixture-provider,other-provider",
];

test("stages the selected Git bytes and prints only release metadata", async () => {
  const run = await cli(["stage", "--source", sourceCommit], {
    CONVEX_DEPLOY_KEY: `dev:${target}|synthetic`,
  });
  expect(run.status).toBe(0);
  expect(readFileSync(join(root, "upload"))).toEqual(bytes);
  expect(JSON.parse(run.stdout)).toEqual({
    target,
    sourceCommit,
    fingerprint,
    byteLength: bytes.byteLength,
    revisionId: "revision-a",
  });
  expect(run.stdout + run.stderr).not.toContain("private-sentinel");
  expect(calls()).toEqual([
    {
      command: "run",
      name: "coachPrompts:prepareStage",
      flags: [],
      args: { targetUrl, sourceCommit, fingerprint },
      key: `dev:${target}|synthetic`,
      ambient: null,
    },
    {
      command: "run",
      name: "coachPrompts:stage",
      flags: [],
      args: {
        targetUrl,
        sourceCommit,
        fingerprint,
        storageId: "synthetic-storage",
      },
      key: `dev:${target}|synthetic`,
      ambient: null,
    },
  ]);
});

test("rejects another target's key and a missing pass attestation before invoking Convex", async () => {
  const wrongKeyEnv = {
    CONVEX_DEPLOY_KEY: "dev:synthetic-other|private-sentinel",
  };
  const wrongKey = await cli(["stage", "--source", sourceCommit], wrongKeyEnv);
  const wrongKeyPublish = await cli([...publish, "--pass"], wrongKeyEnv);
  const missingPass = await cli(publish);
  expect(wrongKey.status).not.toBe(0);
  expect(wrongKeyPublish.status).not.toBe(0);
  expect(wrongKeyPublish.stderr).toContain("deployment key");
  expect(wrongKey.stderr).toContain("deployment key");
  expect(missingPass.status).not.toBe(0);
  expect(missingPass.stderr).toContain("--pass");
  expect(wrongKey.stdout + wrongKey.stderr).not.toContain("private-sentinel");
  expect(calls()).toEqual([]);
});

test("reports upload failure without exposing private diagnostics or registering storage", async () => {
  const run = await cli(["stage", "--source", sourceCommit], {
    FIXTURE_UPLOAD_ERROR: "1",
  });
  expect(run.status).not.toBe(0);
  expect(run.stdout).toBe("");
  expect(run.stderr).toContain("upload failed");
  expect(run.stderr).not.toContain("private-sentinel");
  expect(calls().map(({ name }) => name)).toEqual([
    "coachPrompts:prepareStage",
  ]);
});

test("sends scoped status and activation requests with explicit proofs", async () => {
  const status = await cli(["status", "--before-sequence", "7"]);
  const passed = await cli([...publish, "--pass"]);
  const rollback = await cli([
    "rollback",
    ...activation,
    "--reuse-approval",
    "old-activation",
  ]);
  for (const run of [status, passed, rollback]) {
    expect(run.status).toBe(0);
    expect(run.stdout + run.stderr).not.toContain("private-sentinel");
  }
  const base = {
    targetUrl,
    revisionId: "revision-a",
    expectedActivationId: null,
    requestId: "request-a",
    operatorId: "fictional-operator",
  };
  expect(calls()).toEqual([
    {
      command: "run",
      name: "coachPrompts:status",
      flags: ["--deployment", target],
      args: { targetUrl, beforeSequence: 7 },
      key: null,
      ambient: null,
    },
    {
      command: "run",
      name: "coachPrompts:activate",
      flags: ["--deployment", target],
      args: {
        ...base,
        proof: {
          kind: "pass",
          compatible: true,
          reviewReference: "gh-run-12345",
          evaluatedFingerprint: fingerprint,
          evaluatedSelection: {
            model: "fixture/model",
            providers: ["fixture-provider", "other-provider"],
          },
        },
      },
      key: null,
      ambient: null,
    },
    {
      command: "run",
      name: "coachPrompts:activate",
      flags: ["--deployment", target],
      args: {
        ...base,
        proof: {
          kind: "reuse",
          compatible: true,
          fromActivationId: "old-activation",
        },
      },
      key: null,
      ambient: null,
    },
  ]);
});

test("gives stale-head recovery instructions without printing the raw Convex error", async () => {
  const run = await cli([...publish, "--pass"], { FIXTURE_STALE: "1" });
  expect(run.status).not.toBe(0);
  expect(run.stdout).toBe("");
  expect(run.stderr).toContain("status");
  expect(run.stderr).toContain("new request ID");
  expect(run.stderr).not.toContain("private-sentinel");
});

test("verify-live reports only matching release metadata", async () => {
  const result = await cli(["verify-live", "--expect", "activation-a"]);
  expect(result.status).toBe(0);
  expect(result.stderr).toBe("");
  expect(JSON.parse(result.stdout)).toEqual({
    target,
    activationId: "activation-a",
    revisionId: "revision-a",
    fingerprint,
  });
  expect(calls()).toMatchObject([
    {
      name: "coach:verifyLivePrompt",
      args: { targetUrl, activationId: "activation-a" },
    },
  ]);
  const mismatch = await cli(["verify-live", "--expect", "activation-b"]);
  expect(mismatch.status).toBe(1);
  expect(mismatch.stdout).toBe("");
});

test("verify-live requires an explicit activation ID", async () => {
  for (const args of [[], ["--expect", "none"]]) {
    const result = await cli(["verify-live", ...args]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("--expect");
  }
  expect(calls()).toEqual([]);
});

test("the live release verifier selects the Convex app serving Coach", async () => {
  const activationId = "activation-a";
  const liveTarget = "graceful-hedgehog-203";
  const result = await cli(
    ["verify-live", "--expect", activationId],
    { CONVEX_DEPLOYMENT: "prod:woozy-spoonbill-852" },
    ["--live"],
  );
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    target: liveTarget,
    activationId,
    revisionId: "revision-a",
    fingerprint,
  });
  expect(calls()).toMatchObject([
    {
      name: "coach:verifyLivePrompt",
      args: { targetUrl: `https://${liveTarget}.convex.cloud`, activationId },
      flags: ["--deployment", liveTarget],
      ambient: null,
    },
  ]);
});

test("requires exactly one of the live binding and an explicit disposable deployment", async () => {
  for (const targetArgs of [[], ["--live", "--target", target]]) {
    const result = await cli(["status"], {}, targetArgs);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("--live or --target");
  }
  expect(calls()).toEqual([]);
});
