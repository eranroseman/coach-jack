// @vitest-environment node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { liveConvexTarget } from "./convex-target.mjs";
import {
  createLivePromptOperator,
  createTargetPromptOperator,
  inspectActivation,
  promotePrompt,
  type PromptOperator,
} from "./promote-prompt.mts";
import type { PromptApproval } from "./verify-prompt-evidence.mts";

const { target } = liveConvexTarget();
const selection = {
  model: "fixture/model",
  providers: ["azure", "google-vertex"],
};
const approval: PromptApproval = {
  appCommit: "a".repeat(40),
  sourceCommit: "b".repeat(40),
  fingerprint: "c".repeat(64),
  runId: "123",
  runAttempt: 1,
  reviewReference: "gh-run-123",
  ...selection,
};
const input = {
  approval,
  expected: { activationId: "activation-a", revisionId: "revision-a" },
};
const revision = {
  target,
  revisionId: "revision-b",
  sourceCommit: approval.sourceCommit,
  fingerprint: approval.fingerprint,
  byteLength: 123,
};
const active = {
  target,
  activationId: "activation-b",
  previousRevisionId: "revision-a",
  reviewReference: approval.reviewReference,
  revision,
  selection,
};

test("only a successor of the verified revision on this app and run can resume", () => {
  const prior = {
    ...selection,
    activationId: "activation-a",
    revisionId: "revision-a",
    sourceCommit: "e".repeat(40),
    fingerprint: "d".repeat(64),
  };
  const context = {
    prior,
    appIsCurrent: true,
    approval: { ...approval, runAttempt: 2, reviewReference: "gh-run-123-2" },
  };
  const current = { ...active, reviewReference: "gh-run-123-1" };
  const status = { target, selection, active: current };
  expect(inspectActivation(status, context, target)).toMatchObject({
    activationId: "activation-b",
    revisionId: "revision-b",
    sourceCommit: approval.sourceCommit,
  });
  for (const change of [
    { previousRevisionId: "other" },
    { reviewReference: "gh-run-999-1" },
    { reviewReference: "gh-run-123-3" },
    { reviewReference: null },
    { revision: { ...current.revision, sourceCommit: prior.sourceCommit } },
  ]) {
    expect(() =>
      inspectActivation(
        { ...status, active: { ...current, ...change } },
        context,
        target,
      ),
    ).toThrow();
  }
  expect(() =>
    inspectActivation(status, { ...context, appIsCurrent: false }, target),
  ).toThrow();
  expect(() =>
    inspectActivation({ ...status, active: null }, context, target),
  ).toThrow();
});

function fixtureOperator() {
  return {
    status: vi.fn(async () => ({
      target,
      selection,
      active: {
        ...active,
        activationId: "activation-a",
        revision: {
          ...revision,
          revisionId: "revision-a",
          fingerprint: "d".repeat(64),
        },
      },
    })),
    stage: vi.fn(async (_sourceCommit: string) => revision),
    publish: vi.fn<PromptOperator["publish"]>(async () => active),
    verifyLive: vi.fn(async (activationId: string) => ({
      target,
      activationId,
      revisionId: revision.revisionId,
      fingerprint: revision.fingerprint,
    })),
  };
}

test.each([
  "head",
  "revision",
  "model",
  "providers",
  "target",
  "active providers",
])("%s drift blocks activation", async (drift) => {
  const operator = fixtureOperator();
  const status = await operator.status();
  if (drift === "head") status.active.activationId = "activation-other";
  if (drift === "revision")
    status.active.revision.revisionId = "revision-other";
  if (drift === "model")
    status.selection = { ...selection, model: "fixture/other" };
  if (drift === "providers")
    status.selection = { ...selection, providers: ["azure"] };
  if (drift === "target") status.target = "fictional-otter-123";
  if (drift === "active providers")
    status.active.selection = { ...selection, providers: ["azure", "azure"] };
  operator.status.mockResolvedValue(status);
  await expect(promotePrompt(input, operator, target)).rejects.toThrow(
    "PROMPT_STATE_CHANGED",
  );
  expect(operator.stage).not.toHaveBeenCalled();
  expect(operator.publish).not.toHaveBeenCalled();
});

