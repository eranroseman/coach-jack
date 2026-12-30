import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import { z } from "zod";
import {
  convexCloudUrl,
  isConvexDeploymentName,
  isScopedDeployKey,
  liveConvexTarget,
} from "./convex-target.mjs";
import {
  verifyHostedEvidence,
  type HostedEvidence,
} from "./hosted-release-evidence.mts";
import { requiredCaseIds, validCoverage } from "./prompt-case-coverage.mts";
import { criteriaFor } from "./prompt-conduct-review.mts";
import {
  createTargetPromptOperator,
  promotePrompt,
} from "./promote-prompt.mts";
import {
  fingerprint,
  needsTransition,
  planRelease,
  promoteRelease,
  releaseExpectation,
  releaseOperations,
  validateReleaseEvidence,
  type EvidenceFiles,
  type ReleaseExpectation,
  type ReleaseInput,
  type ReleaseOperations,
} from "./promote-release.mts";
import {
  confirmVerifiedRelease,
  githubDeploymentApi,
  receiptSchema,
  type VerifiedRelease,
} from "./release-receipt.mts";
import { RehearsalAssertion, writerOutcome } from "./rehearsal-evidence.mts";
import { promptGate, type PromptApproval } from "./verify-prompt-evidence.mts";

function requireMatch(
  condition: unknown,
  message = "Rehearsal state mismatch",
): asserts condition {
  if (!condition) throw new Error(message);
}
type Configuration = {
  repository: string;
  allowedRepository: string;
  target: string;
  deployKey: string;
};
export function rehearsalBinding({
  repository,
  allowedRepository,
  target,
  deployKey,
}: Configuration) {
  requireMatch(
    /^[\w-]+\/[\w.-]+$/.test(repository) &&
      repository === allowedRepository &&
      repository.toLowerCase() !== "eranroseman/coach-jack" &&
      isConvexDeploymentName(target) &&
      target !== liveConvexTarget().target &&
      isScopedDeployKey(deployKey, target) &&
      deployKey.startsWith("dev:"),
    "Check REHEARSAL_REPOSITORY, REHEARSAL_CONVEX_TARGET and REHEARSAL_CONVEX_DEPLOY_KEY",
  );
  return {
    repository,
    target,
    siteUrl: `https://${target}.convex.site`,
    cloudUrl: convexCloudUrl(target),
  };
}
type Binding = ReturnType<typeof rehearsalBinding>;

// This synthetic ledger exercises the strict case, citation and policy wiring
// only in the isolated repository. No route observation or review is claimed.
const fixturePolicy = {
  approvals: ["kilo", "azure", "amazon-bedrock", "google-vertex"].map(
    (provider) => ({
      provider,
      reference: `https://rehearsal.invalid/${provider}`,
      reviewedOn: "2020-01-01",
      expiresOn: "2099-01-01",
    }),
  ),
};
const fixtureGate = promptGate(fixturePolicy, "fictional/rehearsal-reviewer");
export function fixturePromptEvidence(hosted: HostedEvidence) {
  const cases = requiredCaseIds.map((caseId) => {
    const branch =
      caseId === "workout-request"
        ? "direct"
        : caseId === "failed-summary-retry"
          ? "retry"
          : "fixed";
    const turnCount = Array.from({ length: 33 }, (_, n) => n).find((n) =>
      validCoverage(caseId, { branch, turnCount: n }),
    );
    return {
      caseId,
      branch,
      turnCount,
      deterministic: "passed",
      criteria: criteriaFor(caseId).map((criterionId) => ({
        criterionId,
        verdict: "passed",
        turns: [1],
      })),
    };
  });
  const provider = hosted.providers[0];
  const matchedRequests = cases.reduce(
    (sum, row) => sum + (row.turnCount ?? 0),
    0,
  );
  return fixtureGate.project(
    hosted,
    cases,
    {
      matchedRequests,
      providerCounts: { [provider]: matchedRequests },
      policyReferences: fixturePolicy.approvals.filter((entry) =>
        ["kilo", provider].includes(entry.provider),
      ),
    },
    "passed",
  );
}
const rejectionChecks = {
  "wrong-attempt": {
    expected: "Hosted release evidence does not match the release identity.",
    reason: "WRONG_ATTEMPT_REJECTED",
  },
  "missing-case": {
    expected:
      "Hosted release evidence requires each passing browser case exactly once.",
    reason: "MISSING_CASE_REJECTED",
  },
  "missing-criterion": {
    expected: "PROMPT_EVIDENCE_INCOMPLETE",
    reason: "MISSING_CRITERION_REJECTED",
  },
} as const;

