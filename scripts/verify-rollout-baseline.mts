import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { z } from "zod";
import { isScopedDeployKey, liveConvexTarget } from "./convex-target.mjs";
import {
  readStaticRelease,
  verifyStaticRelease,
} from "./live-release-health.mts";
import {
  githubDeploymentApi,
  readAppAttempt,
  readVerifiedRelease,
  receiptSchema,
  type ReleasePrompt,
  type StoredAttempt,
  type VerifiedRelease,
} from "./release-receipt.mts";

const { deployedAppCommit, prompt, target: targetSchema } = receiptSchema.shape;
const { activationId, revisionId, fingerprint, sourceCommit } = prompt.shape;
const selectionSchema = prompt.pick({ model: true, providers: true });
const expectedSchema = z.strictObject({
  expectedAppCommit: deployedAppCommit,
  approvedPrompt: prompt.refine(
    ({ providers }) => new Set(providers).size === providers.length,
  ),
});
const statusSchema = z.object({
  target: targetSchema,
  selection: selectionSchema,
  active: z
    .object({
      activationId,
      revision: z.object({ revisionId, sourceCommit, fingerprint }),
      selection: selectionSchema,
    })
    .nullable(),
});
const smokeSchema = z.object({
  target: targetSchema,
  activationId,
  revisionId,
  fingerprint,
});

export type RolloutBaselineInput = {
  expectedAppCommit: string;
  approvedPrompt: ReleasePrompt;
};
export type RolloutBaselineResult =
  | {
      status: "passed";
      appCommit: string;
      prompt: ReleasePrompt;
      bootstrapRequired: boolean;
    }
  | { status: "blocked"; reason: string };

type BaselineReaders = {
  readMarker(): Promise<string>;
  readPrompt(): Promise<ReleasePrompt>;
  readCommittedFingerprint(sourceCommit: string): Promise<string>;
  verifyApp(commit: string): Promise<void>;
  verifyPrompt(activationId: string): Promise<void>;
  readReceipt(): Promise<VerifiedRelease | null>;
  readPendingAttempt(): Promise<StoredAttempt | null>;
};

class BaselineBlock extends Error {
  constructor(code: string, observed?: Record<string, unknown>) {
    super(observed ? `${code} ${JSON.stringify(observed)}` : code);
  }
}

async function read<T>(
  operation: () => Promise<T>,
  unavailable: BaselineBlock,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    throw error instanceof BaselineBlock ? error : unavailable;
  }
}

function compareObserved<T extends object>(
  observed: T,
  expected: T,
  code: string,
) {
  const differences = Object.entries(observed).filter(
    ([key, value]) => !isDeepStrictEqual(value, expected[key as keyof T]),
  );
  if (differences.length)
    throw new BaselineBlock(code, Object.fromEntries(differences));
}

function sortedSelection<T extends { providers: string[] }>(value: T): T {
  return { ...value, providers: [...value.providers].sort() };
}

export async function verifyRolloutBaseline(
  input: RolloutBaselineInput,
  reads: BaselineReaders,
): Promise<RolloutBaselineResult> {
  try {
    const parsed = expectedSchema.safeParse(input);
    if (!parsed.success) throw new BaselineBlock("APPROVAL_INVALID");
    const { expectedAppCommit, approvedPrompt } = parsed.data;
    const expectedPrompt = sortedSelection(approvedPrompt);
    const appCommit = await read(
      async () => deployedAppCommit.parse(await reads.readMarker()),
      new BaselineBlock("APP_MARKER_UNAVAILABLE"),
    );
    compareObserved(
      { appCommit },
      { appCommit: expectedAppCommit },
      "APP_MARKER_MISMATCH",
    );

    const active = await read(
      async () => sortedSelection(prompt.parse(await reads.readPrompt())),
      new BaselineBlock("ACTIVE_PROMPT_UNAVAILABLE"),
    );
    compareObserved(active, expectedPrompt, "ACTIVE_PROMPT_MISMATCH");

    const committedFingerprint = await read(
      async () =>
        fingerprint.parse(
          await reads.readCommittedFingerprint(active.sourceCommit),
        ),
      new BaselineBlock("COMMITTED_PROMPT_UNAVAILABLE"),
    );
    compareObserved(
      { fingerprint: committedFingerprint },
      { fingerprint: approvedPrompt.fingerprint },
      "COMMITTED_PROMPT_MISMATCH",
    );

    const receipt = await read(
      async () => receiptSchema.nullable().parse(await reads.readReceipt()),
      new BaselineBlock("VERIFIED_RECEIPT_UNAVAILABLE"),
    );
    if (receipt) {
      compareObserved(
        {
          appCommit: receipt.deployedAppCommit,
          ...sortedSelection(receipt.prompt),
        },
        { appCommit, ...active },
        "VERIFIED_RECEIPT_MISMATCH",
      );
    }
    const latest = await read(
      () => reads.readPendingAttempt(),
      new BaselineBlock("APP_ATTEMPT_UNAVAILABLE"),
    );
    const resolvedAppAttemptId = receipt?.resolvedAppAttemptId ?? null;
    const attemptId = latest?.id ?? null;
    if (attemptId !== resolvedAppAttemptId) {
      const code =
        attemptId !== null && attemptId > (resolvedAppAttemptId ?? 0)
          ? "UNRESOLVED_APP_ATTEMPT"
          : "APP_ATTEMPT_MISMATCH";
      throw new BaselineBlock(code, { attemptId, resolvedAppAttemptId });
    }
    await read(
      () => reads.verifyApp(appCommit),
      new BaselineBlock("APP_SMOKE_FAILED", { appCommit }),
    );
    await read(
      () => reads.verifyPrompt(active.activationId),
      new BaselineBlock("PROMPT_SMOKE_FAILED", {
        activationId: active.activationId,
      }),
    );
    return {
      status: "passed",
      appCommit,
      prompt: active,
      bootstrapRequired: !receipt,
    };
  } catch (error) {
    if (!(error instanceof BaselineBlock)) throw error;
    return { status: "blocked", reason: error.message };
  }
}

