import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  decodeCoachPrompt,
  MAX_COACH_PROMPT_BYTES,
} from "../convex/domain/coachPrompt.ts";

class OperatorError extends Error {}

const isIdentifier = (value) =>
  typeof value === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(value);
const isFingerprint = (value) =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const isModelId = (value) =>
  typeof value === "string" && /^[A-Za-z0-9._/-]{1,256}$/.test(value);
const isSourceCommit = (value) =>
  typeof value === "string" && /^[0-9a-f]{40}$/.test(value);

function requireResult(valid) {
  if (!valid) throw new OperatorError("Unexpected Convex response.");
}

function revisionMetadata(value) {
  const { revisionId, sourceCommit, fingerprint, byteLength } = value ?? {};
  requireResult(
    isIdentifier(revisionId) &&
      isSourceCommit(sourceCommit) &&
      isFingerprint(fingerprint) &&
      Number.isSafeInteger(byteLength) &&
      byteLength > 0 &&
      byteLength <= MAX_COACH_PROMPT_BYTES,
  );
  return { revisionId, sourceCommit, fingerprint, byteLength };
}

function modelSelection(value) {
  const { model, providers } = value ?? {};
  requireResult(
    isModelId(model) &&
      Array.isArray(providers) &&
      providers.every(isIdentifier),
  );
  return { model, providers };
}

function activationMetadata(value) {
  const {
    activationId,
    revision,
    sequence,
    previousRevisionId,
    activatedAt,
    operatorId,
    selection,
    reviewReference,
  } = value ?? {};
  requireResult(
    isIdentifier(activationId) &&
      Number.isSafeInteger(sequence) &&
      sequence > 0 &&
      (previousRevisionId === null || isIdentifier(previousRevisionId)) &&
      Number.isSafeInteger(activatedAt) &&
      isIdentifier(operatorId) &&
      (reviewReference === null || isIdentifier(reviewReference)),
  );
  return {
    activationId,
    revision: revisionMetadata(revision),
    sequence,
    previousRevisionId,
    activatedAt,
    operatorId,
    selection: modelSelection(selection),
    reviewReference,
  };
}

