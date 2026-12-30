import { createHash } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import { liveConvexTarget } from "./convex-target.mjs";
import {
  readStaticRelease,
  verifyStaticRelease,
} from "./live-release-health.mts";
import type { VerifiedRelease } from "./release-receipt.mts";
import {
  type RolloutBaselineInput,
  verifyLiveRolloutBaseline,
  verifyRolloutBaseline,
} from "./verify-rollout-baseline.mts";

const { command } = vi.hoisted(() => ({
  command:
    vi.fn<
      (
        file: string,
        args: string[],
        options: { env?: NodeJS.ProcessEnv },
      ) => string | Buffer
    >(),
}));
vi.mock("node:child_process", () => ({ execFileSync: command }));
vi.mock("./live-release-health.mts");

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

const input: RolloutBaselineInput = {
  expectedAppCommit: "a".repeat(40),
  approvedPrompt: {
    activationId: "activation-1",
    revisionId: "revision-1",
    sourceCommit: "b".repeat(40),
    fingerprint: "c".repeat(64),
    model: "fictional/coach",
    providers: ["azure", "google-vertex"],
  },
};

const receipt: VerifiedRelease = {
  version: 1,
  runId: "12345",
  runAttempt: 1,
  target: "fictional-otter-123",
  testedAppCommit: "d".repeat(40),
  deployedAppCommit: input.expectedAppCommit,
  prompt: input.approvedPrompt,
  resolvedAppAttemptId: 42,
  previous: null,
};

const pending = {
  id: 43,
  attempt: {
    version: 1 as const,
    prior: receipt,
    appCommit: receipt.testedAppCommit,
    runId: "12346",
    runAttempt: 1,
  },
};

function matchingLiveState() {
  return {
    readMarker: vi.fn(async () => input.expectedAppCommit),
    readPrompt: vi.fn(async () => input.approvedPrompt),
    readCommittedFingerprint: vi.fn(
      async () => input.approvedPrompt.fingerprint,
    ),
    verifyApp: vi.fn(async (_commit: string) => {}),
    verifyPrompt: vi.fn(async (_activation: string) => {}),
    readReceipt: vi.fn<() => Promise<VerifiedRelease | null>>(
      async () => receipt,
    ),
    readPendingAttempt: vi.fn<() => Promise<typeof pending | null>>(
      async () => ({
        ...pending,
        id: 42,
      }),
    ),
  };
}

test("unknown baseline or unresolved app attempt blocks", async () => {
  const observedFingerprint = "e".repeat(64);
  const observedCommit = "f".repeat(40);
  const cases = [
    {
      tweak: (reads: ReturnType<typeof matchingLiveState>) =>
        reads.readMarker.mockRejectedValueOnce(new Error("private details")),
      reason: "APP_MARKER_UNAVAILABLE",
    },
    {
      tweak: (reads: ReturnType<typeof matchingLiveState>) =>
        reads.readMarker.mockResolvedValueOnce(observedCommit),
      reason: `APP_MARKER_MISMATCH {"appCommit":"${observedCommit}"}`,
    },
    {
      tweak: (reads: ReturnType<typeof matchingLiveState>) =>
        reads.readPrompt.mockResolvedValueOnce({
          ...input.approvedPrompt,
          activationId: "unrelated-activation",
        }),
      reason: 'ACTIVE_PROMPT_MISMATCH {"activationId":"unrelated-activation"}',
    },
    {
      tweak: (reads: ReturnType<typeof matchingLiveState>) =>
        reads.readPrompt.mockResolvedValueOnce({
          ...input.approvedPrompt,
          fingerprint: observedFingerprint,
        }),
      reason: `ACTIVE_PROMPT_MISMATCH {"fingerprint":"${observedFingerprint}"}`,
    },
    {
      tweak: (reads: ReturnType<typeof matchingLiveState>) =>
        reads.readPrompt.mockResolvedValueOnce({
          ...input.approvedPrompt,
          model: "fictional/other",
        }),
      reason: 'ACTIVE_PROMPT_MISMATCH {"model":"fictional/other"}',
    },
    {
      tweak: (reads: ReturnType<typeof matchingLiveState>) =>
        reads.readCommittedFingerprint.mockResolvedValueOnce(
          observedFingerprint,
        ),
      reason: `COMMITTED_PROMPT_MISMATCH {"fingerprint":"${observedFingerprint}"}`,
    },
    {
      tweak: (reads: ReturnType<typeof matchingLiveState>) =>
        reads.readReceipt.mockResolvedValueOnce({
          ...receipt,
          deployedAppCommit: observedCommit,
        }),
      reason: `VERIFIED_RECEIPT_MISMATCH {"appCommit":"${observedCommit}"}`,
    },
    {
      tweak: (reads: ReturnType<typeof matchingLiveState>) =>
        reads.readPendingAttempt.mockResolvedValueOnce(pending),
      reason:
        'UNRESOLVED_APP_ATTEMPT {"attemptId":43,"resolvedAppAttemptId":42}',
    },
  ];

  for (const { tweak, reason } of cases) {
    const reads = matchingLiveState();
    tweak(reads);
    await expect(verifyRolloutBaseline(input, reads)).resolves.toEqual({
      status: "blocked",
      reason,
    });
    expect(reads.verifyApp).not.toHaveBeenCalled();
    expect(reads.verifyPrompt).not.toHaveBeenCalled();
  }
});

