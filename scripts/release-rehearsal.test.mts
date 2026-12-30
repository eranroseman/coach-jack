// @vitest-environment node
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, vi } from "vitest";
import { liveConvexTarget } from "./convex-target.mjs";
import type { HostedEvidence } from "./hosted-release-evidence.mts";
import type { PromptStatus } from "./promote-prompt.mts";
import type { ReleaseOperations } from "./promote-release.mts";
import {
  confirmVerifiedRelease,
  type StoredAttempt,
  type VerifiedRelease,
} from "./release-receipt.mts";
import { verifyPromptEvidence } from "./verify-prompt-evidence.mts";
import {
  bootstrap,
  createRehearsalAdapter,
  fixturePromptEvidence,
  rehearseRelease,
  rehearsalBinding,
  trustedCheckout,
  rollback,
  validateRehearsalEvidence,
} from "./release-rehearsal.mts";

const repository = "fictional/rehearsal";
const target = "fictional-otter-123";
const fixtureBinding = {
  repository,
  allowedRepository: repository,
  target,
  deployKey: `dev:${target}|fixture`,
};
const binding = rehearsalBinding(fixtureBinding);
const old = "a".repeat(40);
const appCommit = "b".repeat(40);
const selection = { model: "fixture/coach", providers: ["azure"] };
const expected = {
  runId: "12",
  runAttempt: 1,
  appCommit,
  fingerprint: "c".repeat(64),
  requiredCases: ["login"],
};
const prior: VerifiedRelease = {
  version: 1,
  runId: "11",
  runAttempt: 1,
  testedAppCommit: old,
  deployedAppCommit: old,
  target,
  previous: null,
  prompt: {
    ...selection,
    activationId: "baseline",
    revisionId: "original",
    sourceCommit: old,
    fingerprint: "d".repeat(64),
  },
};
function files(runAttempt = 1) {
  const hosted: HostedEvidence = {
    runId: expected.runId,
    runAttempt,
    appCommit,
    fingerprint: expected.fingerprint,
    sourceCommit: appCommit,
    ...selection,
    version: 1,
    deployment: "candidate",
    activationId: "hosted",
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: "2026-01-01T00:00:01.000Z",
    cases: [{ id: "login", status: "passed", durationMs: 1 }],
    visibility: "passed",
    backfill: {
      dryRun: { pages: 1, eligible: 1, inserted: 0 },
      apply: { pages: 1, eligible: 1, inserted: 1 },
      replay: { pages: 1, eligible: 0, inserted: 0 },
    },
  };
  const transition = {
    ...hosted,
    deployment: "transition",
    sourceCommit: old,
    fingerprint: prior.prompt.fingerprint,
  };
  return { hosted, prompt: fixturePromptEvidence(hosted), prior, transition };
}
function input(attempt = 1) {
  return validateRehearsalEvidence(
    files(attempt),
    { ...expected, runAttempt: attempt },
    binding,
  );
}
function fixture(baseline: VerifiedRelease | null = prior) {
  const writes: string[] = [];
  let green = baseline;
  let marker = old;
  let attempt: StoredAttempt | null = null;
  const original = {
    revisionId: "original",
    sourceCommit: old,
    fingerprint: prior.prompt.fingerprint,
    byteLength: 1,
  };
  let active: PromptStatus["active"] = baseline && {
    activationId: "baseline",
    previousRevisionId: null,
    selection,
    revision: original,
    reviewReference: null,
  };
  const revision = {
    revisionId: "next",
    sourceCommit: appCommit,
    fingerprint: expected.fingerprint,
    byteLength: 1,
  };
  const operations: ReleaseOperations = {
    readPrior: async () => green,
    readAppCommit: async () => marker,
    readAttempt: async () => attempt,
    async saveAttempt(value) {
      writes.push("attempt");
      attempt = { id: (attempt?.id ?? 0) + 1, attempt: value };
      return attempt;
    },
    getMainHead: async () => appCommit,
    changedPaths: async () => ["app", "prompts/coach-system.md"],
    async deployApp(commit) {
      writes.push("deploy");
      marker = commit;
    },
    async verifyStatic(commit) {
      expect(marker).toBe(commit);
    },
    async runRequiredBackfill() {
      writes.push("migration");
      return {
        dryRun: { pages: 1, eligible: 1, inserted: 0 },
        apply: { pages: 1, eligible: 1, inserted: 1 },
        replay: { pages: 1, eligible: 0, inserted: 0 },
      };
    },
    summarizeBackfill: vi.fn(),
    summarizePromptFailure: vi.fn(),
    operator: {
      status: async () => ({ target, selection, active }),
      async stage(source) {
        expect(source).toEqual(appCommit);
        writes.push("stage");
        return { target, ...revision };
      },
      async publish(request) {
        expect(request.expect).toBe(active?.activationId ?? null);
        writes.push("publish");
        active = {
          activationId: "candidate",
          previousRevisionId: active?.revision.revisionId ?? null,
          selection,
          revision,
          reviewReference: request.reviewReference,
        };
        return { target, ...active };
      },
      async verifyLive(id) {
        expect(id).toBe(active?.activationId);
        return {
          target,
          activationId: id,
          revisionId: active!.revision.revisionId,
          fingerprint: active!.revision.fingerprint,
        };
      },
    },
    async recordVerified(receipt) {
      writes.push("receipt");
      green = receipt;
    },
  };
  const restore = async (request: {
    expect: string;
    revisionId: string;
    reuseApproval: string;
  }) => {
    expect(request).toMatchObject({
      expect: "candidate",
      revisionId: "original",
      reuseApproval: "baseline",
    });
    writes.push("rollback");
    active = {
      activationId: "restored",
      previousRevisionId: "next",
      revision: original,
      selection,
      reviewReference: null,
    };
    return { target, ...active };
  };
  return { writes, operations, restore };
}

