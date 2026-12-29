// @vitest-environment node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, vi } from "vitest";
import { liveConvexTarget } from "./convex-target.mjs";
import { runBackfill } from "./hosted-backfill.mts";
import type { HostedEvidence } from "./hosted-release-evidence.mts";
import { PromptPromotionError } from "./promote-prompt.mts";
import {
  classifyRelease,
  promoteRelease,
  type ReleaseOperations,
} from "./promote-release.mts";
import type {
  AppAttempt,
  StoredAttempt,
  VerifiedRelease,
} from "./release-receipt.mts";

const appCommit = "a".repeat(40),
  old = "b".repeat(40);
const { target } = liveConvexTarget();
const selection = { model: "model", providers: ["azure"] };
const prompt = {
  ...selection,
  revisionId: "revision",
  activationId: "activation",
  sourceCommit: old,
  fingerprint: "1".repeat(64),
};
const prior: VerifiedRelease = {
  version: 1,
  runId: "11",
  runAttempt: 1,
  testedAppCommit: old,
  deployedAppCommit: old,
  target,
  prompt,
  previous: null,
};
const approval = {
  ...selection,
  appCommit,
  sourceCommit: appCommit,
  fingerprint: "2".repeat(64),
  runId: "12",
  runAttempt: 2,
  reviewReference: "gh-run-12-2",
};
const candidate = {
  ...approval,
  deployment: "first",
} as unknown as HostedEvidence;
const transition = {
  ...candidate,
  sourceCommit: old,
  fingerprint: prompt.fingerprint,
  deployment: "second",
};
const input = { prior, candidate, transition, approval };
function fixture(paths = ["app", "prompts/coach-system.md"]) {
  const state = {
    appCommit: old,
    target,
    selection,
    active: {
      selection,
      revision: { ...prompt, byteLength: 123 },
      activationId: prompt.activationId,
      previousRevisionId: "before",
      reviewReference: "earlier",
    },
  };
  let green = prior;
  let latest: StoredAttempt | null = null;
  const live = {
    readPrior: async () => green,
    readAttempt: async () => latest,
    saveAttempt: vi.fn(async (attempt: AppAttempt) => {
      latest = { id: (latest?.id ?? 0) + 1, attempt };
      return latest;
    }),
    summarizeBackfill: vi.fn(),
    summarizePromptFailure: vi.fn(),
    getMainHead: vi.fn(async () => appCommit),
    changedPaths: async () => paths,
    readObserved: async () => structuredClone(state),
    deployApp: vi.fn(async (sha: string) => {
      state.appCommit = sha;
    }),
    runRequiredBackfill: vi.fn<ReleaseOperations["runRequiredBackfill"]>(
      async () => {
        const empty = { pages: 1, eligible: 0, inserted: 0 as const };
        return {
          dryRun: empty,
          apply: empty,
          replay: { ...empty, eligible: 0 as const },
        };
      },
    ),
    verifyStatic: vi.fn(async (sha: string) => {
      expect(state.appCommit).toBe(sha);
    }),
    promotePrompt: vi.fn(
      async ({
        approval,
        expectedActivationId,
        previousActivationId,
        previousRevisionId,
      }: Parameters<ReleaseOperations["promotePrompt"]>[0]) => {
        expect(expectedActivationId).toBe(state.active.activationId);
        if (state.active.revision.fingerprint !== approval.fingerprint) {
          state.active = {
            ...state.active,
            activationId: "activated",
            revision: {
              ...state.active.revision,
              ...approval,
              providers: [...approval.providers],
              revisionId: "next",
            },
            previousRevisionId: prompt.revisionId,
            reviewReference: approval.reviewReference,
          };
        }
        return {
          target,
          activationId: state.active.activationId,
          revisionId: state.active.revision.revisionId,
          fingerprint: state.active.revision.fingerprint,
          selection,
          previousActivationId,
          previousRevisionId,
        };
      },
    ),
    recordVerified: vi.fn(async (receipt: VerifiedRelease) => {
      green = receipt;
    }),
  } satisfies ReleaseOperations;
  function untouched() {
    for (const fn of [
      live.saveAttempt,
      live.deployApp,
      live.runRequiredBackfill,
      live.promotePrompt,
      live.recordVerified,
    ])
      expect(fn).not.toHaveBeenCalled();
  }
  return { live, state, untouched };
}
test("a superseded queued release writes nothing", async () => {
  const { live, untouched } = fixture();
  live.getMainHead.mockResolvedValue("d".repeat(40));
  await expect(promoteRelease(input, live)).rejects.toThrow(
    "Release superseded",
  );
  untouched();
});
test("a prompt-only release retains the deployed app SHA", async () => {
  const { live } = fixture(["prompts/coach-system.md"]);
  expect(classifyRelease([])).toEqual("app");
  expect(classifyRelease(["prompts/coach-system.md", "other"])).toEqual("app");
  expect(
    await promoteRelease({ ...input, transition: null }, live),
  ).toMatchObject({
    testedAppCommit: appCommit,
    deployedAppCommit: old,
    prompt: { sourceCommit: appCommit },
  });
  expect(live.deployApp).not.toHaveBeenCalled();
  expect(live.runRequiredBackfill).not.toHaveBeenCalled();
});
test("app-only release retains actual prior prompt provenance", async () => {
  const { live } = fixture(["app"]);
  const fingerprint = prompt.fingerprint;
  expect(
    await promoteRelease(
      {
        ...input,
        candidate: { ...candidate, fingerprint },
        approval: { ...approval, fingerprint },
        transition: null,
      },
      live,
    ),
  ).toMatchObject({ deployedAppCommit: appCommit, prompt });
});
test("mixed release refuses missing compatibility evidence or changed live activation", async () => {
  const { live, state, untouched } = fixture();
  for (const value of [
    null,
    { ...transition, deployment: candidate.deployment },
    { ...transition, model: "other" },
    { ...transition, runAttempt: 1 },
  ])
    await expect(
      promoteRelease({ ...input, transition: value }, live),
    ).rejects.toThrow();
  state.active.activationId = "drift";
  await expect(promoteRelease(input, live)).rejects.toThrow();
  untouched();
});
test("failed postcheck or receipt write preserves the last green and reconciles on retry", async () => {
  const { live } = fixture();
  live.verifyStatic.mockRejectedValueOnce(new Error("static"));
  await expect(promoteRelease(input, live)).rejects.toThrow("static");
  expect(live.recordVerified).not.toHaveBeenCalled();
  live.recordVerified.mockRejectedValueOnce(new Error("lost"));
  await expect(promoteRelease(input, live)).rejects.toThrow("lost");
  expect(await live.readPrior()).toEqual(prior);
  const receipt = await promoteRelease(input, live);
  expect(await promoteRelease(input, live)).toEqual(receipt);
  expect(
    await promoteRelease({ ...input, prior: receipt, transition: null }, live),
  ).toEqual(receipt);
  expect(live.deployApp).toHaveBeenCalledTimes(1);
  expect(
    live.promotePrompt.mock.calls.map(([args]) => args.expectedActivationId),
  ).toEqual(["activation", "activated", "activated", "activated"]);
  expect(live.recordVerified).toHaveBeenCalledTimes(2);
});
test("only an attributable activation from this run can resume", async () => {
  for (const reviewReference of ["gh-run-12-1", "gh-run-12-3", "gh-run-1-2"]) {
    const { live, state } = fixture();
    live.recordVerified.mockRejectedValueOnce(new Error("lost"));
    await expect(promoteRelease(input, live)).rejects.toThrow("lost");
    state.active.reviewReference = reviewReference;
    if (reviewReference === "gh-run-12-1") await promoteRelease(input, live);
    else await expect(promoteRelease(input, live)).rejects.toThrow();
    expect(live.deployApp).toHaveBeenCalledTimes(1);
  }
});
test("paged migration tolerates duplicate dry candidates and rejects replay writes", () => {
  const invoke = () => ({
    isDone: true,
    continueCursor: "",
    eligible: 1,
    inserted: 1,
  });
  expect(() =>
    runBackfill(({ dryRun }) =>
      dryRun ? { ...invoke(), eligible: 2, inserted: 0 } : invoke(),
    ),
  ).toThrow("replay");
});