class EvidenceRejection extends Error {
  readonly reason;
  constructor(mode: keyof typeof rejectionChecks) {
    super("Injected evidence rejected");
    this.reason = rejectionChecks[mode].reason;
  }
}

export function validateRehearsalEvidence(
  files: EvidenceFiles,
  expected: ReleaseExpectation,
  binding: Binding,
  mode?: z.infer<typeof scenario>,
): ReleaseInput {
  const input = validateReleaseEvidence(
    files,
    expected,
    binding.target,
    fixtureGate.verify,
  );
  for (const hosted of [input.candidate, input.transition]) {
    if (hosted)
      requireMatch(
        hosted.deployment !== binding.target &&
          hosted.deployment !== liveConvexTarget().target,
      );
  }
  // Qualify the unmodified evidence first so an existing failure cannot
  // masquerade as a successful fault injection.
  if (
    mode === "wrong-attempt" ||
    mode === "missing-case" ||
    mode === "missing-criterion"
  ) {
    const invalid = { ...files };
    const hosted = input.candidate;
    if (mode === "wrong-attempt")
      invalid.hosted = { ...hosted, runAttempt: hosted.runAttempt + 1 };
    else if (mode === "missing-case")
      invalid.hosted = { ...hosted, cases: hosted.cases.slice(1) };
    else {
      const prompt = fixturePromptEvidence(hosted);
      invalid.prompt = {
        ...prompt,
        cases: prompt.cases.map((row) => ({ ...row, criteria: [] })),
      };
    }
    try {
      validateReleaseEvidence(
        invalid,
        expected,
        binding.target,
        fixtureGate.verify,
      );
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === rejectionChecks[mode].expected
      )
        throw new EvidenceRejection(mode);
      throw error;
    }
    throw new RehearsalAssertion("Injected invalid evidence was accepted");
  }
  return input;
}

type Fault = "none" | "postcheck" | "receipt-response-lost";
async function confirm(
  operations: ReleaseOperations,
  receipt: VerifiedRelease,
) {
  requireMatch(
    equal(await operations.readPrior(), receipt),
    "Unconfirmed receipt",
  );
  return receipt;
}
export async function rehearseRelease(
  binding: Binding,
  input: ReleaseInput,
  operations: ReleaseOperations,
  fault: Fault,
): Promise<VerifiedRelease> {
  let deployed = false;
  const receipt = await promoteRelease(
    input,
    {
      ...operations,
      async readAttempt() {
        const latest = await operations.readAttempt();
        if (latest && latest.id !== input.prior.resolvedAppAttemptId)
          requireMatch(
            latest.attempt.runId === input.candidate.runId &&
              latest.attempt.runAttempt < input.candidate.runAttempt,
            "Unrelated app attempt",
          );
        return latest;
      },
      async deployApp(sha) {
        await operations.deployApp(sha);
        deployed = true;
      },
      async verifyStatic(sha) {
        await operations.verifyStatic(sha);
        if (deployed && fault === "postcheck") {
          await confirm(operations, input.prior);
          throw new Error("Injected postcheck failure");
        }
      },
      async recordVerified(value) {
        try {
          await operations.recordVerified(value);
          if (fault === "receipt-response-lost")
            throw new Error("Injected lost receipt response");
        } catch (error) {
          if (fault !== "receipt-response-lost") throw error;
          // Discard the acknowledgement. The only recovery under the lock is a read.
          await confirm(operations, value);
        }
      },
    },
    binding.target,
  );
  return confirm(operations, receipt);
}