test("rehearsal requires an isolated repository and scoped development target", () => {
  expect(binding).toEqual({
    repository,
    target,
    cloudUrl: `https://${target}.convex.cloud`,
    siteUrl: `https://${target}.convex.site`,
  });
  const live = liveConvexTarget().target;
  for (const change of [
    { repository: "eranroseman/coach-jack" },
    {
      repository: "EranRoseman/Coach-Jack",
      allowedRepository: "EranRoseman/Coach-Jack",
    },
    { allowedRepository: "other/repo" },
    { target: live, deployKey: `dev:${live}|fixture` },
    { deployKey: "dev:another-target-999|fixture" },
    { deployKey: `prod:${target}|fixture` },
  ])
    expect(() => rehearsalBinding({ ...fixtureBinding, ...change })).toThrow();
});

test("the adapter confirms both hosting URLs before deploying either component", async () => {
  const writes: string[][] = [];
  let urls = binding;
  const adapter = () =>
    createRehearsalAdapter(fixtureBinding, (bin, args, env) => {
      if (bin === "git") return args[0] === "status" ? "" : appCommit;
      expect(env.CONVEX_DEPLOY_KEY).toBe(fixtureBinding.deployKey);
      expect(env.GH_TOKEN).toBeUndefined();
      if (args.includes("lib:getUrls")) return JSON.stringify(urls);
      expect(env.COACH_JACK_RELEASE_SHA).toBe(appCommit);
      writes.push([bin, ...args]);
      return "";
    });
  for (const field of ["siteUrl", "cloudUrl"] as const) {
    urls = { ...binding, [field]: liveConvexTarget()[field] };
    expect(adapter).toThrow();
    expect(writes).toEqual([]);
  }
  urls = binding;
  await adapter().deployApp(appCommit);
  expect(writes).toEqual([
    [
      "node_modules/.bin/convex",
      "dev",
      "--once",
      "--typecheck",
      "enable",
      "--tail-logs",
      "disable",
    ],
    [
      "npx",
      "@convex-dev/static-hosting",
      "upload",
      "--build",
      "--component",
      "staticHosting",
    ],
  ]);
});