test.each([41, null])(
  "latest app attempt %s cannot prove the receipt resolved attempt 42",
  async (attemptId) => {
    const reads = matchingLiveState();
    reads.readPendingAttempt.mockResolvedValueOnce(
      attemptId === null ? null : { ...pending, id: attemptId },
    );
    await expect(verifyRolloutBaseline(input, reads)).resolves.toEqual({
      status: "blocked",
      reason: `APP_ATTEMPT_MISMATCH {"attemptId":${attemptId},"resolvedAppAttemptId":42}`,
    });
    expect(reads.verifyApp).not.toHaveBeenCalled();
    expect(reads.verifyPrompt).not.toHaveBeenCalled();
  },
);

test("verified baseline authorizes no production mutation", async () => {
  const productionWrites: string[] = [];
  const reads = {
    ...matchingLiveState(),
    writeReceipt: () => productionWrites.push("receipt"),
    setAutomaticProduction: () => productionWrites.push("arming"),
  };
  reads.readPrompt.mockResolvedValueOnce({
    ...input.approvedPrompt,
    providers: [...input.approvedPrompt.providers].reverse(),
  });

  const passed = {
    status: "passed",
    appCommit: input.expectedAppCommit,
    prompt: input.approvedPrompt,
  };
  await expect(verifyRolloutBaseline(input, reads)).resolves.toEqual({
    ...passed,
    bootstrapRequired: false,
  });
  expect(reads.readCommittedFingerprint).toHaveBeenCalledWith(
    input.approvedPrompt.sourceCommit,
  );
  expect(reads.verifyApp).toHaveBeenCalledWith(input.expectedAppCommit);
  expect(reads.verifyPrompt).toHaveBeenCalledWith(
    input.approvedPrompt.activationId,
  );

  reads.readReceipt.mockResolvedValue(null);
  reads.readPendingAttempt.mockResolvedValueOnce(null);
  await expect(verifyRolloutBaseline(input, reads)).resolves.toEqual({
    ...passed,
    bootstrapRequired: true,
  });
  await expect(verifyRolloutBaseline(input, reads)).resolves.toEqual({
    status: "blocked",
    reason:
      'UNRESOLVED_APP_ATTEMPT {"attemptId":42,"resolvedAppAttemptId":null}',
  });
  expect(productionWrites).toEqual([]);
});

test("a failed live smoke preserves the checked identity and redacts the error", async () => {
  const reads = matchingLiveState();
  reads.verifyPrompt.mockRejectedValueOnce(new Error("private provider reply"));
  await expect(verifyRolloutBaseline(input, reads)).resolves.toEqual({
    status: "blocked",
    reason: 'PROMPT_SMOKE_FAILED {"activationId":"activation-1"}',
  });
});

const { target, siteUrl } = liveConvexTarget();
const blob = Buffer.from("Fictional test prompt.\r\n");
const liveInput = {
  ...input,
  approvedPrompt: {
    ...input.approvedPrompt,
    fingerprint: createHash("sha256").update(blob).digest("hex"),
  },
};
const gitRead = [
  "show",
  `${liveInput.approvedPrompt.sourceCommit}:prompts/coach-system.md`,
];
const promptStatus = ["scripts/coach-prompt-operator.mjs", "status", "--live"];
const promptVerify = [
  "scripts/coach-prompt-operator.mjs",
  "verify-live",
  "--live",
  "--expect",
  liveInput.approvedPrompt.activationId,
];
const githubRead = (resource: string) => [
  "api",
  "-H",
  "Accept: application/vnd.github+json",
  `repos/eranroseman/coach-jack/deployments${resource}`,
];
const verifiedQuery =
  "?environment=production-verified&task=coach-jack-release&per_page=100&page=1";
const attemptQuery =
  "?environment=production-app-attempt&task=coach-jack-app-attempt&per_page=100&page=1";

