import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual as equal, parseArgs } from "node:util";
import { liveConvexTarget } from "./convex-target.mjs";
import { runBackfill } from "./hosted-backfill.mts";
import {
  verifyHostedEvidence,
  type HostedEvidence,
} from "./hosted-release-evidence.mts";
import {
  readStaticRelease,
  verifyStaticRelease,
} from "./live-release-health.mts";
import {
  createLivePromptOperator,
  inspectActivation,
  PromptPromotionError,
  promotePrompt,
  type PromptOperator,
} from "./promote-prompt.mts";
import {
  type AppAttempt,
  type StoredAttempt,
  readAppAttempt,
  saveAppAttempt,
  githubDeploymentApi,
  githubEnvironment,
  readVerifiedRelease,
  receiptSchema,
  recordVerifiedRelease,
  type VerifiedRelease,
} from "./release-receipt.mts";
import {
  verifyPromptEvidence,
  type PromptApproval,
} from "./verify-prompt-evidence.mts";

const path = "prompts/coach-system.md";
type Backfill = NonNullable<VerifiedRelease["backfill"]>;
type PromptIncident = Pick<
  PromptPromotionError,
  | "reason"
  | "previousActivationId"
  | "previousRevisionId"
  | "observedActivationId"
  | "observedRevisionId"
