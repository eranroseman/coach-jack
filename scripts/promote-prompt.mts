import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual as equal, promisify } from "node:util";
import { z } from "zod";
import {
  convexCommandEnvironment,
  isScopedDeployKey,
  isConvexDeploymentName,
  liveConvexTarget,
} from "./convex-target.mjs";
import type { ReleasePrompt } from "./release-receipt.mts";
import type { PromptApproval } from "./verify-prompt-evidence.mts";

const identifier = z.string().regex(/^[A-Za-z0-9._-]{1,128}$/);
const fingerprint = z.string().regex(/^[0-9a-f]{64}$/);
const sourceCommit = z.string().regex(/^[0-9a-f]{40}$/);
const selection = z.object({
  model: z.string().regex(/^[A-Za-z0-9._/-]{1,256}$/),
  providers: z.array(identifier),
});
const revision = z.object({
  revisionId: identifier,
  sourceCommit,
  fingerprint,
  byteLength: z.int().positive(),
});
const activation = z.object({
  activationId: identifier,
  previousRevisionId: identifier.nullable(),
  reviewReference: identifier.nullable(),
  revision,
  selection,
});
const target = z.string();
const statusResult = z.object({
  target,
  selection,
  active: activation.nullable(),
});
const stageResult = revision.extend({ target });
const publishResult = activation.extend({ target });
const verifyResult = z.object({
  target,
  activationId: identifier,
  revisionId: identifier,
  fingerprint,
});

export type PromptStatus = z.infer<typeof statusResult>;
export type PromptRevision = z.infer<typeof stageResult>;
export type ActivePrompt = z.infer<typeof publishResult>;
export type VerifiedPrompt = z.infer<typeof verifyResult>;
type Selection = { model: string; providers: readonly string[] };

export type PromptOperator = {
  status(): Promise<PromptStatus>;
  stage(sourceCommit: string): Promise<PromptRevision>;
  publish(
    input: Selection & {
      revisionId: string;
      expect: string | null;
      requestId: string;
      reviewReference: string;
      fingerprint: string;
    },
  ): Promise<ActivePrompt>;
  verifyLive(activationId: string): Promise<VerifiedPrompt>;
};

type PreviousPrompt = {
  previousActivationId: string | null;
  previousRevisionId: string | null;
};
export type PromptPromotionInput = {
  approval: PromptApproval;
  expected: Pick<ReleasePrompt, "activationId" | "revisionId"> | null;
};
export type PromptPromotion = PreviousPrompt &
  VerifiedPrompt & {
    selection: Selection;
  };

type PromptPromotionFailureReason =
  "PROMPT_LIVE_VERIFICATION_FAILED" | "PROMPT_PUBLISH_MISMATCH";

export class PromptPromotionError extends Error {
  readonly reason: PromptPromotionFailureReason;
  readonly previousActivationId: string | null;
  readonly previousRevisionId: string | null;
  readonly observedActivationId: string;
  readonly observedRevisionId: string;

  constructor(
    reason: PromptPromotionFailureReason,
    prior: PreviousPrompt,
    observed: z.infer<typeof activation>,
  ) {
    super(reason);
    this.reason = reason;
    this.previousActivationId = prior.previousActivationId;
    this.previousRevisionId = prior.previousRevisionId;
    this.observedActivationId = observed.activationId;
    this.observedRevisionId = observed.revision.revisionId;
  }
}

const run = promisify(execFile);