test("matching bytes and exact provider sets only run verification", async () => {
  const operator = fixtureOperator();
  const status = await operator.status();
  const currentRevision = { ...revision, revisionId: "revision-a" };
  status.active.revision = currentRevision;
  status.active.selection = {
    ...selection,
    providers: ["google-vertex", "azure"],
  };
  operator.status.mockResolvedValue(status);
  operator.verifyLive.mockResolvedValue({
    ...currentRevision,
    activationId: "activation-a",
  });
  await expect(promotePrompt(input, operator, target)).resolves.toMatchObject({
    previousActivationId: "activation-a",
    previousRevisionId: "revision-a",
    activationId: "activation-a",
    revisionId: "revision-a",
    fingerprint: approval.fingerprint,
    selection,
  });
  expect(operator.stage).not.toHaveBeenCalled();
  expect(operator.publish).not.toHaveBeenCalled();
  expect(operator.verifyLive).toHaveBeenCalledWith("activation-a");
});

test("passes the exact approval and derives a stable request ID", async () => {
  const first = fixtureOperator();
  const second = fixtureOperator();
  await promotePrompt(input, first, target);
  await promotePrompt(input, second, target);
  expect(first.stage).toHaveBeenCalledWith(approval.sourceCommit);
  expect(first.publish.mock.calls[0][0]).toEqual(
    second.publish.mock.calls[0][0],
  );
  expect(first.publish.mock.calls[0][0]).toEqual({
    revisionId: "revision-b",
    expect: "activation-a",
    reviewReference: approval.reviewReference,
    fingerprint: approval.fingerprint,
    ...selection,
    requestId: expect.stringMatching(/^release-prompt-[a-f0-9]{64}$/),
  });
});

test("failed synthetic smoke returns the prior and observed activation metadata", async () => {
  const operator = fixtureOperator();
  operator.verifyLive.mockRejectedValue(new Error("private-sentinel"));
  await expect(promotePrompt(input, operator, target)).rejects.toMatchObject({
    message: "PROMPT_LIVE_VERIFICATION_FAILED",
    previousActivationId: "activation-a",
    previousRevisionId: "revision-a",
    observedActivationId: "activation-b",
    observedRevisionId: "revision-b",
  });
  expect(operator.publish).toHaveBeenCalledTimes(1);
});

test.each(["target", "activationId", "revisionId", "fingerprint"] as const)(
  "wrong synthetic %s fails",
  async (field) => {
    const operator = fixtureOperator();
    const response = await operator.verifyLive(active.activationId);
    operator.verifyLive.mockResolvedValue({ ...response, [field]: "other" });
    await expect(promotePrompt(input, operator, target)).rejects.toThrow(
      "PROMPT_LIVE_VERIFICATION_FAILED",
    );
  },
);

