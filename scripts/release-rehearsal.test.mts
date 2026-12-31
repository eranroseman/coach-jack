// @vitest-environment node
import { execFileSync } from "node:child_process";
import {
  copyFile,
  mkdtemp,
  readFile,
  rm,
  mkdir,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, vi } from "vitest";
import { liveConvexTarget } from "./convex-target.mjs";
import { runBackfill } from "./hosted-backfill.mts";
import type { HostedEvidence } from "./hosted-release-evidence.mts";
import type { PromptStatus } from "./promote-prompt.mts";
import type { ReleaseOperations } from "./promote-release.mts";
import {
  confirmVerifiedRelease,
  type StoredAttempt,
  type VerifiedRelease,
} from "./release-receipt.mts";
import { verifyPromptEvidence } from "./verify-prompt-evidence.mts";
import { readMixedBrowserReport } from "./browser-report.fixture.mts";
import {
  bootstrap,
  selectFault,
  checkedOperations,
  createRehearsalAdapter,
  fixturePromptEvidence,
  rehearseRelease,
  rehearsalBinding,
  trustedCheckout,
  rollback,
  validateRehearsalEvidence,
} from "./release-rehearsal.mts";

import {
  checkOutcomes,
  requireChecks,
  hostedDiagnostic,
  writerOutcome,
} from "./rehearsal-evidence.mts";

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
    assertReleaseCurrent: async () => {},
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

test.each([
  ["wrong-attempt", "WRONG_ATTEMPT_REJECTED"],
  ["missing-case", "MISSING_CASE_REJECTED"],
  ["missing-criterion", "MISSING_CRITERION_REJECTED"],
] as const)(
  "the %s rehearsal records only the demonstrated rejection",
  (mode, reason) => {
    const evidence = files();
    expect(() =>
      validateRehearsalEvidence(evidence, expected, binding, mode),
    ).toThrow(expect.objectContaining({ reason }));
    expect(
      validateRehearsalEvidence(evidence, expected, binding).candidate,
    ).toEqual(evidence.hosted);
  },
);

test("a pre-existing identity mismatch cannot prove the wrong-attempt injection", () => {
  const evidence = files();
  evidence.hosted.runAttempt++;
  expect(() =>
    validateRehearsalEvidence(evidence, expected, binding, "wrong-attempt"),
  ).toThrow(expect.not.objectContaining({ reason: expect.any(String) }));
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
  operations.assertReleaseCurrent = async () => {
    throw new Error("Release superseded");
  };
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
    rollbackInput(receipt),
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
    rollback(binding, rollbackInput(current), operations, restore),
  ).rejects.toThrow("unconfirmed");
  expect(writes.slice(before)).toEqual(["rollback"]);
  expect(await operations.readPrior()).toEqual(current);
});

function rollbackInput(receipt: VerifiedRelease, model = selection.model) {
  const hosted = { ...files().hosted, runId: "13", model };
  return validateRehearsalEvidence(
    {
      prior: receipt,
      hosted,
      prompt: fixturePromptEvidence(hosted),
      transition: null,
    },
    { ...expected, runId: "13" },
    binding,
  );
}
test("rollback rejects a valid fictional review with unrelated selection before writes", async () => {
  const { operations, writes, restore } = fixture();
  const receipt = await rehearseRelease(binding, input(), operations, "none");
  writes.length = 0;
  await expect(
    rollback(
      binding,
      rollbackInput(receipt, "fixture/other"),
      operations,
      restore,
    ),
  ).rejects.toThrow();
  expect(writes).toEqual([]);
});