function cliFixture({
  configuredModel = liveInput.approvedPrompt.model,
  smokeRevision = liveInput.approvedPrompt.revisionId,
  receiptDeployments = [] as readonly unknown[],
} = {}) {
  const {
    activationId,
    revisionId,
    sourceCommit,
    fingerprint,
    model,
    providers,
  } = liveInput.approvedPrompt;
  vi.mocked(readStaticRelease).mockResolvedValue(input.expectedAppCommit);
  const payloads = [
    [
      process.execPath,
      promptStatus,
      JSON.stringify({
        target,
        selection: { model: configuredModel, providers },
        active: {
          activationId,
          revision: {
            revisionId,
            sourceCommit,
            fingerprint,
            byteLength: blob.length,
          },
          selection: { model, providers },
        },
        history: ["private fixture payload"],
      }),
    ],
    ["git", gitRead, blob],
    ["gh", githubRead(verifiedQuery), JSON.stringify(receiptDeployments)],
    ["gh", githubRead(verifiedQuery.replace(/page=1$/, "page=2")), "[]"],
    [
      "gh",
      githubRead("/50/statuses?per_page=1"),
      JSON.stringify([
        { id: 51, environment: "production-verified", state: "success" },
      ]),
    ],
    ["gh", githubRead(attemptQuery), "[]"],
    [
      process.execPath,
      promptVerify,
      JSON.stringify({
        target,
        activationId,
        revisionId: smokeRevision,
        fingerprint,
      }),
    ],
  ] as const;
  command.mockImplementation((file, args) => {
    const response = payloads.find(
      ([bin, argv]) =>
        bin === file && JSON.stringify(args) === JSON.stringify(argv),
    );
    if (!response) throw new Error("Unexpected command");
    return response[2];
  });
}

test.each([undefined, `prod:${target}|fixture-key`])(
  "CLI uses the exact live binding and read-only commands with login or a scoped key (%s)",
  async (deployKey) => {
    vi.stubEnv("CONVEX_DEPLOY_KEY", deployKey);
    vi.stubEnv("CONVEX_DEPLOYMENT", "dev:fictional-otter-123");
    vi.stubEnv("CONVEX_SELF_HOSTED_URL", "https://fictional-otter-123.invalid");
    vi.stubEnv("GH_TOKEN", "fixture-github-token");
    vi.stubEnv("PILOT_REVIEW_API_KEY", "fixture-review-key");
    cliFixture();
    await expect(verifyLiveRolloutBaseline(liveInput)).resolves.toEqual({
      status: "passed",
      appCommit: input.expectedAppCommit,
      prompt: liveInput.approvedPrompt,
      bootstrapRequired: true,
    });
    expect(readStaticRelease).toHaveBeenCalledWith(siteUrl);
    expect(verifyStaticRelease).toHaveBeenCalledWith({
      siteUrl,
      appCommit: input.expectedAppCommit,
    });
    expect(command.mock.calls.map(([file, args]) => [file, args])).toEqual([
      [process.execPath, promptStatus],
      ["git", gitRead],
      ["gh", githubRead(verifiedQuery)],
      ["gh", githubRead(attemptQuery)],
      [process.execPath, promptVerify],
    ]);
    for (const [file, , options] of command.mock.calls) {
      if (file === process.execPath) {
        expect(options.env).toEqual({
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          USERPROFILE: process.env.USERPROFILE,
          CONVEX_DEPLOY_KEY: deployKey,
        });
      }
    }
  },
);

test("CLI blocks a key scoped elsewhere before live reads", async () => {
  vi.stubEnv("CONVEX_DEPLOY_KEY", "prod:fictional-otter-123|fixture-key");
  cliFixture();
  await expect(verifyLiveRolloutBaseline(liveInput)).resolves.toEqual({
    status: "blocked",
    reason: "PROMPT_TARGET_KEY_MISMATCH",
  });
  expect(readStaticRelease).not.toHaveBeenCalled();
  expect(command).not.toHaveBeenCalled();
});

test("CLI checks the success status of the matching receipt", async () => {
  vi.stubEnv("CONVEX_DEPLOY_KEY", undefined);
  cliFixture({
    receiptDeployments: [
      {
        id: 50,
        environment: "production-verified",
        task: "coach-jack-release",
        sha: receipt.testedAppCommit,
        ref: receipt.testedAppCommit,
        payload: {
          ...receipt,
          target,
          prompt: liveInput.approvedPrompt,
          resolvedAppAttemptId: undefined,
        },
      },
    ],
  });
  await expect(verifyLiveRolloutBaseline(liveInput)).resolves.toMatchObject({
    status: "passed",
    bootstrapRequired: false,
  });
  expect(
    command.mock.calls
      .filter(([file]) => file === "gh")
      .map(([, args]) => args),
  ).toEqual([
    githubRead(verifiedQuery),
    githubRead(verifiedQuery.replace(/page=1$/, "page=2")),
    githubRead("/50/statuses?per_page=1"),
    githubRead(attemptQuery),
  ]);
});

test.each([
  [
    { configuredModel: "fictional/other" },
    'REQUESTED_SELECTION_MISMATCH {"model":"fictional/other"}',
  ],
  [
    { receiptDeployments: [{ payload: "private invalid receipt" }] },
    "VERIFIED_RECEIPT_UNAVAILABLE",
  ],
  [
    { smokeRevision: "other-revision" },
    'PROMPT_SMOKE_MISMATCH {"revisionId":"other-revision"}',
  ],
] as const)(
  "CLI retains a redacted reason when fixture evidence drifts (%j)",
  async (fixture, reason) => {
    vi.stubEnv("CONVEX_DEPLOY_KEY", undefined);
    cliFixture(fixture);
    await expect(verifyLiveRolloutBaseline(liveInput)).resolves.toEqual({
      status: "blocked",
      reason,
    });
  },
);