test("wrong evidence performs zero writes", async () => {
  const { writes, operations } = fixture();
  const { hosted, prompt, transition } = files();
  expect(() => verifyPromptEvidence(prompt, hosted)).toThrow();
  for (const invalid of [
    { hosted: { ...hosted, runAttempt: 2 } },
    { hosted: { ...hosted, cases: [] } },
    { prompt: { ...prompt, cases: prompt.cases.slice(1) } },
    {
      prompt: {
        ...prompt,
        cases: prompt.cases.map((row) => ({ ...row, criteria: [] })),
      },
    },
    { transition: { ...transition, runAttempt: 2 } },
    { prior: { ...prior, target: liveConvexTarget().target } },
  ])
    expect(() =>
      validateRehearsalEvidence({ ...files(), ...invalid }, expected, binding),
    ).toThrow();
  for (const invalid of [
    null,
    { ...transition, deployment: target },
    { ...transition, deployment: hosted.deployment },
  ]) {
    await expect(
      rehearseRelease(
        binding,
        { ...input(), transition: invalid },
        operations,
        "none",
      ),
    ).rejects.toThrow("Missing or invalid transition evidence");
  }
  operations.getMainHead = async () => old;
  await expect(
    rehearseRelease(binding, input(), operations, "none"),
  ).rejects.toThrow("superseded");
  expect(writes).toEqual([]);
});

test("postcheck failure and lost receipt response preserve the last verified baseline", async () => {
  const { writes, operations } = fixture();
  await expect(
    rehearseRelease(binding, input(), operations, "postcheck"),
  ).rejects.toThrow("postcheck");
  expect(writes).toEqual(["attempt", "deploy"]);
  expect(await operations.readPrior()).toEqual(prior);
  expect(await operations.readAttempt()).toMatchObject({
    attempt: { appCommit, prior },
  });
  const receipt = await rehearseRelease(
    binding,
    input(2),
    operations,
    "receipt-response-lost",
  );
  expect(receipt).toMatchObject({
    deployedAppCommit: appCommit,
    resolvedAppAttemptId: 2,
    runAttempt: 2,
    prompt: { revisionId: "next" },
    backfill: { replay: { inserted: 0 } },
  });
  expect(await rehearseRelease(binding, input(3), operations, "none")).toEqual(
    receipt,
  );
  expect(writes).toEqual([
    "attempt",
    "deploy",
    "migration",
    "attempt",
    "stage",
    "publish",
    "receipt",
  ]);
});

test("an ambiguous receipt write is never replayed", async () => {
  const { operations } = fixture();
  operations.recordVerified = vi.fn(async () => {});
  await expect(
    rehearseRelease(binding, input(), operations, "receipt-response-lost"),
  ).rejects.toThrow();
  expect(operations.recordVerified).toHaveBeenCalledTimes(1);
});

test("bootstrap writes only an observed baseline and reuses it without writes", async () => {
  const { writes, operations } = fixture(null);
  const receipt = await bootstrap(binding, input().approval, operations);
  expect(receipt).toMatchObject({
    deployedAppCommit: appCommit,
    previous: null,
    prompt: { activationId: "candidate" },
  });
  expect(await bootstrap(binding, input().approval, operations)).toEqual(
    receipt,
  );
  expect(writes).toEqual(["deploy", "stage", "publish", "receipt"]);
});

test("rollback compares the observed activation and restores the prior pair before recording", async () => {
  const { writes, operations, restore } = fixture();
  const receipt = await rehearseRelease(binding, input(), operations, "none");
  const result = await rollback(
    binding,
    receipt,
    { ...expected, runId: "13" },
    operations,
    restore,
  );
  expect(result).toMatchObject({
    deployedAppCommit: old,
    prompt: { ...prior.prompt, activationId: "restored" },
    previous: { deployedAppCommit: appCommit, prompt: receipt.prompt },
  });
  expect(writes.slice(-4)).toEqual([
    "rollback",
    "attempt",
    "deploy",
    "receipt",
  ]);
});

