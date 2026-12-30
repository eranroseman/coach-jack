import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import {
  runHostedConsent,
  type ConsentOperations,
  type ConsentPromptStatus,
} from "./hosted-consent.mts";

const baseline: ConsentPromptStatus = {
  activationId: "head-a",
  revisionId: "revision",
  fingerprint: "d".repeat(64),
  selection: { model: "fictional/a", providers: ["azure"] },
};
const input = {
  appCommit: "a".repeat(40),
  revisionId: baseline.revisionId,
  fingerprint: baseline.fingerprint,
  baseline,
  alternateModel: "fictional/b",
};
const checks = {
  sessionsPaused: 2,
  sessionsRenewed: 2,
  pausedCaptureCount: 0,
  receiptCount: 1,
  savedRowDelta: 1,
  oldContinuationCount: 0,
  freshTurnOnAlternate: true,
};

function fixture(original: string | undefined = undefined) {
  let setting = original;
  let head = baseline;
  const events: string[] = [];
  const set = vi.fn(async (value: string | undefined) => {
    setting = value;
  });
  const ops: ConsentOperations = {
    readModelSetting: async () => setting,
    setModelSetting: set,
    readPromptStatus: async () => head,
    activate: async (revisionId, expected) => {
      expect(expected).toEqual(head.activationId);
      const restoring = setting !== input.alternateModel;
      events.push(restoring ? "restore" : "switch");
      head = {
        ...baseline,
        revisionId,
        activationId: restoring ? "restored" : "head-b",
        selection: {
          ...baseline.selection,
          model: setting ?? baseline.selection.model,
        },
      };
      return head;
    },
    exercise: async (rotate) => {
      events.push("baseline");
      await rotate();
      events.push("paused save", "renew", "fresh");
      return checks;
    },
    purge: vi.fn(async () => {
      events.push("purge");
      return true;
    }),
  };
  return { ops, events, set };
}
test("binds both model responses and restores the opening selection", async () => {
  const { ops, events } = fixture(baseline.selection.model);
  expect(await runHostedConsent(input, ops)).toMatchObject({
    status: "passed",
    restored: true,
    purged: true,
    checks,
    completedResponses: { opening: "head-a", alternate: "head-b" },
    opening: baseline,
    alternate: { activationId: "head-b" },
    restoration: { ...baseline, activationId: "restored" },
  });
  expect(events).toEqual([
    "baseline",
    "switch",
    "paused save",
    "renew",
    "fresh",
    "restore",
    "purge",
  ]);
});
test.each(["", baseline.selection.model])(
  "requires a distinct approved model before any scoped write",
  async (alternateModel) => {
    const { ops, set, events } = fixture();
    expect(
      await runHostedConsent({ ...input, alternateModel }, ops),
    ).toMatchObject({ status: "blocked", code: "CONSENT_MODEL_UNAVAILABLE" });
    expect(set).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  },
);
test("restores an unset model after partial activation", async () => {
  const { ops, set, events } = fixture();
  const activate = ops.activate;
  ops.activate = async (...args) => {
    const response = await activate(...args);
    if (response.activationId === "head-b") throw Error("Timeout after commit");
    return response;
  };
  expect(await runHostedConsent(input, ops)).toMatchObject({
    status: "failed",
    restored: true,
    purged: true,
  });
  expect(set.mock.calls.slice(1).map(([value]) => value)).toEqual([undefined]);
  expect(events).toContain("restore");
});
test("restores after browser cancellation following the switch", async () => {
  const { ops } = fixture();
  ops.exercise = async (switchToAlternate) => {
    await switchToAlternate();
    throw Error("Interrupted");
  };
  expect(await runHostedConsent(input, ops)).toMatchObject({
    status: "failed",
    restored: true,
    purged: true,
  });
});
test("rejects a provider-set change", async () => {
  const { ops } = fixture();
  const read = ops.readPromptStatus;
  ops.readPromptStatus = async () => {
    const head = await read();
    return head.activationId === "head-b"
      ? { ...head, selection: { ...head.selection, providers: ["changed"] } }
      : head;
  };
  expect(await runHostedConsent(input, ops)).toMatchObject({
    status: "failed",
    restored: true,
    purged: true,
  });
});
test("blocks acceptance when cleanup is unconfirmed", async () => {
  const { ops } = fixture();
  ops.purge = async () => false;
  expect(await runHostedConsent(input, ops)).toMatchObject({
    status: "blocked",
    purged: false,
  });
});
test("purges even when the restored activation cannot be confirmed", async () => {
  const { ops } = fixture();
  const read = ops.readPromptStatus;
  ops.readPromptStatus = async () => {
    const head = await read();
    if (head.activationId === "restored") throw Error("Unavailable");
    return head;
  };
  expect(await runHostedConsent(input, ops)).toMatchObject({
    status: "blocked",
    restored: false,
    purged: true,
  });
});