test("changed baseline, marker, source or configured selection prevent all writes", async () => {
  for (const field of ["receipt", "marker", "source", "selection"]) {
    const { live, state, untouched } = fixture();
    if (field === "receipt")
      live.readPrior = async () => ({ ...prior, runId: "99" });
    if (field === "marker") state.appCommit = "c".repeat(40);
    if (field === "source") state.active.revision.sourceCommit = appCommit;
    if (field === "selection")
      state.selection = { model: "drift", providers: ["azure"] };
    await expect(promoteRelease(input, live)).rejects.toThrow();
    untouched();
  }
});

test("failed synthetic check after publication requires fresh evidence and retains actual activation", async () => {
  const { live, state } = fixture();
  const publish = live.promotePrompt.getMockImplementation();
  live.promotePrompt.mockImplementationOnce(async (submission) => {
    await publish?.(submission);
    throw new Error("synthetic");
  });
  await expect(promoteRelease(input, live)).rejects.toThrow("synthetic");
  expect(live.recordVerified).not.toHaveBeenCalled();
  expect(state.active.activationId).toBe("activated");
  const newAttempt = { runAttempt: 3 };
  const rerun = {
    ...input,
    candidate: { ...candidate, ...newAttempt },
    approval: { ...approval, ...newAttempt, reviewReference: "gh-run-12-3" },
  };
  await expect(promoteRelease(rerun, live)).rejects.toThrow("transition");
  const receipt = await promoteRelease(
    { ...rerun, transition: { ...transition, ...newAttempt } },
    live,
  );
  expect(receipt).toMatchObject({
    runAttempt: 3,
    prompt: { activationId: "activated" },
    previous: { prompt },
  });
  expect(live.deployApp).toHaveBeenCalledTimes(1);
  expect(live.promotePrompt.mock.calls[1][0].expectedActivationId).toBe(
    "activated",
  );
});