>;
export type ReleaseInput = {
  candidate: HostedEvidence;
  approval: PromptApproval;
  transition: HostedEvidence | null;
  prior: VerifiedRelease;
};
export interface ReleaseOperations {
  readAttempt(): Promise<StoredAttempt | null>;
  saveAttempt(attempt: AppAttempt): Promise<StoredAttempt>;
  summarizeBackfill(proof: Backfill): void;
  summarizePromptFailure(incident: PromptIncident): void;
  readPrior(): Promise<VerifiedRelease | null>;
  getMainHead(): Promise<string>;
  changedPaths(from: string, to: string): Promise<readonly string[]>;
  readAppCommit(): Promise<string>;
  operator: PromptOperator;
  deployApp(expectedSha: string): Promise<void>;
  runRequiredBackfill(): Promise<Omit<Backfill, "runId" | "runAttempt">>;
  verifyStatic(appCommit: string): Promise<void>;
  recordVerified(receipt: VerifiedRelease): Promise<void>;
}
export function classifyRelease(changedPaths: readonly string[]) {
  return changedPaths.length === 1 && changedPaths[0] === path
    ? "prompt"
    : "app";
}
function check(ok: unknown, message = "Release state mismatch"): asserts ok {
  if (!ok) throw new Error(message);
}
type Selection = Pick<PromptApproval, "model" | "providers">;
function matches(a: Selection, b: Selection) {
  return (
    a.model === b.model &&
    equal([...a.providers].sort(), [...b.providers].sort())
  );
}
export function planRelease(
  { prior, candidate, approval, transition }: ReleaseInput,
  paths: readonly string[],
  target: string,
): string {
  const { appCommit, runId, runAttempt, fingerprint } = candidate;
  check(
    prior.target === target &&
      candidate.deployment !== target &&
      candidate.sourceCommit === appCommit &&
      approval.appCommit === appCommit &&
      approval.sourceCommit === appCommit &&
      approval.runId === runId &&
      approval.runAttempt === runAttempt &&
      approval.fingerprint === fingerprint &&
      matches(candidate, approval) &&
      matches(candidate, prior.prompt) &&
      approval.reviewReference === `gh-run-${runId}-${runAttempt}`,
  );
  const deployed =
    classifyRelease(paths) === "prompt" ? prior.deployedAppCommit : appCommit;
  if (
    deployed !== prior.deployedAppCommit &&
    fingerprint !== prior.prompt.fingerprint
  ) {
    check(
      transition &&
        transition.deployment !== candidate.deployment &&
        transition.deployment !== target &&
        transition.appCommit === appCommit &&
        transition.runId === runId &&
        transition.runAttempt === runAttempt &&
        transition.fingerprint === prior.prompt.fingerprint &&
        transition.sourceCommit === prior.prompt.sourceCommit &&
        matches(transition, prior.prompt),
      "Missing or invalid transition evidence",
    );
  } else check(!transition);
  return deployed;
}
export async function promoteRelease(
  input: ReleaseInput,
  live: ReleaseOperations,
  target: string,
): Promise<VerifiedRelease> {
  const {
    prior,
    approval,
    candidate: { appCommit, runId, runAttempt },
  } = input;
  const deployedAppCommit = planRelease(
    input,
    await live.changedPaths(prior.deployedAppCommit, appCommit),
    target,
  );
  const current = await live.readPrior();
  check(current, "Missing verified baseline");
  const observedCommit = await live.readAppCommit();
  const before = inspectActivation(
    await live.operator.status(),
    {
      prior: prior.prompt,
      approval,
      appIsCurrent: observedCommit === deployedAppCommit,
    },
    target,
  );
  check(
    observedCommit === prior.deployedAppCommit ||
      observedCommit === deployedAppCommit,
  );
  const previous = {
    deployedAppCommit: prior.deployedAppCommit,
    prompt: prior.prompt,
  };
  const published = current.runId === runId;
  if (published) {
    check(
      current.previous &&
        current.runAttempt <= runAttempt &&
        current.target === target &&
        current.testedAppCommit === appCommit &&
        current.deployedAppCommit === deployedAppCommit &&
        observedCommit === deployedAppCommit &&
        equal(current.prompt, before) &&
        before.fingerprint === approval.fingerprint &&
        (equal(current, prior) || equal(current.previous, previous)),
    );
  } else check(equal(current, prior), "Verified baseline changed");
  const latest = await live.readAttempt();
  const appChange = deployedAppCommit !== prior.deployedAppCommit;
  let pending = latest?.id === current.resolvedAppAttemptId ? null : latest;
  if (latest?.id !== current.resolvedAppAttemptId) {
    check(
      pending &&
        pending.id > (current.resolvedAppAttemptId ?? 0) &&
        !published &&
        appChange &&
        pending.attempt.appCommit === deployedAppCommit &&
        equal(pending.attempt.prior, current),
      "Unresolved app deployment",
    );
  }
  const deploy = observedCommit !== deployedAppCommit;
  check(
    !appChange || published || deploy || pending,
    "Unattributed app deployment",
  );
  if (!deploy) await live.verifyStatic(deployedAppCommit);
  check((await live.getMainHead()) === appCommit, "Release superseded");
  if (deploy) {
    pending ??= await live.saveAttempt({
      version: 1,
      appCommit,
      prior,
      runId,
      runAttempt,
    });
    await live.deployApp(deployedAppCommit);
    await live.verifyStatic(deployedAppCommit);
  }
  let backfill = current.backfill ?? pending?.attempt.backfill;
  if (pending && !backfill) {
    backfill = { runId, runAttempt, ...(await live.runRequiredBackfill()) };
    try {
      pending = await live.saveAttempt({ ...pending.attempt, backfill });
    } finally {
      live.summarizeBackfill(backfill);
    }
  } else if (backfill) live.summarizeBackfill(backfill);
  // The wrapper also performs a synthetic check when it reuses an activation.
  const verified = await promotePrompt(
    { approval, expected: before },
    live.operator,
    target,
  ).catch((error: unknown) => {
    if (error instanceof PromptPromotionError) {
      live.summarizePromptFailure({
        reason: error.reason,
        previousActivationId: error.previousActivationId,
        previousRevisionId: error.previousRevisionId,
        observedActivationId: error.observedActivationId,
        observedRevisionId: error.observedRevisionId,
      });
    }
    throw error;
  });
  const finalCommit = await live.readAppCommit();
  const prompt = inspectActivation(
    await live.operator.status(),
    {
      prior: prior.prompt,
      approval,
      appIsCurrent: finalCommit === deployedAppCommit,
    },
    target,
  );
  check(
    finalCommit === deployedAppCommit &&
      verified.target === target &&
      verified.activationId === prompt.activationId &&
      verified.revisionId === prompt.revisionId &&
      verified.fingerprint === approval.fingerprint &&
      verified.fingerprint === prompt.fingerprint &&
      matches(verified.selection, prompt),
  );
  if (published) {
    check(equal(current.prompt, prompt));
    return current;
  }
  const resolvedAppAttemptId = pending?.id ?? current.resolvedAppAttemptId;
  const receipt: VerifiedRelease = {
    ...(resolvedAppAttemptId ? { resolvedAppAttemptId } : {}),
    version: 1,
    runId,
    runAttempt,
    target,
    testedAppCommit: appCommit,
    deployedAppCommit,
    prompt,
    previous,
    ...(backfill ? { backfill } : {}),
  };
  await live.recordVerified(receipt);
  return receipt;
}