test("only the full exact-attempt reusable checks authorize preflight and writer", () => {
  const attempt = {
    ...expected,
    startedAt: Date.parse("2026-12-30T21:47:18Z"),
  };
  const jobs = ["checks / web", "checks / browser-smoke"].map((name) => ({
    name,
    run_id: 12,
    run_attempt: 1,
    head_sha: appCommit,
    status: "completed",
    conclusion: "success",
    started_at: "2026-12-30T21:47:28Z",
    completed_at: "2026-12-30T21:48:45Z",
  }));
  expect(requireChecks(jobs, attempt)).toEqual({
    web: "success",
    "browser-smoke": "success",
  });
  for (const partial of ["preflight", "writer"]) {
    const rerun = { ...attempt, runAttempt: 2 };
    const partialJobs = [
      ...jobs,
      { ...jobs[0], name: partial, run_attempt: 2 },
    ];
    expect(() => requireChecks(partialJobs, rerun)).toThrow();
    expect(checkOutcomes(partialJobs, rerun)).toEqual({
      web: "unavailable",
      "browser-smoke": "unavailable",
    });
  }
  for (const change of [
    { run_id: 99 },
    { head_sha: old },
    { status: "in_progress" },
    { conclusion: "failure" },
    { started_at: null },
    { completed_at: "2026-12-30T21:47:27Z" },
  ])
    expect(() =>
      requireChecks([jobs[0], { ...jobs[1], ...change }], attempt),
    ).toThrow();
  expect(() => requireChecks([...jobs, jobs[0]], attempt)).toThrow();
});

test("a job-only rerun cannot use successes GitHub copied from an earlier attempt", () => {
  const rerun = {
    ...expected,
    runAttempt: 2,
    startedAt: Date.parse("2026-12-30T22:28:19Z"),
  };
  const copied = ["checks / web", "checks / browser-smoke"].map((name) => ({
    name,
    run_id: 12,
    run_attempt: 2,
    head_sha: appCommit,
    status: "completed",
    conclusion: "success",
    started_at: "2026-12-30T21:47:28Z",
    completed_at: "2026-12-30T21:48:45Z",
  }));
  expect(checkOutcomes(copied, rerun)).toEqual({
    web: "unavailable",
    "browser-smoke": "unavailable",
  });
  expect(() => requireChecks(copied, rerun)).toThrow();
});

test.each(["postcheck", "publish-mismatch"] as const)(
  "a %s setup failure cannot become a successful recovery",
  async (mode) => {
    const { operations, writes } = fixture();
    await expect(
      selectFault(binding, mode, input(3), operations, null),
    ).rejects.toThrow();
    expect(writes).toEqual([]);
  },
);

test("postcheck recovery requires a matching injection and pending attempt even after a writer-only rerun", async () => {
  const { operations, writes } = fixture();
  await expect(
    rehearseRelease(binding, input(), operations, "postcheck"),
  ).rejects.toThrow();
  const proof = {
    repository,
    target,
    appCommit,
    runId: "12",
    runAttempt: 1,
    mode: "postcheck",
    outcome: "failed",
    cleanup: "confirmed",
    prior,
    lastVerified: prior,
    reason: "Injected postcheck failure",
    latestAttemptId: 1,
  };
  for (const change of [
    { repository: "other/repo" },
    { target: "fictional-other-999" },
    { prior: { ...prior, runId: "99" } },
    { appCommit: old },
    { runId: "11" },
    { runAttempt: 2 },
    { latestAttemptId: 42 },
    { reason: "unavailable" },
  ]) {
    await expect(
      selectFault(binding, "postcheck", input(3), operations, {
        ...proof,
        ...change,
      }),
    ).rejects.toThrow();
  }
  expect(
    await selectFault(binding, "postcheck", input(3), operations, proof),
  ).toBe("receipt-response-lost");
  const latest = await operations.readAttempt();
  operations.readAttempt = async () => ({
    id: 1,
    attempt: { ...latest!.attempt, runId: "13" },
  });
  await expect(
    selectFault(binding, "postcheck", input(3), operations, proof),
  ).rejects.toThrow();
  await expect(
    rehearseRelease(binding, input(3), operations, "none"),
  ).rejects.toThrow("Unrelated app attempt");
  expect(writes).toEqual(["attempt", "deploy"]);
});