async function verifyPair(
  binding: Binding,
  operations: ReleaseOperations,
  receipt: VerifiedRelease,
) {
  const { prompt, deployedAppCommit } = receipt;
  await operations.verifyStatic(deployedAppCommit);
  const verified = await operations.operator.verifyLive(prompt.activationId);
  const { target, active, selection } = await operations.operator.status();
  requireMatch(
    target === binding.target &&
      active &&
      equal(verified, {
        target,
        activationId: prompt.activationId,
        revisionId: prompt.revisionId,
        fingerprint: prompt.fingerprint,
      }) &&
      active.activationId === prompt.activationId &&
      active.revision.revisionId === prompt.revisionId &&
      active.revision.sourceCommit === prompt.sourceCommit &&
      active.revision.fingerprint === prompt.fingerprint &&
      [selection, active.selection].every(
        (value) =>
          value.model === prompt.model &&
          equal([...value.providers].sort(), [...prompt.providers].sort()),
      ),
  );
}
async function checkHead(operations: ReleaseOperations, appCommit: string) {
  requireMatch(
    (await operations.getMainHead()) === appCommit,
    "Release superseded",
  );
}
export async function bootstrap(
  binding: Binding,
  approval: PromptApproval,
  operations: ReleaseOperations,
) {
  const {
    appCommit,
    runId,
    runAttempt,
    sourceCommit,
    fingerprint,
    model,
    providers,
  } = approval;
  const existing = await operations.readPrior();
  requireMatch(
    (await operations.readAttempt())?.id === existing?.resolvedAppAttemptId,
  );
  if (existing) {
    requireMatch(
      existing.target === binding.target &&
        existing.deployedAppCommit === appCommit &&
        existing.prompt.fingerprint === fingerprint &&
        existing.prompt.model === model &&
        equal([...existing.prompt.providers].sort(), [...providers].sort()),
    );
    await verifyPair(binding, operations, existing);
    return confirm(operations, existing);
  }
  await checkHead(operations, appCommit);
  await operations.deployApp(appCommit);
  await operations.verifyStatic(appCommit);
  const { revisionId, activationId } = await promotePrompt(
    { approval, expected: null },
    operations.operator,
    binding.target,
  );
  const receipt = receiptSchema.parse({
    version: 1,
    target: binding.target,
    runId,
    runAttempt,
    testedAppCommit: appCommit,
    deployedAppCommit: appCommit,
    prompt: {
      activationId,
      revisionId,
      sourceCommit,
      fingerprint,
      model,
      providers: [...providers].sort(),
    },
    previous: null,
  });
  await verifyPair(binding, operations, receipt);
  await operations.recordVerified(receipt);
  return confirm(operations, receipt);
}

export async function rollback(
  binding: Binding,
  input: ReleaseInput,
  operations: ReleaseOperations,
  restore: ReturnType<typeof createTargetPromptOperator>["rollback"],
) {
  const {
    prior: current,
    candidate: { appCommit, runId, runAttempt, fingerprint },
  } = input;
  const planned = planRelease(
    input,
    await operations.changedPaths(current.deployedAppCommit, appCommit),
    binding.target,
  );
  const pair = current.previous;
  requireMatch(
    pair &&
      planned === current.deployedAppCommit &&
      fingerprint === current.prompt.fingerprint &&
      pair.prompt.model === current.prompt.model &&
      equal(
        [...pair.prompt.providers].sort(),
        [...current.prompt.providers].sort(),
      ) &&
      current.target === binding.target &&
      current.testedAppCommit === appCommit &&
      current.runId !== runId &&
      (await operations.readAttempt())?.id === current.resolvedAppAttemptId,
  );
  await confirm(operations, current);
  await verifyPair(binding, operations, current);
  await checkHead(operations, appCommit);
  const restored = await restore({
    expect: current.prompt.activationId,
    revisionId: pair.prompt.revisionId,
    reuseApproval: pair.prompt.activationId,
    requestId: `rehearsal-rollback-${runId}-${runAttempt}`,
  });
  requireMatch(
    restored.target === binding.target &&
      restored.previousRevisionId === current.prompt.revisionId &&
      restored.revision.revisionId === pair.prompt.revisionId &&
      restored.revision.fingerprint === pair.prompt.fingerprint &&
      restored.revision.sourceCommit === pair.prompt.sourceCommit &&
      restored.selection.model === pair.prompt.model &&
      equal(
        [...restored.selection.providers].sort(),
        [...pair.prompt.providers].sort(),
      ) &&
      restored.activationId !== current.prompt.activationId,
  );
  const receipt = receiptSchema.parse({
    ...current,
    runId,
    runAttempt,
    testedAppCommit: pair.deployedAppCommit,
    deployedAppCommit: pair.deployedAppCommit,
    prompt: { ...pair.prompt, activationId: restored.activationId },
    previous: {
      deployedAppCommit: current.deployedAppCommit,
      prompt: current.prompt,
    },
  });
  // Verify the restored activation on the mixed app before changing the backend.
  await verifyPair(binding, operations, {
    ...receipt,
    deployedAppCommit: current.deployedAppCommit,
  });
  await checkHead(operations, appCommit);
  const pending = await operations.saveAttempt({
    version: 1,
    appCommit: pair.deployedAppCommit,
    prior: current,
    runId,
    runAttempt,
  });
  await operations.deployApp(pair.deployedAppCommit);
  await verifyPair(binding, operations, receipt);
  receipt.resolvedAppAttemptId = pending.id;
  await operations.recordVerified(receipt);
  return confirm(operations, receipt);
}