test.each([
  "PROMPT_LIVE_VERIFICATION_FAILED",
  "PROMPT_PUBLISH_MISMATCH",
] as const)(
  "records only redacted prompt incident evidence for %s and fails promotion",
  async (reason) => {
    const { live, state } = fixture();
    const ids = {
      previousActivationId: prompt.activationId,
      previousRevisionId: prompt.revisionId,
    };
    const error = new PromptPromotionError(reason, ids, {
      ...state.active,
      activationId: "observed-activation",
      revision: { ...state.active.revision, revisionId: "observed-revision" },
    });
    const privateContent = "fictional private coaching request";
    error.message = privateContent;
    error.cause = { stderr: privateContent };
    live.promotePrompt.mockRejectedValueOnce(error);

    await expect(promoteRelease(input, live)).rejects.toBe(error);
    expect(live.summarizePromptFailure.mock.calls).toEqual([
      [
        {
          reason,
          ...ids,
          observedActivationId: "observed-activation",
          observedRevisionId: "observed-revision",
        },
      ],
    ]);
    expect(live.recordVerified).not.toHaveBeenCalled();
    expect(await live.readPrior()).toEqual(prior);
  },
);

test("a completed migration carries forward without another scan", async () => {
  const { live } = fixture();
  const empty = { pages: 1, eligible: 0 as const, inserted: 0 as const };
  const backfill = {
    runId: "8",
    runAttempt: 1,
    dryRun: { ...empty, eligible: 2 },
    apply: { pages: 1, eligible: 1, inserted: 1 },
    replay: empty,
  };
  const baseline = { ...prior, backfill };
  live.readPrior = async () => baseline;
  expect(
    (await promoteRelease({ ...input, prior: baseline }, live)).backfill,
  ).toEqual(backfill);
  expect(live.runRequiredBackfill).not.toHaveBeenCalled();
});

