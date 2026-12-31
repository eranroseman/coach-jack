// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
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
import {
  PromptPromotionError,
  type PromptOperator,
  type PromptRevision,
} from "./promote-prompt.mts";
import { promoteRelease, type ReleaseOperations } from "./promote-release.mts";
import { classifyRelease } from "./release-changes.mts";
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
      revision: {
        revisionId: prompt.revisionId,
        sourceCommit: old,
        fingerprint: prompt.fingerprint,
        byteLength: 123,
      },
      activationId: prompt.activationId,
      previousRevisionId: "before",
      reviewReference: "earlier",
    },
  };
  let green = prior;
  let latest: StoredAttempt | null = null;
  let staged: PromptRevision | undefined;
  const operator = {
    status: vi.fn<PromptOperator["status"]>(async () =>
      structuredClone({
        target: state.target,
        selection: state.selection,
        active: state.active,
      }),
    ),
    stage: vi.fn<PromptOperator["stage"]>(async (sourceCommit) => {
      staged = {
        target,
        revisionId: "next",
        sourceCommit,
        fingerprint: approval.fingerprint,
        byteLength: 123,
      };
      return staged;
    }),
    publish: vi.fn<PromptOperator["publish"]>(async (request) => {
      if (request.expect !== state.active.activationId)
        throw new Error("PROMPT_STATE_CHANGED");
      if (!staged || request.revisionId !== staged.revisionId)
        throw new Error("Unknown staged revision");
      state.active = {
        activationId: "activated",
        previousRevisionId: state.active.revision.revisionId,
        reviewReference: request.reviewReference,
        revision: { ...staged },
        selection: { model: request.model, providers: [...request.providers] },
      };
      return structuredClone({ target, ...state.active });
    }),
    verifyLive: vi.fn<PromptOperator["verifyLive"]>(async (id) => {
      expect(id).toBe(state.active.activationId);
      return {
        target,
        activationId: state.active.activationId,
        revisionId: state.active.revision.revisionId,
        fingerprint: state.active.revision.fingerprint,
      };
    }),
  } satisfies PromptOperator;
  const live = {
    operator,
    readAppCommit: async () => state.appCommit,
    readPrior: vi.fn<ReleaseOperations["readPrior"]>(async () => green),
    readAttempt: async () => latest,
    saveAttempt: vi.fn(async (attempt: AppAttempt) => {
      latest = { id: (latest?.id ?? 0) + 1, attempt };
      return latest;
    }),
    summarizeBackfill: vi.fn(),
    summarizePromptFailure: vi.fn(),
    assertReleaseCurrent: vi
      .fn<ReleaseOperations["assertReleaseCurrent"]>()
      .mockResolvedValue(undefined),
    changedPaths: async () => paths,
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
    recordVerified: vi.fn(async (receipt: VerifiedRelease) => {
      green = receipt;
    }),
  } satisfies ReleaseOperations;
  function untouched() {
    for (const fn of [
      live.saveAttempt,
      live.deployApp,
      live.runRequiredBackfill,
      live.operator.stage,
      live.operator.publish,
      live.recordVerified,
    ])
      expect(fn).not.toHaveBeenCalled();
  }
  return { live, state, untouched };
}
test("recovery requires a verified baseline", async () => {
  const { live, untouched } = fixture();
  live.readPrior.mockResolvedValueOnce(null);
  await expect(promoteRelease(input, live, target)).rejects.toThrow(
    "Missing verified baseline",
  );
  untouched();
});

test("recovery checks the head again after deployment", async () => {
  const { live, state } = fixture();
  live.verifyStatic.mockImplementationOnce(async () => {
    state.active.activationId = "other";
  });
  await expect(promoteRelease(input, live, target)).rejects.toThrow(
    "PROMPT_STATE_CHANGED",
  );
  expect(live.operator.stage).not.toHaveBeenCalled();
  expect(live.operator.publish).not.toHaveBeenCalled();
  expect(live.recordVerified).not.toHaveBeenCalled();
});

test("recovery rejects a changed head after verification", async () => {
  const { live, state } = fixture();
  const verify = live.operator.verifyLive.getMockImplementation()!;
  live.operator.verifyLive.mockImplementationOnce(async (id) => {
    const checked = await verify(id);
    state.active.activationId = "other";
    return checked;
  });
  await expect(promoteRelease(input, live, target)).rejects.toThrow();
  expect(live.operator.verifyLive).toHaveBeenCalledWith("activated");
  expect(live.recordVerified).not.toHaveBeenCalled();
});