test("publish mismatch recovery requires the recorded activation", async () => {
  const { operations } = fixture();
  const publish = operations.operator.publish;
  operations.operator.publish = async (request) => ({
    ...(await publish(request)),
    reviewReference: "fixture-mismatch",
  });
  await expect(
    rehearseRelease(binding, input(), operations, "none"),
  ).rejects.toThrow("PROMPT_PUBLISH_MISMATCH");
  const proof = {
    repository,
    target,
    appCommit,
    runId: "12",
    runAttempt: 1,
    mode: "publish-mismatch",
    outcome: "failed",
    cleanup: "confirmed",
    prior,
    lastVerified: prior,
    reason: "PROMPT_PUBLISH_MISMATCH",
    latestAttemptId: 2,
    injectedActivationId: "candidate",
  };
  await expect(
    selectFault(binding, "publish-mismatch", input(2), operations, {
      ...proof,
      injectedActivationId: "drift",
    }),
  ).rejects.toThrow();
  expect(
    await selectFault(binding, "publish-mismatch", input(2), operations, proof),
  ).toBe("none");
});

test.each(["failed", "blocked"] as const)(
  "recovery reports a replay insertion as failed and an unavailable page as blocked (%s)",
  async (outcome) => {
    const { operations, writes } = fixture();
    await expect(
      rehearseRelease(binding, input(), operations, "postcheck"),
    ).rejects.toThrow("postcheck");
    let page = 0;
    operations.runRequiredBackfill = async () =>
      runBackfill(({ dryRun }) => {
        if (++page === 3 && outcome === "blocked") return null;
        return {
          isDone: true,
          continueCursor: "",
          eligible: 1,
          inserted: dryRun ? 0 : 1,
        };
      });
    const error = await rehearseRelease(
      binding,
      input(2),
      operations,
      "receipt-response-lost",
    ).catch((error) => error);
    expect(page).toBe(3);
    expect(writerOutcome(error)).toBe(outcome);
    expect(await operations.readPrior()).toEqual(prior);
    expect(writes).toEqual(["attempt", "deploy"]);
  },
);

test("read-only static assertion failure is failed while absent proof stays blocked", async () => {
  const { operations, writes } = fixture();
  operations.verifyStatic = async () => {
    throw Error("private failure");
  };
  const error = await checkedOperations(operations)
    .verifyStatic(old)
    .catch((error) => error);
  expect(writerOutcome(error)).toBe("failed");
  operations.readAppCommit = async () => {
    throw Error("private readback failure");
  };
  const readError = await checkedOperations(operations)
    .readAppCommit()
    .catch((error) => error);
  expect(writerOutcome(readError)).toBe("failed");
  expect(writerOutcome(new Error("Unconfirmed receipt"))).toBe("blocked");
  expect(writes).toEqual([]);
});

test("rehearsal retains a failure while requiring identity, closing readback and cleanup", async () => {
  const { cases, diagnostic: browserDiagnostic } = await readMixedBrowserReport(
    { neighbor: "empty" },
  );
  for (const [identityVerified, closing, cleanup, outcome] of [
    [true, "passed", "confirmed", "failed"],
    [true, "blocked", "confirmed", "blocked"],
    [true, "failed", "confirmed", "failed"],
    [false, "passed", "confirmed", "blocked"],
    [true, "passed", "unconfirmed", "blocked"],
  ] as const) {
    const diagnostic = hostedDiagnostic({
      cases,
      browserDiagnostic,
      identityVerified,
      closing,
      cleanup,
    });
    expect(diagnostic).toMatchObject({
      outcome,
      cleanup,
      cases: [],
      browserDiagnostic: {
        failures: [{ id: "login", status: "failed" }],
        gaps: [
          { id: "login", reason: "invalid-duration" },
          { id: "week", reason: "missing" },
        ],
      },
    });
    expect(JSON.stringify(diagnostic)).not.toContain("fixture-private");
  }
});

test("a failed browser case survives teardown as a redacted diagnostic only", async () => {
  const { cases } = await readMixedBrowserReport({
    neighbor: "empty",
    duration: 10,
  });
  for (const cleanup of ["confirmed", "unconfirmed"] as const) {
    const diagnostic = hostedDiagnostic({
      cases,
      cleanup,
      identityVerified: true,
      closing: "passed",
    });
    expect(diagnostic).toMatchObject({
      outcome: cleanup === "confirmed" ? "failed" : "blocked",
      cleanup,
      cases: [{ id: "login", status: "failed", durationMs: 10 }],
    });
    expect(JSON.stringify(diagnostic)).not.toContain("fixture-private");
  }
});