const baseEnv = { PATH: process.env.PATH, HOME: process.env.HOME, CI: "true" };
function run(
  bin: string,
  args: string[],
  env: NodeJS.ProcessEnv = baseEnv,
  cwd?: string,
) {
  return execFileSync(bin, args, {
    env,
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}
type Command = (
  bin: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd?: string,
) => string;
export function createRehearsalAdapter(
  config: Configuration,
  command: Command = run,
  cwd?: string,
) {
  const binding = rehearsalBinding(config);
  const { target } = binding;
  const { deployKey } = config;
  const env = { ...baseEnv, CONVEX_DEPLOY_KEY: deployKey };
  const convex = "node_modules/.bin/convex";
  const flags = ["--typecheck=disable", "--codegen=disable"];
  const urls = JSON.parse(
    command(
      convex,
      ["run", "--component", "staticHosting", "lib:getUrls", "{}", ...flags],
      env,
    ),
  );
  requireMatch(
    urls.siteUrl === binding.siteUrl && urls.cloudUrl === binding.cloudUrl,
  );
  return {
    operator: createTargetPromptOperator({
      target,
      deployKey,
      operatorId: "coach-jack-rehearsal",
    }),
    async deployApp(sha: string) {
      requireMatch(
        command("git", ["rev-parse", "HEAD"], baseEnv, cwd) === sha &&
          !command("git", ["status", "--porcelain"], baseEnv, cwd),
      );
      const build = { ...env, COACH_JACK_RELEASE_SHA: sha };
      command(
        convex,
        ["dev", "--once", "--typecheck", "enable", "--tail-logs", "disable"],
        build,
        cwd,
      );
      command(
        "npx",
        [
          "@convex-dev/static-hosting",
          "upload",
          "--build",
          "--component",
          "staticHosting",
        ],
        build,
        cwd,
      );
    },
    backfill: (args: unknown) =>
      JSON.parse(
        command(
          convex,
          ["run", "planDeclines:backfill", JSON.stringify(args), ...flags],
          env,
        ),
      ),
  };
}

const scenario = z.enum([
  "bootstrap",
  "promote",
  "postcheck",
  "receipt-response-lost",
  "publish-mismatch",
  "wrong-attempt",
  "missing-case",
  "missing-criterion",
  "missing-transition",
  "rollback",
]);
export function trustedCheckout(
  env: NodeJS.ProcessEnv,
  command: Command = run,
) {
  const {
    GITHUB_REPOSITORY: repository,
    GITHUB_SHA: appCommit,
    GITHUB_RUN_ID: runId,
  } = env;
  const runAttempt = Number(env.GITHUB_RUN_ATTEMPT);
  requireMatch(
    env.GITHUB_ACTIONS === "true" &&
      env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
      env.GITHUB_REF === "refs/heads/main" &&
      ["", "false"].includes(env.COACH_JACK_AUTOMATIC_PRODUCTION ?? "") &&
      repository &&
      repository.toLowerCase() !== "eranroseman/coach-jack" &&
      appCommit &&
      /^[a-f0-9]{40}$/.test(appCommit) &&
      runId &&
      /^[1-9]\d*$/.test(runId) &&
      Number.isSafeInteger(runAttempt) &&
      runAttempt > 0 &&
      command("git", ["remote", "get-url", "origin"], baseEnv).replace(
        /\.git$/,
        "",
      ) === `https://github.com/${repository}` &&
      command("git", ["rev-parse", "HEAD"], baseEnv) === appCommit &&
      !command("git", ["status", "--porcelain"], baseEnv),
  );
  return {
    repository,
    appCommit,
    runId,
    runAttempt,
    mode: scenario.parse(env.REHEARSAL_MODE),
  };
}

// A writer-only rerun may sit between the original fault and a full rerun.
// Only attempt one's actual failure plus its matching deployment can authorize recovery.
const faultProof = z.object({
  repository: z.string(),
  target: z.string(),
  runId: z.string(),
  runAttempt: z.literal(1),
  appCommit: z.string(),
  mode: z.enum(["postcheck", "publish-mismatch"]),
  reason: z.string(),
  outcome: z.literal("failed"),
  cleanup: z.literal("confirmed"),
  prior: receiptSchema,
  lastVerified: receiptSchema,
  latestAttemptId: z.int().positive(),
  injectedActivationId: z.string().optional(),
});
export async function selectFault(
  binding: Binding,
  mode: z.infer<typeof scenario>,
  input: ReleaseInput,
  ops: ReleaseOperations,
  proof: unknown,
): Promise<Fault> {
  const {
    candidate: { runId, runAttempt, appCommit },
    prior,
  } = input;
  if (mode !== "postcheck" && mode !== "publish-mismatch")
    return mode === "receipt-response-lost" ? "receipt-response-lost" : "none";
  if (runAttempt === 1) {
    requireMatch(
      input.transition &&
        (await ops.readAppCommit()) !== appCommit &&
        (await ops.operator.status()).active?.activationId ===
          prior.prompt.activationId,
    );
    return mode === "postcheck" ? "postcheck" : "none";
  }
  const first = faultProof.parse(proof);
  const latest = await ops.readAttempt();
  requireMatch(
    first.repository === binding.repository &&
      first.target === binding.target &&
      first.mode === mode &&
      first.runId === runId &&
      first.appCommit === appCommit &&
      equal(first.prior, first.lastVerified) &&
      first.reason ===
        (mode === "postcheck"
          ? "Injected postcheck failure"
          : "PROMPT_PUBLISH_MISMATCH") &&
      latest &&
      latest.attempt.runId === runId &&
      latest.attempt.runAttempt === 1 &&
      latest.attempt.appCommit === appCommit &&
      equal(first.prior, latest.attempt.prior) &&
      (await ops.readAppCommit()) === appCommit,
  );
  const published = prior.runId === runId;
  if (published) {
    requireMatch(
      prior.resolvedAppAttemptId === latest.id &&
        first.latestAttemptId <= latest.id &&
        equal(prior.previous, {
          deployedAppCommit: first.prior.deployedAppCommit,
          prompt: first.prior.prompt,
        }),
    );
  } else
    requireMatch(
      equal(first.prior, prior) && latest.id === first.latestAttemptId,
    );
  const { target, active } = await ops.operator.status();
  requireMatch(target === binding.target && active);
  if (mode === "publish-mismatch")
    requireMatch(
      active.activationId === first.injectedActivationId &&
        active.reviewReference === `gh-run-${runId}-1` &&
        active.revision.sourceCommit === appCommit &&
        active.revision.fingerprint === input.candidate.fingerprint,
    );
  else requireMatch(active.activationId === prior.prompt.activationId);
  return mode === "postcheck" && !published ? "receipt-response-lost" : "none";
}

export function checkedOperations(ops: ReleaseOperations): ReleaseOperations {
  function failed(): never {
    throw new RehearsalAssertion("Static verification failed");
  }
  return {
    ...ops,
    readAppCommit: () => ops.readAppCommit().catch(failed),
    verifyStatic: (commit) => ops.verifyStatic(commit).catch(failed),
  };
}

async function main() {
  const {
    RUNNER_TEMP: temp,
    GITHUB_STEP_SUMMARY: summary,
    GITHUB_OUTPUT: output,
  } = process.env;
  requireMatch(temp && summary && output);
  const identity = trustedCheckout(process.env);
  const { repository, appCommit, runId, runAttempt, mode } = identity;
  const expected = releaseExpectation(runId, runAttempt, appCommit);
  const directory = join(temp, "rehearsal");
  const read = (name: string): unknown =>
    JSON.parse(readFileSync(join(directory, name), "utf8"));
  const write = (name: string, value: unknown) =>
    writeFileSync(join(directory, name), JSON.stringify(value), { flag: "wx" });
  const [action] = process.argv.slice(2);
  if (action === "fixture") {
    const hosted = verifyHostedEvidence(read("hosted.json"), {
      ...expected,
      sourceCommit: appCommit,
    });
    write("fictional-review.json", fixturePromptEvidence(hosted));
    return;
  }
  const config = {
    repository,
    allowedRepository: process.env.REHEARSAL_REPOSITORY ?? "",
    target: process.env.REHEARSAL_CONVEX_TARGET ?? "",
    deployKey: process.env.REHEARSAL_CONVEX_DEPLOY_KEY ?? "",
  };
  delete process.env.REHEARSAL_CONVEX_DEPLOY_KEY;
  const binding = rehearsalBinding(config);
  const { target } = binding;
  const api = githubDeploymentApi(repository);
  const adapter = createRehearsalAdapter(config);
  const ops = releaseOperations(repository, binding, summary, adapter);
  const readPrior = ops.readPrior;
  ops.readPrior = async () => {
    const value = await readPrior();
    if (value) {
      requireMatch(
        value.prompt.fingerprint === fingerprint(value.prompt.sourceCommit),
      );
      requireMatch(
        await confirmVerifiedRelease(api, value).catch(() => false),
        "Unconfirmed receipt",
      );
    }
    return value;
  };
  const prior = await ops.readPrior();
  const snapshot = { identity, target, prior };
  if (action === "snapshot") {
    await checkHead(ops, appCommit);
    requireMatch(prior || mode === "bootstrap");
    if (!prior) requireMatch(!(await ops.readAttempt()));
    write("prior.json", snapshot);
    if (prior && needsTransition(prior, appCommit)) {
      appendFileSync(
        output,
        `source=${prior.prompt.sourceCommit}\nmodel=${prior.prompt.model}\n`,
      );
    }
    return;
  }
  requireMatch(action === "promote");
  const writes = {
    app: 0,
    stage: 0,
    publish: 0,
    rollback: 0,
    attempt: 0,
    receipt: 0,
    backfill: 0,
  };
  const result: Record<string, unknown> = {
    ...identity,
    target,
    writes,
    prior,
    outcome: "blocked",
    cleanup: "unconfirmed",
    promptReview: "fictional",
  };
  let checkout: string | undefined;
  try {
    await checkHead(ops, appCommit);
    requireMatch(equal(snapshot, read("prior.json")));
    const hosted = verifyHostedEvidence(read("hosted.json"), {
      ...expected,
      sourceCommit: appCommit,
    });
    requireMatch(
      hosted.deployment !== target &&
        hosted.deployment !== liveConvexTarget().target,
    );
    const prompt = fixturePromptEvidence(hosted);
    requireMatch(equal(prompt, read("fictional-review.json")));
    const transition =
      prior && needsTransition(prior, appCommit)
        ? verifyHostedEvidence(read("transition.json"), {
            ...expected,
            sourceCommit: prior.prompt.sourceCommit,
            fingerprint: prior.prompt.fingerprint,
          })
        : null;
    Object.assign(result, {
      cleanup: "confirmed",
      candidate: hosted,
      priorPromptRun: transition,
    });
    const operations: ReleaseOperations = {
      ...checkedOperations(ops),
      async deployApp(sha) {
        await checkHead(ops, appCommit);
        writes.app++;
        await ops.deployApp(sha);
      },
      async saveAttempt(value) {
        writes.attempt++;
        return ops.saveAttempt(value);
      },
      async recordVerified(value) {
        writes.receipt++;
        await ops.recordVerified(value);
      },
      async runRequiredBackfill() {
        await checkHead(ops, appCommit);
        writes.backfill++;
        return ops.runRequiredBackfill();
      },
      operator: {
        ...ops.operator,
        async stage(source) {
          await checkHead(ops, appCommit);
          writes.stage++;
          return ops.operator.stage(source);
        },
        async publish(request) {
          await checkHead(ops, appCommit);
          writes.publish++;
          const response = await ops.operator.publish(request);
          if (mode === "publish-mismatch" && runAttempt === 1) {
            result.injectedActivationId = response.activationId;
            return { ...response, reviewReference: "fixture-mismatch" };
          }
          return response;
        },
      },
    };
    if (mode === "bootstrap") {
      const approval = fixtureGate.verify(prompt, hosted);
      result.verified = await bootstrap(binding, approval, operations);
    } else {
      requireMatch(prior);
      const files: EvidenceFiles = { hosted, prompt, prior, transition };
      if (mode === "missing-transition") {
        requireMatch(transition);
        files.transition = null;
      }
      const input = validateRehearsalEvidence(files, expected, binding, mode);
      if (mode === "rollback") {
        const pair = prior.previous;
        requireMatch(
          pair &&
            pair.prompt.fingerprint === fingerprint(pair.prompt.sourceCommit),
        );
        run("git", [
          "merge-base",
          "--is-ancestor",
          pair.deployedAppCommit,
          appCommit,
        ]);
        checkout = mkdtempSync(join(tmpdir(), "rehearsal-rollback-"));
        run("git", ["clone", "--local", "--no-checkout", ".", checkout]);
        run(
          "git",
          ["checkout", "--detach", pair.deployedAppCommit],
          baseEnv,
          checkout,
        );
        run("npm", ["ci"], baseEnv, checkout);
        ops.deployApp = createRehearsalAdapter(config, run, checkout).deployApp;
        result.verified = await rollback(
          binding,
          input,
          operations,
          async (request) => {
            writes.rollback++;
            return adapter.operator.rollback(request);
          },
        );
      } else {
        const recovery =
          runAttempt > 1 &&
          (mode === "postcheck" || mode === "publish-mismatch");
        const proof = recovery
          ? JSON.parse(
              readFileSync(
                join(temp, "original-fault", "rehearsal-details.json"),
                "utf8",
              ),
            )
          : null;
        const fault = await selectFault(
          binding,
          mode,
          input,
          operations,
          proof,
        );
        result.fault = fault;
        result.verified = await rehearseRelease(
          binding,
          input,
          operations,
          fault,
        );
      }
    }
    result.outcome = "passed";
  } catch (error) {
    if (result.cleanup === "confirmed") result.outcome = writerOutcome(error);
    if (error instanceof EvidenceRejection) result.reason = error.reason;
    else if (
      error instanceof Error &&
      [
        "Release superseded",
        "Injected postcheck failure",
        "Static verification failed",
        "PROMPT_PUBLISH_MISMATCH",
        "Unconfirmed receipt",
        "Missing or invalid transition evidence",
      ].includes(error.message)
    )
      result.reason = error.message;
    result.lastVerified = await ops.readPrior().catch(() => undefined);
    result.latestAttemptId = (await ops.readAttempt().catch(() => null))?.id;
    throw error;
  } finally {
    if (checkout) rmSync(checkout, { recursive: true, force: true });
    writeFileSync(
      join(temp, "rehearsal-details.json"),
      JSON.stringify(result),
      { flag: "wx" },
    );
  }
}
if (import.meta.main)
  main().catch(() => {
    console.error(
      "Rehearsal blocked or failed. Check REHEARSAL_REPOSITORY, REHEARSAL_CONVEX_TARGET, REHEARSAL_CONVEX_DEPLOY_KEY, main revision, current attempt evidence and verified state.",
    );
    process.exitCode = 1;
  });