test("recovery rechecks a published activation with fresh evidence", async () => {
  const { live } = fixture();
  live.operator.verifyLive.mockRejectedValueOnce(new Error("fixture failure"));
  await expect(promoteRelease(input, live, target)).rejects.toThrow(
    "PROMPT_LIVE_VERIFICATION_FAILED",
  );
  expect(await live.readPrior()).toEqual(prior);
  expect(live.recordVerified).not.toHaveBeenCalled();
  const rerun = {
    ...input,
    candidate: { ...candidate, runAttempt: 3 },
    approval: { ...approval, runAttempt: 3, reviewReference: "gh-run-12-3" },
  };
  await expect(promoteRelease(rerun, live, target)).rejects.toThrow(
    "transition",
  );
  const receipt = await promoteRelease(
    { ...rerun, transition: { ...transition, runAttempt: 3 } },
    live,
    target,
  );
  expect(live.deployApp).toHaveBeenCalledTimes(1);
  expect(live.operator.publish).toHaveBeenCalledTimes(1);
  expect(live.operator.verifyLive.mock.calls).toEqual([
    ["activated"],
    ["activated"],
  ]);
  expect(live.summarizePromptFailure.mock.calls).toEqual([
    [
      {
        reason: "PROMPT_LIVE_VERIFICATION_FAILED",
        previousActivationId: "activation",
        previousRevisionId: "revision",
        observedActivationId: "activated",
        observedRevisionId: "next",
      },
    ],
  ]);
  expect(receipt).toMatchObject({
    runAttempt: 3,
    prompt: { activationId: "activated" },
    previous: { prompt },
  });
  expect(live.recordVerified.mock.calls).toEqual([[receipt]]);
});