const baseEnv = () => ({ PATH: process.env.PATH, HOME: process.env.HOME });
function command(
  bin: string,
  args: string[],
  env: NodeJS.ProcessEnv = baseEnv(),
) {
  return execFileSync(bin, args, { env, stdio: ["ignore", "pipe", "ignore"] });
}
function changedPaths(from: string, to: string) {
  return command("git", [
    "diff",
    "--no-renames",
    "--name-only",
    "-z",
    from,
    to,
    "--",
  ])
    .toString()
    .split("\0")
    .filter(Boolean);
}
export function fingerprint(source: string) {
  return createHash("sha256")
    .update(command("git", ["show", `${source}:${path}`]))
    .digest("hex");
}
function read(file: string | undefined): unknown {
  check(file);
  return JSON.parse(readFileSync(file, "utf8"));
}
function operations(
  repository: string,
  key: string,
  summary: string,
): ReleaseOperations {
  const { target, siteUrl } = liveConvexTarget();
  const operator = createLivePromptOperator({
    deployKey: key,
    operatorId: "coach-jack-release",
  });
  const env = { ...baseEnv(), CONVEX_DEPLOY_KEY: key };
  return releaseOperations(repository, { target, siteUrl }, summary, {
    operator,
    async deployApp(sha) {
      command("npm", ["run", "deploy:live"], {
        ...env,
        COACH_JACK_RELEASE_SHA: sha,
      });
    },
    backfill: (args) =>
      JSON.parse(
        command(
          "node_modules/.bin/convex",
          [
            "run",
            "planDeclines:backfill",
            JSON.stringify(args),
            "--prod",
            "--typecheck=disable",
            "--codegen=disable",
          ],
          env,
        ).toString(),
      ),
  });
}

export function releaseOperations(
  repository: string,
  { target, siteUrl }: { target: string; siteUrl: string },
  summary: string,
  adapter: Pick<ReleaseOperations, "operator" | "deployApp"> & {
    backfill: Parameters<typeof runBackfill>[0];
  },
): ReleaseOperations {
  const api = githubDeploymentApi(repository);
  return {
    readPrior: () => readVerifiedRelease(api, target),
    readAttempt: () => readAppAttempt(api, target),
    saveAttempt: (attempt) => saveAppAttempt(api, attempt),
    summarizeBackfill(proof) {
      appendFileSync(
        summary,
        `Legacy declines [run ${proof.runId}, attempt ${proof.runAttempt}](https://github.com/${repository}/actions/runs/${proof.runId}/attempts/${proof.runAttempt})\n\n${JSON.stringify(proof)}\n`,
      );
    },
    summarizePromptFailure(incident) {
      appendFileSync(
        summary,
        `Prompt promotion failed\n\n${JSON.stringify(incident)}\n`,
      );
    },
    async getMainHead() {
      return command(
        "gh",
        [
          "api",
          `repos/${repository}/git/ref/heads/main`,
          "--jq",
          ".object.sha",
        ],
        githubEnvironment(),
      )
        .toString()
        .trim();
    },
    async changedPaths(from, to) {
      return changedPaths(from, to);
    },
    readAppCommit: () => readStaticRelease(siteUrl),
    operator: adapter.operator,
    deployApp: adapter.deployApp,
    async runRequiredBackfill() {
      return runBackfill(adapter.backfill);
    },
    verifyStatic: (appCommit) => verifyStaticRelease({ siteUrl, appCommit }),
    recordVerified: (receipt) => recordVerifiedRelease(api, receipt),
  };
}

export function releaseExpectation(
  runId: string,
  runAttempt: number,
  appCommit: string,
) {
  const requiredCases = JSON.parse(
    command("git", ["show", `${appCommit}:e2e/required-cases.json`]).toString(),
  );
  check(
    Array.isArray(requiredCases) &&
      requiredCases.every((x) => typeof x === "string" && x.trim()),
  );
  return {
    runId,
    runAttempt,
    appCommit,
    requiredCases,
    fingerprint: fingerprint(appCommit),
  };
}