type OperatorConfig = {
  deployKey: string;
  operatorId: string;
  root?: string;
};
export type RollbackRequest = {
  expect: string;
  revisionId: string;
  reuseApproval: string;
  requestId: string;
};
export function createLivePromptOperator(
  input: OperatorConfig,
): PromptOperator {
  return promptOperator({ ...input, target: liveConvexTarget().target }, [
    "--live",
  ]);
}
export function createTargetPromptOperator(
  input: OperatorConfig & { target: string },
) {
  return promptOperator(input, ["--target", input.target]);
}
function promptOperator(
  {
    target,
    deployKey,
    operatorId,
    root = fileURLToPath(new URL("../", import.meta.url)),
  }: OperatorConfig & { target: string },
  flags: string[],
): PromptOperator & {
  rollback(request: RollbackRequest): Promise<ActivePrompt>;
} {
  if (!isConvexDeploymentName(target) || !isScopedDeployKey(deployKey, target))
    throw new Error("PROMPT_TARGET_KEY_MISMATCH");
  if (!identifier.safeParse(operatorId).success)
    throw new Error("PROMPT_INVALID_OPERATOR_ID");
  const scoped = convexCommandEnvironment(deployKey);
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    CONVEX_DEPLOY_KEY: scoped.CONVEX_DEPLOY_KEY,
    CONVEX_DEPLOYMENT: scoped.CONVEX_DEPLOYMENT,
    CONVEX_DEPLOYMENT_TOKEN: scoped.CONVEX_DEPLOYMENT_TOKEN,
    CONVEX_SELF_HOSTED_URL: scoped.CONVEX_SELF_HOSTED_URL,
    CONVEX_SELF_HOSTED_ADMIN_KEY: scoped.CONVEX_SELF_HOSTED_ADMIN_KEY,
    CONVEX_DEPLOY_CONFIG: scoped.CONVEX_DEPLOY_CONFIG,
    CONVEX_OVERRIDE_ACCESS_TOKEN: scoped.CONVEX_OVERRIDE_ACCESS_TOKEN,
    CONVEX_PROVISION_HOST: scoped.CONVEX_PROVISION_HOST,
  };

  async function command<T extends { target: string }>(
    args: string[],
    schema: z.ZodType<T>,
  ): Promise<T> {
    let stdout: string;
    try {
      ({ stdout } = await run(
        process.execPath,
        ["scripts/coach-prompt-operator.mjs", ...args, ...flags],
        { cwd: root, env, encoding: "utf8" },
      ));
    } catch (error) {
      if (
        args[0] === "publish" &&
        error instanceof Error &&
        "stderr" in error &&
        typeof error.stderr === "string" &&
        error.stderr.startsWith("The active prompt changed. ")
      ) {
        throw new Error("PROMPT_STATE_CHANGED");
      }
      throw new Error("PROMPT_OPERATOR_COMMAND_FAILED");
    }
    try {
      const result = schema.parse(JSON.parse(stdout));
      if (result.target === target) return result;
    } catch {
      // CLI output can include private data, so expose a fixed error.
    }
    throw new Error("PROMPT_OPERATOR_RESPONSE_INVALID");
  }

  return {
    status: () => command(["status"], statusResult),
    stage: (source) => command(["stage", "--source", source], stageResult),
    publish: (input) =>
      command(
        [
          "publish",
          "--revision",
          input.revisionId,
          "--expect",
          input.expect ?? "none",
          "--request-id",
          input.requestId,
          "--operator",
          operatorId,
          "--pass",
          "--review",
          input.reviewReference,
          "--evaluated-fingerprint",
          input.fingerprint,
          "--evaluated-model",
          input.model,
          "--evaluated-providers",
          input.providers.join(","),
          "--confirm-compatible",
        ],
        publishResult,
      ),
    rollback: (request) =>
      command(
        [
          "rollback",
          "--revision",
          request.revisionId,
          "--expect",
          request.expect,
          "--request-id",
          request.requestId,
          "--operator",
          operatorId,
          "--reuse-approval",
          request.reuseApproval,
          "--confirm-compatible",
        ],
        publishResult,
      ),
    verifyLive: (id) => command(["verify-live", "--expect", id], verifyResult),
  };
}

function sameSelection(left: Selection, right: Selection) {
  const leftSet = new Set(left.providers);
  const rightSet = new Set(right.providers);
  return (
    left.model === right.model &&
    leftSet.size === left.providers.length &&
    rightSet.size === right.providers.length &&
    leftSet.size === rightSet.size &&
    [...leftSet].every((provider) => rightSet.has(provider))
  );
}