test.each(["prod", "dev"])(
  "runs the CLI with the scoped %s key and redacts its subprocess environment",
  async (kind) => {
    const target =
      kind === "prod" ? liveConvexTarget().target : "fictional-otter-123";
    const root = await mkdtemp(join(tmpdir(), "prompt-promotion-"));
    const deployKey = `${kind}:${target}|fictional-key`;
    vi.stubEnv("GH_TOKEN", "fictional-unrelated-key");
    try {
      await Promise.all(
        ["scripts", "convex/domain", "node_modules/.bin", "prompts"].map(
          (path) => mkdir(join(root, path), { recursive: true }),
        ),
      );
      const bytes = "Fictional {{localDate}} {{isoWeek}}";
      await Promise.all([
        ...[
          "scripts/coach-prompt-operator.mjs",
          "scripts/convex-target.mjs",
          "convex/domain/coachPrompt.ts",
        ].map((path) => cp(path, join(root, path))),
        writeFile(join(root, "package.json"), '{"type":"module"}'),
        writeFile(join(root, "prompts/coach-system.md"), bytes),
      ]);
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
      git("init", "-q");
      git("add", ".");
      git(
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "commit",
        "-qm",
        "Fixture prompt",
      );
      const sourceCommit = git("rev-parse", "HEAD");
      const fingerprint = createHash("sha256").update(bytes).digest("hex");
      const fixtureRevision = {
        ...revision,
        sourceCommit,
        fingerprint,
        byteLength: Buffer.byteLength(bytes),
      };
      const fixtureActive = {
        ...active,
        revision: fixtureRevision,
        previousRevisionId: null,
        sequence: 1,
        activatedAt: 1,
        operatorId: "fixture-operator",
      };
      await writeFile(
        join(root, "node_modules/.bin/convex"),
        `#!/usr/bin/env node
const [, , command, fn, json, ...flags] = process.argv;
const args = JSON.parse(json);
if (command !== "run" || flags.length || args.targetUrl !== ${JSON.stringify(`https://${target}.convex.cloud`)} ||
    process.env.CONVEX_DEPLOY_KEY !== ${JSON.stringify(deployKey)} || "GH_TOKEN" in process.env ||
    process.env.CONVEX_DEPLOYMENT !== "") process.exit(1);
const active = ${JSON.stringify(fixtureActive)};
switch (fn) {
  case "coachPrompts:status":
    console.log(JSON.stringify({ targetUrl: args.targetUrl, selection: active.selection, active: null, history: [] }));
    break;
  case "coachPrompts:prepareStage":
    if (args.sourceCommit !== active.revision.sourceCommit || args.fingerprint !== active.revision.fingerprint) process.exit(1);
    console.log(JSON.stringify({ revision: active.revision }));
    break;
  case "coachPrompts:activate":
    if (args.revisionId !== active.revision.revisionId || args.expectedActivationId !== null ||
        args.proof.kind !== "pass" || !args.proof.compatible ||
        args.proof.reviewReference !== active.reviewReference ||
        args.proof.evaluatedFingerprint !== active.revision.fingerprint ||
        JSON.stringify(args.proof.evaluatedSelection) !== JSON.stringify(active.selection)) process.exit(1);
    console.log(JSON.stringify(active));
    break;
  case "coach:verifyLivePrompt":
    if (args.activationId !== active.activationId) process.exit(1);
    console.log(JSON.stringify({ ...active.revision, activationId: active.activationId, reply: "private-sentinel" }));
    break;
  default:
    process.exit(1);
}`,
        { mode: 0o755 },
      );
      expect(() =>
        createLivePromptOperator({
          deployKey: "dev:fictional-otter-123|fixture",
          operatorId: "fixture-operator",
          root,
        }),
      ).toThrow("PROMPT_TARGET_KEY_MISMATCH");
      const options = { deployKey, operatorId: "fixture-operator", root };
      const operator =
        kind === "prod"
          ? createLivePromptOperator(options)
          : createTargetPromptOperator({ ...options, target });
      await expect(
        promotePrompt(
          {
            approval: { ...approval, sourceCommit, fingerprint },
            expected: null,
          },
          operator,
          target,
        ),
      ).resolves.toEqual({
        target,
        activationId: active.activationId,
        revisionId: revision.revisionId,
        fingerprint,
        selection,
        previousActivationId: null,
        previousRevisionId: null,
      });
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("an explicit target must match the observed prompt deployment", async () => {
  const operator = fixtureOperator();
  await expect(
    promotePrompt(input, operator, "fictional-otter-123"),
  ).rejects.toThrow("PROMPT_STATE_CHANGED");
  expect(operator.stage).not.toHaveBeenCalled();
});