test("the report reads exact attempt jobs and retains the hosted failure independently of writer state", async () => {
  const directory = await mkdtemp(join(tmpdir(), "rehearsal-report-"));
  try {
    const jobs = ["checks / web", "checks / browser-smoke"].map((name) => ({
      name,
      run_id: 12,
      run_attempt: 1,
      head_sha: appCommit,
      status: "completed",
      conclusion: "success",
      started_at: "2026-12-30T21:47:28Z",
      completed_at: "2026-12-30T21:48:45Z",
    }));
    const attempt = {
      id: 12,
      run_attempt: 1,
      head_sha: appCommit,
      run_started_at: "2026-12-30T21:47:18Z",
    };
    await writeFile(
      join(directory, "gh"),
      `#!/bin/sh
case "$2" in
  'repos/${repository}/actions/runs/12/attempts/1') echo '${JSON.stringify(attempt)}' ;;
  'repos/${repository}/actions/runs/12/attempts/1/jobs?per_page=100') echo '${JSON.stringify({ jobs, total_count: jobs.length })}' ;;
  *) exit 1 ;;
esac
`,
      { mode: 0o700 },
    );
    // The workflow reads checks before installing packages and reports in a fresh job.
    const cli = join(directory, "rehearsal-evidence.mts");
    await copyFile(resolve("scripts/rehearsal-evidence.mts"), cli);
    await copyFile(
      resolve("scripts/hosted-backfill.mts"),
      join(directory, "hosted-backfill.mts"),
    );
    const env = {
      PATH: directory,
      GITHUB_REPOSITORY: repository,
      GITHUB_SHA: appCommit,
      GITHUB_RUN_ID: "12",
      GITHUB_RUN_ATTEMPT: "1",
      PREFLIGHT: "success",
      HOSTED: "failure",
      WRITER: "skipped",
    };
    execFileSync(process.execPath, [cli, "checks"], { env });
    const { cases, diagnostic: browserDiagnostic } =
      await readMixedBrowserReport({
        neighbor: "empty",
        duration: 10,
      });
    for (const cleanup of ["confirmed", "unconfirmed"] as const) {
      const temp = join(directory, cleanup);
      await mkdir(temp);
      const diagnostic = hostedDiagnostic({
        cases,
        browserDiagnostic,
        cleanup,
        identityVerified: true,
        closing: "passed",
      });
      await writeFile(
        join(temp, "hosted.json.diagnostic.json"),
        JSON.stringify({ ...diagnostic, ...expected }),
      );
      execFileSync(process.execPath, [cli, "report"], {
        env: { ...env, RUNNER_TEMP: temp },
      });
      const result = JSON.parse(
        await readFile(join(temp, "rehearsal-result.json"), "utf8"),
      );
      expect(result).toMatchObject({
        outcome: cleanup === "confirmed" ? "failed" : "blocked",
        cleanup,
        jobs: {
          web: "success",
          "browser-smoke": "success",
          hosted: "failure",
          writer: "skipped",
        },
        writes: { app: 0, publish: 0 },
        diagnostics: [
          {
            cases: [{ id: "login", status: "failed", durationMs: 10 }],
            browserDiagnostic: {
              failures: [{ id: "login", status: "failed" }],
              gaps: [{ id: "week", reason: "missing" }],
            },
          },
        ],
      });
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a read-back identity mismatch fails after closing and cleanup", () => {
  const observed = {
    identityVerified: false,
    identityMismatch: true,
    cleanup: "confirmed",
    closing: "passed",
  } as const;
  expect(hostedDiagnostic(observed).outcome).toBe("failed");
  expect(
    hostedDiagnostic({ ...observed, identityMismatch: false }).outcome,
  ).toBe("blocked");
  expect(hostedDiagnostic({ ...observed, closing: "blocked" }).outcome).toBe(
    "blocked",
  );
});