export type EvidenceFiles = {
  hosted: unknown;
  prompt: unknown;
  prior: unknown;
  transition: unknown;
};
export type ReleaseExpectation = Pick<
  HostedEvidence,
  "runId" | "runAttempt" | "appCommit" | "fingerprint"
> & { requiredCases: readonly string[] };

export function validateReleaseEvidence(
  files: EvidenceFiles,
  expected: ReleaseExpectation,
  target: string,
  verifyApproval: typeof verifyPromptEvidence,
): ReleaseInput {
  const prior = receiptSchema.parse(files.prior);
  check(prior.target === target);
  const { appCommit } = expected;
  const candidate = verifyHostedEvidence(files.hosted, {
    ...expected,
    sourceCommit: appCommit,
  });
  const approval = verifyApproval(files.prompt, candidate);
  const transition =
    files.transition != null
      ? verifyHostedEvidence(files.transition, {
          ...expected,
          sourceCommit: prior.prompt.sourceCommit,
          fingerprint: prior.prompt.fingerprint,
        })
      : null;
  return { prior, approval, candidate, transition };
}
export function needsTransition(
  prior: VerifiedRelease | null,
  appCommit: string,
): boolean {
  return Boolean(
    prior &&
      prior.deployedAppCommit !== appCommit &&
      classifyRelease(changedPaths(prior.deployedAppCommit, appCommit)) ===
        "app" &&
      prior.prompt.fingerprint !== fingerprint(appCommit),
  );
}
async function main() {
  const { target } = liveConvexTarget();
  const key = process.env.CONVEX_DEPLOY_KEY;
  delete process.env.CONVEX_DEPLOY_KEY;
  const {
    GITHUB_SHA: appCommit,
    GITHUB_REPOSITORY: repository,
    GITHUB_RUN_ID: runId,
    GITHUB_STEP_SUMMARY: summary,
  } = process.env;
  const runAttempt = Number(process.env.GITHUB_RUN_ATTEMPT);
  const file = { type: "string" } as const;
  const { values } = parseArgs({
    options: {
      hosted: file,
      prompt: file,
      prior: file,
      transition: file,
      "verify-only": { type: "boolean" },
      snapshot: file,
    },
  });
  check(
    process.env.GITHUB_ACTIONS === "true" &&
      process.env.GITHUB_REF === "refs/heads/main" &&
      appCommit &&
      repository &&
      runId &&
      command("git", ["rev-parse", "HEAD"]).toString().trim() === appCommit &&
      !command("git", ["status", "--porcelain"]).length,
  );
  if (values.snapshot) {
    const prior = await readVerifiedRelease(
      githubDeploymentApi(repository),
      target,
    );
    if (prior)
      check(
        prior.prompt.fingerprint === fingerprint(prior.prompt.sourceCommit),
      );
    writeFileSync(values.snapshot, JSON.stringify(prior), { flag: "wx" });
    if (prior && needsTransition(prior, appCommit)) {
      check(process.env.GITHUB_OUTPUT);
      appendFileSync(
        process.env.GITHUB_OUTPUT,
        `source=${prior.prompt.sourceCommit}\nmodel=${prior.prompt.model}\n`,
      );
    }
    return;
  }
  const input = validateReleaseEvidence(
    {
      prior: read(values.prior),
      hosted: read(values.hosted),
      prompt: read(values.prompt),
      transition: values.transition ? read(values.transition) : null,
    },
    releaseExpectation(runId, runAttempt, appCommit),
    target,
    verifyPromptEvidence,
  );
  const { prior } = input;
  check(prior.prompt.fingerprint === fingerprint(prior.prompt.sourceCommit));
  planRelease(input, changedPaths(prior.deployedAppCommit, appCommit), target);
  if (values["verify-only"]) return;
  check(
    process.env.GITHUB_EVENT_NAME === "push" &&
      process.env.COACH_JACK_AUTOMATIC_PRODUCTION === "true" &&
      key &&
      process.env.GH_TOKEN &&
      summary,
  );
  await promoteRelease(input, operations(repository, key, summary), target);
}
if (import.meta.main)
  main().catch((error) => {
    console.error(
      error instanceof Error && error.message === "Release superseded"
        ? error.message
        : "Release validation or promotion failed. Inspect the verified baseline and live state before retrying.",
    );
    process.exitCode = 1;
  });