test("rehearsal cleanup stages purge support without collecting private model steps", async () => {
  const directory = await mkdtemp(join(tmpdir(), "rehearsal-"));
  try {
    const runner = "./run-hosted-acceptance.mjs";
    const { stageAcceptance } = await import(runner);
    await stageAcceptance(
      directory,
      resolve("scripts/hosted-acceptance"),
      false,
      false,
      true,
    );
    expect(
      await readFile(join(directory, "convex/acceptanceEvidence.ts"), "utf8"),
    ).toContain("purgeConsentFixture");
    await expect(
      readFile(join(directory, "convex/pilotToolEvidence.ts")),
    ).rejects.toThrow();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a duplicate receipt is ambiguous even when both entries are identical", async () => {
  const create = vi.fn();
  const markSuccess = vi.fn();
  const entry = {
    environment: "production-verified",
    task: "coach-jack-release",
    sha: old,
    ref: old,
    payload: prior,
  };
  const api = {
    create,
    markSuccess,
    latestStatus: async () => ({
      id: 1,
      environment: "production-verified",
      state: "success",
    }),
    list: async (page: number) =>
      page === 1
        ? [
            { ...entry, id: 1 },
            { ...entry, id: 2 },
          ]
        : [],
  };
  await expect(confirmVerifiedRelease(api, prior)).rejects.toThrow(
    "Conflicting",
  );
  expect(create).not.toHaveBeenCalled();
  expect(markSuccess).not.toHaveBeenCalled();
});

test("a rehearsal requires the exact clean GitHub main checkout and disarmed automation", () => {
  const env = {
    GITHUB_ACTIONS: "true",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_SHA: appCommit,
    GITHUB_REPOSITORY: repository,
    GITHUB_REF: "refs/heads/main",
    GITHUB_RUN_ID: "12",
    GITHUB_RUN_ATTEMPT: "1",
    REHEARSAL_MODE: "promote",
  };
  const checkout =
    (remote = repository, head = appCommit, status = "") =>
    (_bin: string, args: string[]) =>
      args[0] === "remote"
        ? `https://github.com/${remote}.git`
        : args[0] === "status"
          ? status
          : head;
  expect(trustedCheckout(env, checkout())).toMatchObject({
    repository,
    appCommit,
  });
  for (const command of [
    checkout("other/repo"),
    checkout(repository, old),
    checkout(repository, appCommit, "dirty"),
  ]) {
    expect(() => trustedCheckout(env, command)).toThrow();
  }
  for (const invalid of [
    { GITHUB_EVENT_NAME: "push" },
    { GITHUB_REF: "refs/tags/main" },
    { COACH_JACK_AUTOMATIC_PRODUCTION: "true" },
  ]) {
    expect(() => trustedCheckout({ ...env, ...invalid }, checkout())).toThrow();
  }
});

test("bootstrap cannot replace an existing baseline or an unresolved app attempt", async () => {
  const { writes, operations } = fixture();
  await expect(
    bootstrap(binding, input().approval, operations),
  ).rejects.toThrow();
  operations.readPrior = async () => null;
  operations.readAttempt = async () => ({
    id: 1,
    attempt: { prior, version: 1, appCommit, runId: "11", runAttempt: 1 },
  });
  await expect(
    bootstrap(binding, input().approval, operations),
  ).rejects.toThrow();
  expect(writes).toEqual([]);
});

test("a published metadata mismatch keeps the prior receipt and resolves from observed state", async () => {
  const { writes, operations } = fixture();
  const publish = operations.operator.publish;
  operations.operator.publish = async (request) => ({
    ...(await publish(request)),
    reviewReference: "fixture-mismatch",
  });
  await expect(
    rehearseRelease(binding, input(), operations, "none"),
  ).rejects.toThrow("PROMPT_PUBLISH_MISMATCH");
  expect(await operations.readPrior()).toEqual(prior);
  expect(writes).not.toContain("receipt");
  const resumed = await rehearseRelease(binding, input(2), operations, "none");
  expect(resumed.prompt.activationId).toBe("candidate");
  expect(writes.filter((name) => name === "publish")).toHaveLength(1);
  expect(writes.filter((name) => name === "receipt")).toHaveLength(1);
});

test("rollback refuses app writes if the restored prompt cannot be observed", async () => {
  const { operations, writes, restore } = fixture();
  const current = await rehearseRelease(binding, input(), operations, "none");
  const before = writes.length;
  const verify = operations.operator.verifyLive;
  operations.operator.verifyLive = async (id) => {
    if (id === "restored") throw new Error("unconfirmed");
    return verify(id);
  };
  await expect(
    rollback(
      binding,
      current,
      { ...expected, runId: "13" },
      operations,
      restore,
    ),
  ).rejects.toThrow("unconfirmed");
  expect(writes.slice(before)).toEqual(["rollback"]);
  expect(await operations.readPrior()).toEqual(current);
});