test("a superseded queued release writes nothing", async () => {
  const { live, untouched } = fixture();
  live.assertReleaseCurrent.mockRejectedValue(new Error("Release superseded"));
  await expect(promoteRelease(input, live, target)).rejects.toThrow(
    "Release superseded",
  );
  untouched();
});
test("a prompt-only release retains the deployed app SHA", async () => {
  const { live } = fixture([
    "prompts/coach-system.md",
    "docs/operations/publish-and-roll-back-coaching-prompts.md",
    "GLOSSARY.md",
  ]);
  expect(
    await promoteRelease({ ...input, transition: null }, live, target),
  ).toMatchObject({
    testedAppCommit: appCommit,
    deployedAppCommit: old,
    prompt: { sourceCommit: appCommit },
  });
  expect(live.deployApp).not.toHaveBeenCalled();
  expect(live.runRequiredBackfill).not.toHaveBeenCalled();
});
test.each([
  [[], "none"],
  [["README.md", "docs/superpowers/plans/plan.md"], "none"],
  [["prompts/coach-system.md", "docs/architecture.md"], "prompt"],
  [["prompts/coach-system.md", "other"], "app"],
  [["docs/architecture.md", ".github/workflows/release.yml"], "app"],
  [["docs/example.json"], "app"],
  [["prompts/other.md"], "app"],
] as const)("classifies %j as %s", (paths, kind) => {
  expect(classifyRelease(paths)).toBe(kind);
});
test("the release gate skips documentation and keeps the queued candidate current until a release change", () => {
  const directory = mkdtempSync(join(tmpdir(), "release-changes-"));
  try {
    const options = { cwd: directory, encoding: "utf8" as const };
    function git(...args: string[]) {
      return execFileSync("git", args, options).trim();
    }
    function commit(file: string, contents: string) {
      writeFileSync(join(directory, file), contents);
      git("add", file);
      git("commit", "--quiet", "-m", contents);
      return git("rev-parse", "HEAD");
    }
    function release(...args: string[]) {
      return spawnSync(
        process.execPath,
        [resolve("scripts/release-changes.mts"), ...args],
        options,
      );
    }
    git("init", "--quiet", "--initial-branch=main");
    git("config", "user.email", "fixture@example.invalid");
    git("config", "user.name", "Fixture");
    git("remote", "add", "origin", directory);
    const base = commit("app", "baseline");
    const candidate = commit("app", "new application");
    const docs = commit("README.md", "new documentation");
    expect(release("classify", candidate, docs)).toMatchObject({
      status: 0,
      stdout: "none\n",
    });
    expect(release("classify", base, docs)).toMatchObject({
      status: 0,
      stdout: "app\n",
    });
    expect(release("verify-current", candidate).status).toBe(0);
    mkdirSync(join(directory, "prompts"));
    const prompt = commit("prompts/coach-system.md", "new prompt");
    expect(release("classify", docs, prompt)).toMatchObject({
      status: 0,
      stdout: "prompt\n",
    });
    expect(release("verify-current", candidate)).toMatchObject({
      status: 1,
      stderr: "Release superseded\n",
    });
    git("reset", "--quiet", "--hard", base);
    commit("app", "new application");
    git("commit", "--amend", "--quiet", "-m", "rewritten application commit");
    commit("README.md", "amended documentation");
    expect(release("verify-current", candidate)).toMatchObject({
      status: 1,
      stderr: "Release superseded\n",
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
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
      target,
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
      promoteRelease({ ...input, transition: value }, live, target),
    ).rejects.toThrow();
  state.active.activationId = "drift";
  await expect(promoteRelease(input, live, target)).rejects.toThrow();
  untouched();
});
test("failed postcheck or receipt write preserves the last green and reconciles on retry", async () => {
  const { live } = fixture();
  live.verifyStatic.mockRejectedValueOnce(new Error("static"));
  await expect(promoteRelease(input, live, target)).rejects.toThrow("static");
  expect(live.recordVerified).not.toHaveBeenCalled();
  live.recordVerified.mockRejectedValueOnce(new Error("lost"));
  await expect(promoteRelease(input, live, target)).rejects.toThrow("lost");
  expect(await live.readPrior()).toEqual(prior);
  const receipt = await promoteRelease(input, live, target);
  expect(await promoteRelease(input, live, target)).toEqual(receipt);
  expect(
    await promoteRelease(
      { ...input, prior: receipt, transition: null },
      live,
      target,
    ),
  ).toEqual(receipt);
  expect(live.deployApp).toHaveBeenCalledTimes(1);
  expect(live.operator.publish).toHaveBeenCalledTimes(1);
  expect(live.operator.verifyLive.mock.calls).toEqual([
    ["activated"],
    ["activated"],
    ["activated"],
    ["activated"],
  ]);
  expect(live.recordVerified).toHaveBeenCalledTimes(2);
});
test("only an attributable activation from this run can resume", async () => {
  for (const reviewReference of ["gh-run-12-1", "gh-run-12-3", "gh-run-1-2"]) {
    const { live, state } = fixture();
    live.recordVerified.mockRejectedValueOnce(new Error("lost"));
    await expect(promoteRelease(input, live, target)).rejects.toThrow("lost");
    state.active.reviewReference = reviewReference;
    if (reviewReference === "gh-run-12-1")
      await promoteRelease(input, live, target);
    else await expect(promoteRelease(input, live, target)).rejects.toThrow();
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
      live.readPrior.mockResolvedValue({ ...prior, runId: "99" });
    if (field === "marker") state.appCommit = "c".repeat(40);
    if (field === "source") state.active.revision.sourceCommit = appCommit;
    if (field === "selection")
      state.selection = { model: "drift", providers: ["azure"] };
    await expect(promoteRelease(input, live, target)).rejects.toThrow();
    untouched();
  }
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
    live.operator.stage.mockRejectedValueOnce(error);

    await expect(promoteRelease(input, live, target)).rejects.toBe(error);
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
  live.readPrior.mockResolvedValue(baseline);
  expect(
    (await promoteRelease({ ...input, prior: baseline }, live, target))
      .backfill,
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
  await expect(promoteRelease(input, live, target)).rejects.toThrow(
    "upload interrupted",
  );
  expect(state.appCommit).toBe(old);
  expect((await live.readAttempt())?.attempt).toMatchObject({
    prior,
    appCommit,
  });
  const other = "c".repeat(40);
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
        target,
      ),
    ).rejects.toThrow("Unresolved");
  }
  expect(live.deployApp).toHaveBeenCalledTimes(1);
  expect(live.saveAttempt).toHaveBeenCalledTimes(1);
  expect(live.operator.stage).not.toHaveBeenCalled();
  expect(live.operator.publish).not.toHaveBeenCalled();
  expect(live.recordVerified).not.toHaveBeenCalled();
  live.changedPaths = async () => ["app"];
  const result = await promoteRelease(input, live, target);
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
  live.operator.verifyLive.mockRejectedValueOnce(new Error("smoke"));
  await expect(promoteRelease(input, live, target)).rejects.toThrow(
    "PROMPT_LIVE_VERIFICATION_FAILED",
  );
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
    target,
  );
  expect(receipt.backfill).toEqual(proof);
  expect(live.runRequiredBackfill).toHaveBeenCalledTimes(1);
});

test("the release core refuses a receipt from a different target", async () => {
  const { live, untouched } = fixture();
  await expect(
    promoteRelease(input, live, "fictional-otter-123"),
  ).rejects.toThrow();
  untouched();
});