const root = fileURLToPath(new URL("../", import.meta.url));
const repository = "eranroseman/coach-jack";

export async function verifyLiveRolloutBaseline(
  input: RolloutBaselineInput,
): Promise<RolloutBaselineResult> {
  const { target, siteUrl } = liveConvexTarget();
  const deployKey = process.env.CONVEX_DEPLOY_KEY;
  if (deployKey && !isScopedDeployKey(deployKey, target)) {
    return { status: "blocked", reason: "PROMPT_TARGET_KEY_MISMATCH" };
  }
  const runtimeEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
  };
  const api = githubDeploymentApi(repository);
  function promptCommand(args: string[]) {
    const output = execFileSync(
      process.execPath,
      ["scripts/coach-prompt-operator.mjs", ...args],
      {
        cwd: root,
        env: { ...runtimeEnv, CONVEX_DEPLOY_KEY: deployKey },
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 120_000,
      },
    );
    return JSON.parse(output);
  }

  return verifyRolloutBaseline(input, {
    readMarker: () => readStaticRelease(siteUrl),
    async readPrompt() {
      const status = statusSchema.parse(promptCommand(["status", "--live"]));
      compareObserved(
        { target: status.target },
        { target },
        "PROMPT_TARGET_MISMATCH",
      );
      if (!status.active) throw new BaselineBlock("ACTIVE_PROMPT_MISSING");
      const { model, providers } = input.approvedPrompt;
      compareObserved(
        sortedSelection(status.selection),
        sortedSelection({ model, providers }),
        "REQUESTED_SELECTION_MISMATCH",
      );
      return {
        activationId: status.active.activationId,
        ...status.active.revision,
        ...status.active.selection,
      };
    },
    async readCommittedFingerprint(source) {
      const bytes = execFileSync(
        "git",
        ["show", `${source}:prompts/coach-system.md`],
        {
          cwd: root,
          env: { ...runtimeEnv, GIT_NO_LAZY_FETCH: "1" },
          stdio: ["ignore", "pipe", "ignore"],
          timeout: 10_000,
        },
      );
      return createHash("sha256").update(bytes).digest("hex");
    },
    verifyApp: (appCommit) => verifyStaticRelease({ siteUrl, appCommit }),
    async verifyPrompt(activationId) {
      const verified = smokeSchema.parse(
        promptCommand(["verify-live", "--live", "--expect", activationId]),
      );
      const { revisionId, fingerprint } = input.approvedPrompt;
      compareObserved(
        verified,
        { target, activationId, revisionId, fingerprint },
        "PROMPT_SMOKE_MISMATCH",
      );
    },
    async readReceipt() {
      let foundDeployment = false;
      const receipt = await readVerifiedRelease(
        {
          ...api,
          async list(page) {
            const entries = await api.list(page);
            foundDeployment ||= entries.length > 0;
            return entries;
          },
        },
        target,
      );
      if (foundDeployment && !receipt)
        throw new BaselineBlock("VERIFIED_RECEIPT_UNAVAILABLE");
      return receipt;
    },
    readPendingAttempt: () => readAppAttempt(api, target),
  });
}

if (import.meta.main) {
  let result: RolloutBaselineResult = {
    status: "blocked",
    reason: "APPROVAL_INVALID",
  };
  let input: RolloutBaselineInput | undefined;
  try {
    const { values } = parseArgs({ options: { expected: { type: "string" } } });
    if (values.expected) {
      input = expectedSchema.parse(
        JSON.parse(readFileSync(values.expected, "utf8")),
      );
    }
  } catch {
    // Input and parser errors can contain private data.
  }
  if (input) result = await verifyLiveRolloutBaseline(input);
  console.log(JSON.stringify(result));
  if (result.status === "blocked") process.exitCode = 1;
}