test("snapshot CLI selects the prior prompt without handing Convex credentials to GitHub", () => {
  const directory = mkdtempSync(join(tmpdir(), "release-snapshot-"));
  try {
    const options = { cwd: directory, encoding: "utf8" as const };
    function git(...args: string[]) {
      return execFileSync("git", args, options).trim();
    }
    git("init", "--quiet");
    git("config", "user.email", "fixture@example.invalid");
    git("config", "user.name", "Fixture");
    mkdirSync(join(directory, "prompts"));
    const source = join(directory, "prompts/coach-system.md");
    writeFileSync(source, "original");
    git("add", "prompts");
    git("commit", "--quiet", "-m", "baseline");
    const baseline = git("rev-parse", "HEAD");
    const receipt = {
      ...prior,
      testedAppCommit: baseline,
      deployedAppCommit: baseline,
      prompt: {
        ...prompt,
        sourceCommit: baseline,
        fingerprint: createHash("sha256").update("original").digest("hex"),
      },
    };
    const deployment = {
      id: 1,
      sha: baseline,
      ref: baseline,
      environment: "production-verified",
      task: "coach-jack-release",
      payload: receipt,
    };
    writeFileSync(
      join(directory, "gh"),
      `#!/bin/sh
test "$GH_TOKEN" = fixture && test -z "$CONVEX_DEPLOY_KEY" && test -z "$PRIVATE_FIXTURE" || exit 1
case "$*" in
  *statuses*) echo '[{"id":1,"environment":"production-verified","state":"success"}]' ;;
  *'&page=1') echo '[${JSON.stringify(deployment)}]' ;;
  *) echo '[]' ;;
esac
`,
      { mode: 0o700 },
    );
    writeFileSync(join(directory, "app"), "fixture");
    git("add", "app", "gh");
    git("commit", "--quiet", "-m", "candidate");
    writeFileSync(source, "changed");
    git("commit", "-am", "prompt", "--quiet");
    const output = join(directory, ".git/output");
    const snapshot = join(directory, ".git/prior.json");
    execFileSync(
      process.execPath,
      [resolve("scripts/promote-release.mts"), "--snapshot", snapshot],
      {
        ...options,
        env: {
          PATH: `${directory}:${process.env.PATH}`,
          HOME: directory,
          GITHUB_ACTIONS: "true",
          GITHUB_REF: "refs/heads/main",
          GITHUB_SHA: git("rev-parse", "HEAD"),
          GITHUB_REPOSITORY: "fixture/repo",
          GITHUB_RUN_ID: "12",
          GITHUB_RUN_ATTEMPT: "2",
          GITHUB_OUTPUT: output,
          GH_TOKEN: "fixture",
          CONVEX_DEPLOY_KEY: "private",
          PRIVATE_FIXTURE: "fixture",
        },
      },
    );
    expect(JSON.parse(readFileSync(snapshot, "utf8"))).toEqual(receipt);
    expect(readFileSync(output, "utf8")).toBe(
      `source=${baseline}\nmodel=${selection.model}\n`,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("interrupted backend deployment with old marker blocks every other app and prompt-only SHA", async () => {
  const { live, state } = fixture();
  live.deployApp.mockRejectedValueOnce(new Error("upload interrupted"));
  await expect(promoteRelease(input, live)).rejects.toThrow(
    "upload interrupted",
  );
  expect(state.appCommit).toBe(old);
  expect((await live.readAttempt())?.attempt).toMatchObject({
    prior,
    appCommit,
  });
  const other = "c".repeat(40);
  live.getMainHead.mockResolvedValue(other);
  for (const mixed of [true, false]) {
    live.changedPaths = async () =>
      mixed ? ["app"] : ["prompts/coach-system.md"];
    const identity = { appCommit: other, sourceCommit: other, runId: "15" };
    await expect(
      promoteRelease(
        {
          prior,
          candidate: { ...candidate, ...identity },
          approval: {
            ...approval,
            ...identity,
            reviewReference: "gh-run-15-2",
          },
          transition: mixed
            ? { ...transition, appCommit: other, runId: "15" }
            : null,
        },
        live,
      ),
    ).rejects.toThrow("Unresolved");
  }
  expect(live.deployApp).toHaveBeenCalledTimes(1);
  expect(live.saveAttempt).toHaveBeenCalledTimes(1);
  expect(live.promotePrompt).not.toHaveBeenCalled();
  expect(live.recordVerified).not.toHaveBeenCalled();
  live.getMainHead.mockResolvedValue(appCommit);
  live.changedPaths = async () => ["app"];
  const result = await promoteRelease(input, live);
  expect(live.deployApp).toHaveBeenCalledTimes(2);
  expect(result.resolvedAppAttemptId).toBe((await live.readAttempt())?.id);
});

test("migration proof survives a failed prompt smoke and a fresh attempt", async () => {
  const { live } = fixture();
  live.runRequiredBackfill.mockResolvedValueOnce({
    dryRun: { pages: 1, eligible: 2, inserted: 0 },
    apply: { pages: 1, eligible: 1, inserted: 1 },
    replay: { pages: 1, eligible: 0, inserted: 0 },
  });
  live.promotePrompt.mockRejectedValueOnce(new Error("smoke"));
  await expect(promoteRelease(input, live)).rejects.toThrow("smoke");
  const proof = (await live.readAttempt())?.attempt.backfill;
  expect(proof).toMatchObject({ runAttempt: 2, apply: { inserted: 1 } });
  expect(live.summarizeBackfill).toHaveBeenCalledWith(proof);
  expect(await live.readPrior()).toEqual(prior);
  const receipt = await promoteRelease(
    {
      prior,
      candidate: { ...candidate, runAttempt: 3 },
      approval: { ...approval, runAttempt: 3, reviewReference: "gh-run-12-3" },
      transition: { ...transition, runAttempt: 3 },
    },
    live,
  );
  expect(receipt.backfill).toEqual(proof);
  expect(live.runRequiredBackfill).toHaveBeenCalledTimes(1);
});