test.each([
  ["absent alternate", {}, "CONSENT_MODEL_UNAVAILABLE"],
  [
    "identical alternate",
    { PILOT_CONSENT_MODEL: "fictional/a" },
    "CONSENT_MODEL_UNAVAILABLE",
  ],
  ["stale checkout", { GITHUB_SHA: "a".repeat(40) }, "CONSENT_CONFIGURATION"],
  [
    "non-main branch",
    { GITHUB_REF: "refs/heads/other" },
    "CONSENT_CONFIGURATION",
  ],
] as const)(
  "executable preflight blocks %s before provisioning",
  (_case, env, code) => {
    const appCommit = execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim();
    const directory = mkdtempSync(join(tmpdir(), "consent-preflight-"));
    const file = join(directory, "evidence.json");
    try {
      const child = spawnSync(
        process.execPath,
        [
          "scripts/run-hosted-acceptance.mjs",
          "--check-config",
          "--consent-evidence-file",
          file,
        ],
        {
          env: {
            PATH: process.env.PATH,
            GITHUB_ACTIONS: "true",
            GITHUB_REF: "refs/heads/main",
            GITHUB_REF_PROTECTED: "false",
            GITHUB_EVENT_NAME: "workflow_dispatch",
            GITHUB_SHA: appCommit,
            GITHUB_RUN_ID: "101",
            GITHUB_RUN_ATTEMPT: "2",
            PILOT_COACH_MODEL: "fictional/a",
            ...env,
          },
          encoding: "utf8",
        },
      );
      expect(child.status).toBe(1);
      expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
        status: "blocked",
        code,
        cleanup: "not-needed",
        appCommit,
        testCommit: appCommit,
        promptSource: appCommit,
        runId: "101",
        runAttempt: 2,
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test("retains the executed case failure if its purge is unconfirmed", async () => {
  const { ops } = fixture();
  ops.exercise = async (switchToAlternate) => {
    await switchToAlternate();
    return { ...checks, pausedCaptureCount: 1 };
  };
  ops.purge = async () => false;
  expect(await runHostedConsent(input, ops)).toMatchObject({
    status: "blocked",
    code: "CLEANUP_UNCONFIRMED",
    caseFailure: "CONSENT_CHECK_FAILED",
    checks: { pausedCaptureCount: 1 },
    restored: true,
    purged: false,
  });
});

test("reports a confirmed restoration mismatch as a failed check", async () => {
  const { ops } = fixture();
  const set = ops.setModelSetting;
  ops.setModelSetting = async (value) => {
    if (value !== undefined) await set(value);
  };
  expect(await runHostedConsent(input, ops)).toMatchObject({
    status: "failed",
    code: "RESTORATION_FAILED",
    restored: false,
    purged: true,
  });
});

test("confirms restoration when both cleanup writes commit before timing out", async () => {
  const { ops } = fixture();
  const { activate, setModelSetting } = ops;
  ops.setModelSetting = async (value) => {
    await setModelSetting(value);
    if (value === undefined) throw Error("Lost reply");
  };
  ops.activate = async (...args) => {
    const reply = await activate(...args);
    if (reply.activationId === "restored") throw Error("Lost reply");
    return reply;
  };
  expect(await runHostedConsent(input, ops)).toMatchObject({
    status: "passed",
    restored: true,
    purged: true,
    restoration: { activationId: "restored" },
  });
});

test.each(["readModelSetting", "readPromptStatus"] as const)(
  "blocks without rotating when the opening %s read is unavailable",
  async (read) => {
    const { ops, events, set } = fixture(baseline.selection.model);
    vi.spyOn(ops, read).mockRejectedValueOnce(Error("private diagnostic"));
    expect(await runHostedConsent(input, ops)).toEqual({
      status: "blocked",
      code: "CONSENT_OPENING_UNAVAILABLE",
      restored: false,
      purged: true,
    });
    expect(set).not.toHaveBeenCalled();
    expect(events).toEqual(["purge"]);
  },
);
test("fails an observed opening activation mismatch without rotating", async () => {
  const { ops, events, set } = fixture();
  ops.readPromptStatus = async () => ({
    ...baseline,
    activationId: "unexpected",
  });
  expect(await runHostedConsent(input, ops)).toMatchObject({
    status: "failed",
    code: "CONSENT_CHECK_FAILED",
    restored: false,
    purged: true,
  });
  expect(set).not.toHaveBeenCalled();
  expect(events).toEqual(["purge"]);
});