/** Invoke an internal function with the selected deployment URL bound in its arguments. */
export function createPromptOperator({ root, target, deployKey }) {
  // Match the installed CLI's absolute deployment selector syntax.
  if (
    typeof target !== "string" ||
    !/^[a-z]+-[a-z]+-[0-9]+$/.test(target) ||
    target.length > 63
  ) {
    throw new OperatorError(
      "Supply an exact Convex cloud deployment name with --target.",
    );
  }
  if (
    deployKey !== undefined &&
    (typeof deployKey !== "string" ||
      !deployKey.split("|")[1] ||
      ![`dev:${target}|`, `prod:${target}|`].some((prefix) =>
        deployKey.startsWith(prefix),
      ))
  ) {
    throw new OperatorError(
      "The deployment key must be scoped to the named target.",
    );
  }

  const targetUrl = `https://${target}.convex.cloud`;
  const env = { ...process.env };
  // Empty shell values prevent the CLI from restoring selectors from its dotenv files.
  for (const name of [
    "CONVEX_DEPLOYMENT",
    "CONVEX_DEPLOY_KEY",
    "CONVEX_DEPLOYMENT_TOKEN",
    "CONVEX_SELF_HOSTED_URL",
    "CONVEX_SELF_HOSTED_ADMIN_KEY",
    "CONVEX_DEPLOY_CONFIG",
    "CONVEX_OVERRIDE_ACCESS_TOKEN",
    "CONVEX_PROVISION_HOST",
  ])
    env[name] = "";
  if (deployKey !== undefined) env.CONVEX_DEPLOY_KEY = deployKey;

  async function invoke(name, args) {
    const flags = deployKey === undefined ? ["--deployment", target] : [];
    const result = spawnSync(
      join(root, "node_modules/.bin/convex"),
      ["run", name, JSON.stringify({ ...args, targetUrl }), ...flags],
      { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    if (result.status !== 0) {
      if (
        name === "coachPrompts:activate" &&
        /\bConvexError: STALE_PROMPT_ACTIVATION\b/.test(result.stderr ?? "")
      ) {
        throw new OperatorError(
          "The active prompt changed. Refresh status and use a new request ID for a changed submission.",
        );
      }
      throw new OperatorError("Convex prompt operation failed.");
    }
    try {
      return result.stdout.trim() ? JSON.parse(result.stdout) : null;
    } catch {
      throw new OperatorError("Unexpected Convex response.");
    }
  }

  async function stage(source) {
    const commit = spawnSync(
      "git",
      ["rev-parse", "--verify", "--end-of-options", `${source}^{commit}`],
      { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    const sourceCommit = commit.stdout?.trim();
    if (commit.status !== 0 || !isSourceCommit(sourceCommit)) {
      throw new OperatorError(
        "Could not resolve the prompt source to a Git commit.",
      );
    }
    const blob = spawnSync(
      "git",
      ["show", `${sourceCommit}:prompts/coach-system.md`],
      {
        cwd: root,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    if (blob.status !== 0 || !blob.stdout) {
      throw new OperatorError(
        "Could not read the prompt template from the Git commit.",
      );
    }
    const bytes = blob.stdout;
    try {
      decodeCoachPrompt(bytes);
    } catch {
      throw new OperatorError("The committed prompt template is invalid.");
    }

    const fingerprint = createHash("sha256").update(bytes).digest("hex");
    const input = { sourceCommit, fingerprint };
    const prepared = await invoke("coachPrompts:prepareStage", input);
    let revision = prepared?.revision;
    if (!revision) {
      const storageId = await uploadPrompt(prepared?.uploadUrl, bytes);
      revision = await invoke("coachPrompts:stage", { ...input, storageId });
    }

    const metadata = revisionMetadata(revision);
    requireResult(
      metadata.fingerprint === fingerprint &&
        metadata.sourceCommit === sourceCommit &&
        metadata.byteLength === bytes.byteLength,
    );
    return metadata;
  }

  return { targetUrl, invoke, stage };
}

async function uploadPrompt(uploadUrl, bytes) {
  try {
    if (typeof uploadUrl !== "string") throw new Error();
    const url = new URL(uploadUrl);
    if (url.protocol !== "https:" || url.username || url.password)
      throw new Error();
    const response = await fetch(url, {
      method: "POST",
      body: bytes,
      redirect: "error",
      headers: { "Content-Type": "text/markdown; charset=utf-8" },
    });
    if (!response.ok) throw new Error();
    const { storageId } = await response.json();
    if (!isIdentifier(storageId)) throw new Error();
    return storageId;
  } catch {
    throw new OperatorError("Prompt upload failed.");
  }
}

const string = { type: "string" };
const boolean = { type: "boolean" };
const activationOptions = {
  revision: string,
  expect: string,
  "request-id": string,
  operator: string,
  "confirm-compatible": boolean,
};
const commandOptions = new Map([
  ["stage", { source: string }],
  ["verify-live", { expect: string }],
  ["status", { "before-sequence": string }],
  [
    "publish",
    {
      ...activationOptions,
      pass: boolean,
      review: string,
      "evaluated-fingerprint": string,
      "evaluated-model": string,
      "evaluated-providers": string,
    },
  ],
  ["rollback", { ...activationOptions, "reuse-approval": string }],
]);

function commandFlags(command, args) {
  const options = commandOptions.get(command);
  if (!options)
    throw new OperatorError(
      "Use stage, status, publish, rollback, or verify-live.",
    );
  try {
    const parsed = parseArgs({
      args,
      options: { ...options, target: string },
      tokens: true,
    });
    const names = parsed.tokens.map((token) => token.name);
    if (new Set(names).size !== names.length) throw new Error();
    return parsed.values;
  } catch {
    throw new OperatorError("Invalid prompt command options.");
  }
}

function activationArguments(command, flags) {
  const required = (name, valid = isIdentifier) => {
    if (!valid(flags[name]))
      throw new OperatorError(`Supply a valid --${name}.`);
    return flags[name];
  };
  required("confirm-compatible", (value) => value === true);
  const expected = required("expect");
  const activation = {
    revisionId: required("revision"),
    expectedActivationId: expected === "none" ? null : expected,
    requestId: required("request-id"),
    operatorId: required("operator"),
  };
  if (command === "rollback") {
    return {
      ...activation,
      proof: {
        kind: "reuse",
        compatible: true,
        fromActivationId: required("reuse-approval"),
      },
    };
  }
  required("pass", (value) => value === true);
  const providers = flags["evaluated-providers"]
    ?.split(",")
    .map((value) => value.trim());
  required("evaluated-providers", () => providers?.every(isIdentifier));
  return {
    ...activation,
    proof: {
      kind: "pass",
      compatible: true,
      reviewReference: required("review"),
      evaluatedFingerprint: required("evaluated-fingerprint", isFingerprint),
      evaluatedSelection: {
        model: required("evaluated-model", isModelId),
        providers,
      },
    },
  };
}

async function main([command, ...args]) {
  const flags = commandFlags(command, args);
  const target = flags.target;
  const operator = createPromptOperator({
    root: fileURLToPath(new URL("../", import.meta.url)),
    target,
    deployKey: process.env.CONVEX_DEPLOY_KEY || undefined,
  });
  if (command === "stage") {
    return { target, ...(await operator.stage(flags.source ?? "HEAD")) };
  }
  if (command === "verify-live") {
    if (!isIdentifier(flags.expect) || flags.expect === "none")
      throw new OperatorError("Supply a valid activation ID with --expect.");
    const result = await operator.invoke("coach:verifyLivePrompt", {
      activationId: flags.expect,
    });
    const { activationId, revisionId, fingerprint } = result ?? {};
    requireResult(
      activationId === flags.expect &&
        isIdentifier(revisionId) &&
        isFingerprint(fingerprint),
    );
    return { target, activationId, revisionId, fingerprint };
  }
  if (command === "status") {
    const input = {};
    if (flags["before-sequence"] !== undefined) {
      const sequence = Number(flags["before-sequence"]);
      if (
        !/^[0-9]+$/.test(flags["before-sequence"]) ||
        !Number.isSafeInteger(sequence) ||
        sequence < 1
      ) {
        throw new OperatorError(
          "Supply a positive integer for --before-sequence.",
        );
      }
      input.beforeSequence = sequence;
    }
    const result = await operator.invoke("coachPrompts:status", input);
    requireResult(
      result?.targetUrl === operator.targetUrl && Array.isArray(result.history),
    );
    return {
      target,
      selection: modelSelection(result.selection),
      active: result.active === null ? null : activationMetadata(result.active),
      history: result.history.map(activationMetadata),
    };
  }
  const result = await operator.invoke(
    "coachPrompts:activate",
    activationArguments(command, flags),
  );
  return { target, ...activationMetadata(result) };
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(await main(process.argv.slice(2))));
  } catch (error) {
    console.error(
      error instanceof OperatorError ? error.message : "Prompt command failed.",
    );
    process.exitCode = 1;
  }
}