export function inspectActivation(
  status: PromptStatus,
  {
    prior,
    approval,
    appIsCurrent,
  }: { prior: ReleasePrompt; approval: PromptApproval; appIsCurrent: boolean },
  target: string,
): ReleasePrompt {
  const { active } = status;
  if (
    status.target !== target ||
    !active ||
    !sameSelection(status.selection, approval) ||
    !sameSelection(active.selection, approval)
  ) {
    throw new Error("Release state mismatch");
  }
  const {
    activationId,
    revision: { revisionId, sourceCommit, fingerprint },
  } = active;
  const prompt = {
    activationId,
    revisionId,
    sourceCommit,
    fingerprint,
    model: active.selection.model,
    providers: [...active.selection.providers].sort(),
  };
  if (activationId === prior.activationId) {
    if (!equal(prompt, { ...prior, providers: [...prior.providers].sort() })) {
      throw new Error("Release state mismatch");
    }
  } else {
    const attempt = active.reviewReference?.match(
      /^gh-run-([1-9]\d*)-([1-9]\d*)$/,
    );
    const approvedAttempt =
      attempt?.[1] === approval.runId &&
      Number(attempt[2]) <= approval.runAttempt;
    if (
      !appIsCurrent ||
      !approvedAttempt ||
      active.previousRevisionId !== prior.revisionId ||
      revisionId === prior.revisionId ||
      sourceCommit !== approval.sourceCommit ||
      fingerprint !== approval.fingerprint ||
      fingerprint === prior.fingerprint
    ) {
      throw new Error("Release state mismatch");
    }
  }
  return prompt;
}

export async function promotePrompt(
  input: PromptPromotionInput,
  operator: PromptOperator,
  target: string,
): Promise<PromptPromotion> {
  const { approval, expected } = input;
  const previous = {
    previousActivationId: expected?.activationId ?? null,
    previousRevisionId: expected?.revisionId ?? null,
  };
  const { previousActivationId, previousRevisionId } = previous;
  const status = await operator.status();
  if (
    status.target !== target ||
    (status.active?.activationId ?? null) !== previousActivationId ||
    (status.active?.revision.revisionId ?? null) !== previousRevisionId ||
    !sameSelection(status.selection, approval) ||
    (status.active && !sameSelection(status.active.selection, approval))
  ) {
    throw new Error("PROMPT_STATE_CHANGED");
  }

  let current = status.active;
  if (current?.revision.fingerprint !== approval.fingerprint) {
    const staged = await operator.stage(approval.sourceCommit);
    if (
      staged.target !== target ||
      staged.fingerprint !== approval.fingerprint ||
      staged.sourceCommit !== approval.sourceCommit
    ) {
      throw new Error("PROMPT_STAGE_MISMATCH");
    }
    const requestId = `release-prompt-${createHash("sha256")
      .update(
        JSON.stringify([
          approval.reviewReference,
          target,
          previousActivationId,
          staged.revisionId,
        ]),
      )
      .digest("hex")}`;
    const published = await operator.publish({
      revisionId: staged.revisionId,
      expect: previousActivationId,
      requestId,
      reviewReference: approval.reviewReference,
      fingerprint: approval.fingerprint,
      model: approval.model,
      providers: [...approval.providers].sort(),
    });
    if (
      published.target !== target ||
      published.activationId === previousActivationId ||
      published.previousRevisionId !== previousRevisionId ||
      published.reviewReference !== approval.reviewReference ||
      published.revision.revisionId !== staged.revisionId ||
      published.revision.sourceCommit !== approval.sourceCommit ||
      published.revision.fingerprint !== approval.fingerprint ||
      !sameSelection(published.selection, approval)
    ) {
      throw new PromptPromotionError(
        "PROMPT_PUBLISH_MISMATCH",
        previous,
        published,
      );
    }
    current = published;
  }

  const {
    activationId,
    revision: { revisionId },
  } = current;
  const verified = await operator.verifyLive(activationId).catch(() => null);
  if (
    verified?.target !== target ||
    verified.activationId !== activationId ||
    verified.revisionId !== revisionId ||
    verified.fingerprint !== approval.fingerprint
  ) {
    throw new PromptPromotionError(
      "PROMPT_LIVE_VERIFICATION_FAILED",
      previous,
      current,
    );
  }
  return {
    target,
    activationId,
    revisionId,
    fingerprint: verified.fingerprint,
    selection: {
      model: approval.model,
      providers: [...approval.providers].sort(),
    },
    previousActivationId,
    previousRevisionId,
  };
}
