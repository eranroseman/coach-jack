// @vitest-environment node
import { spawnSync } from "node:child_process";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, vi } from "vitest";
import {
  checkReminderConfig,
  chooseReminderSchedule,
  createReminderInbox,
  runReminderDeliveryCheck,
} from "./reminder-acceptance.mts";

const launch = vi.hoisted(() => vi.fn());
vi.mock("@playwright/test", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@playwright/test")>()),
  chromium: { launch },
}));

const sha = "a".repeat(40);
const readyEnv = {
  GITHUB_ACTIONS: "true",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/main",
  GITHUB_REF_PROTECTED: "false",
  GITHUB_SHA: sha,
  GITHUB_RUN_ID: "17",
  GITHUB_RUN_ATTEMPT: "2",
  PILOT_REMINDERS_ENABLED: "true",
  PILOT_CONVEX_PROJECT: "fictional:acceptance",
  PILOT_CONVEX_ACCESS_TOKEN: "fictional-convex",
  PILOT_KILO_API_KEY: "fictional-kilo",
  PILOT_REMINDER_FROM: "Coach Jack <coach@sender.test>",
  PILOT_RESEND_SEND_KEY: "re_fictionalSend",
  PILOT_INBOX_DOMAIN: "inbox.test",
  PILOT_RESEND_READ_KEY: "re_fictionalRead",
};

test("blocks before provisioning when the protected inbox credential is missing", async () => {
  expect(checkReminderConfig(readyEnv, sha)).toEqual([]);
  expect(
    checkReminderConfig({ ...readyEnv, PILOT_RESEND_READ_KEY: "" }, sha),
  ).toEqual(["PILOT_RESEND_READ_KEY"]);
  expect(checkReminderConfig(readyEnv, "b".repeat(40))).toEqual(["GITHUB_SHA"]);
  expect(
    checkReminderConfig({ ...readyEnv, GITHUB_REF: "refs/heads/other" }, sha),
  ).toEqual(["GITHUB_REF"]);
  expect(
    checkReminderConfig(
      { ...readyEnv, PILOT_INBOX_DOMAIN: "example.test" },
      sha,
    ),
  ).toEqual(["PILOT_INBOX_DOMAIN"]);
  expect(
    checkReminderConfig(
      { ...readyEnv, PILOT_INBOX_DOMAIN: "sender.test" },
      sha,
    ),
  ).toEqual(["PILOT_INBOX_DOMAIN"]);

  const directory = await mkdtemp(
    join(tmpdir(), "coach-reminder-preflight-test-"),
  );
  try {
    const appCommit = spawnSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
    }).stdout.trim();
    for (const mode of [[], ["--check-config"]]) {
      const file = join(
        directory,
        mode.length ? "check.json" : "evidence.json",
      );
      const result = spawnSync(
        process.execPath,
        [
          "scripts/run-hosted-acceptance.mjs",
          ...mode,
          "--reminder-evidence-file",
          file,
        ],
        {
          encoding: "utf8",
          env: {
            PATH: process.env.PATH,
            ...readyEnv,
            GITHUB_SHA: appCommit,
            PILOT_RESEND_READ_KEY: "",
          },
        },
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toBe("");
      expect(result.stdout).not.toContain("Hosted candidate");
      expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({
        appCommit,
        runId: "17",
        runAttempt: 2,
        status: "blocked",
        reason: "CONFIGURATION",
        settings: ["PILOT_RESEND_READ_KEY"],
      });
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("blocks on Convex scope denial and keeps other provisioning faults failed", async () => {
  const directory = await mkdtemp(join(tmpdir(), "coach-reminder-scope-test-"));
  try {
    const appCommit = spawnSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
    }).stdout.trim();
    const preload = join(directory, "provision.mjs");
    await writeFile(
      preload,
      `
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
const original = childProcess.spawnSync;
childProcess.spawnSync = (command, args, ...rest) =>
  command.endsWith("node_modules/.bin/convex") && args[0] === "deployment"
    ? { status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from(process.env.FICTIONAL_DIAGNOSTIC) }
    : original(command, args, ...rest);
syncBuiltinESMExports();
globalThis.fetch = async (input) => {
  const target = new URL(input);
  if (target.origin !== "https://api.resend.com" || target.pathname !== "/emails/receiving")
    throw new Error("Unexpected test network request.");
  return Response.json({ data: [], has_more: false });
};
`,
    );
    const settings = ["PILOT_CONVEX_PROJECT", "PILOT_CONVEX_ACCESS_TOKEN"];
    const checks = [
      {
        diagnostic:
          "✖ Error fetching  https://api.convex.dev/v1/teams/fictional/projects/acceptance 401 Unauthorized: fictional-diagnostic",
        expected: {
          status: "blocked",
          reason: "CONVEX_PROVISIONING_SCOPE_UNAVAILABLE",
          settings,
        },
      },
      {
        diagnostic:
          "✖ Error fetching  https://api.convex.dev/v1/projects/1/create_deployment 403 Forbidden",
        expected: {
          status: "blocked",
          reason: "CONVEX_PROVISIONING_SCOPE_UNAVAILABLE",
          settings,
        },
      },
      {
        diagnostic:
          "✖ You do not have permission to perform this operation (project:deployment:create).",
        expected: {
          status: "blocked",
          reason: "CONVEX_PROVISIONING_SCOPE_UNAVAILABLE",
          settings,
        },
      },
      {
        diagnostic:
          "✖ Error fetching POST https://api.convex.dev/v1/projects/1/create_deployment 500 Internal Server Error: fictional-diagnostic",
        expected: { status: "failed", reason: "REMINDER_SETUP_FAILED" },
      },
    ];
    for (const [index, { diagnostic, expected }] of checks.entries()) {
      const file = join(directory, `evidence-${index}.json`);
      const result = spawnSync(
        process.execPath,
        [
          "--import",
          preload,
          "scripts/run-hosted-acceptance.mjs",
          "--reminder-evidence-file",
          file,
        ],
        {
          encoding: "utf8",
          env: {
            PATH: process.env.PATH,
            ...readyEnv,
            GITHUB_SHA: appCommit,
            FICTIONAL_DIAGNOSTIC: diagnostic,
          },
        },
      );
      expect(result.status).toBe(1);
      const artifact = await readFile(file, "utf8");
      expect(JSON.parse(artifact)).toMatchObject({ appCommit, ...expected });
      for (const output of [result.stdout, result.stderr, artifact]) {
        expect(output).not.toContain(diagnostic);
        expect(output).not.toContain("fictional-diagnostic");
        expect(output).not.toContain(readyEnv.PILOT_CONVEX_ACCESS_TOKEN);
      }
      expect(result.stdout).not.toContain("Hosted candidate");
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 15_000);

const start = Date.parse("2026-12-18T14:00:01Z");
const minute = 60_000;
const deliveryDue = Date.parse("2026-12-18T14:04:00Z");
const revokedDue = Date.parse("2026-12-18T14:05:00Z");

test("chooses a same-week UTC time or blocks at the weekly boundary", () => {
  expect(chooseReminderSchedule(start)).toEqual({
    delivery: { dueAt: deliveryDue, weekday: 5, time: "14:04" },
    revoked: { dueAt: revokedDue, weekday: 5, time: "14:05" },
  });
  expect(chooseReminderSchedule(Date.parse("2026-12-20T23:58:00Z"))).toBeNull();
  expect(
    chooseReminderSchedule(Date.parse("2026-12-18T23:58:00Z"))?.delivery
      .weekday,
  ).toBe(6);
});

const baseUrl = "https://fictional.convex.site";
const expectedMail = {
  subject: "A reminder from Coach Jack",
  text: `Open Coach Jack when you're ready: ${baseUrl}`,
  createdAt: deliveryDue,
};
const delivery = {
  accountId: "delivery-id",
  username: "alice",
  domain: "inbox.test",
};
const revoked = {
  accountId: "revoked-id",
  username: "bob",
  domain: "inbox.test",
};

function setup({
  scheduledDelivery = deliveryDue,
  scheduledRevocation = revokedDue,
  nextDue = scheduledRevocation + 62 * minute,
  mail = [{ ...expectedMail, createdAt: scheduledDelivery }],
  cleanup = true,
  suppressed = [],
  initialTime = start,
  closeAt,
  revokeAt,
  keepInvite = false,
  deliverAt = scheduledDelivery,
  sentOnFirstObservation = false,
}: {
  scheduledDelivery?: number;
  scheduledRevocation?: number;
  nextDue?: number;
  mail?: (typeof expectedMail)[];
  cleanup?: boolean;
  suppressed?: (typeof expectedMail)[];
  initialTime?: number;
  closeAt?: number;
  revokeAt?: number;
  keepInvite?: boolean;
  deliverAt?: number;
  sentOnFirstObservation?: boolean;
} = {}) {
  let clock = initialTime;
  let firstDeliveryObservation = true;
  let admitted = true;
  const cleanupCalls: string[] = [];
  const pollTimes: number[] = [];
  const invokes: string[] = [];
  const open = async () => ({
    schedule: async () => {},
    close: async () => {
      clock = Math.max(clock, closeAt ?? clock);
    },
  });
  const run = (defaultBrowser = false) =>
    runReminderDeliveryCheck(
      {
        baseUrl,
        accounts: {
          delivery: { username: "alice", password: "fictional" },
          revoked: { username: "bob", password: "fictional" },
        },
        fixtures: { delivery, revoked },
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
        },
        readInbox: async (recipient) => {
          pollTimes.push(clock);
          return recipient === "bob@inbox.test"
            ? clock >= scheduledRevocation
              ? suppressed
              : []
            : clock >= deliverAt
              ? mail
              : [];
        },
        invoke: (name, args) => {
          invokes.push(name);
          const fixture = args as { accountId?: string; enabled?: boolean };
          switch (name) {
            case "acceptanceReminders:observe": {
              const isDelivery = fixture.accountId === delivery.accountId;
              const sent =
                isDelivery &&
                (clock >= deliverAt ||
                  (firstDeliveryObservation && sentOnFirstObservation));
              if (isDelivery) firstDeliveryObservation = false;
              return {
                active: true,
                admitted: isDelivery || admitted,
                nextDue: isDelivery
                  ? scheduledDelivery
                  : clock >= scheduledRevocation + 2 * minute
                    ? nextDue
                    : scheduledRevocation,
                deliveryRows: sent ? 1 : 0,
                acceptedRows: sent ? 1 : 0,
              };
            }
            case "pilot:setInvite":
              admitted = fixture.enabled === true || keepInvite;
              if (admitted) cleanupCalls.push("restoreInvite");
              else clock = Math.max(clock, revokeAt ?? clock);
              return null;
            case "disableTransport":
              cleanupCalls.push("disableTransport");
              return null;
            case "acceptanceReminders:restorePreferences":
              cleanupCalls.push("restorePreferences");
              return null;
            case "acceptanceReminders:cleanup":
              if (!cleanupCalls.includes("purgeFixtures"))
                cleanupCalls.push("purgeFixtures");
              return cleanup;
            default:
              throw new Error("Unknown fixture operation");
          }
        },
      },
      defaultBrowser ? undefined : open,
    );
  return { run, cleanupCalls, pollTimes, invokes };
}

test("requires a cron recheck after revocation and polls through the full window", async () => {
  await expect(
    setup({ nextDue: revokedDue + 5 * minute }).run(),
  ).resolves.toMatchObject({
    status: "failed",
    reason: "REVOCATION_RECHECK_MISSING",
  });
  const passing = setup();
  await expect(passing.run()).resolves.toMatchObject({
    status: "passed",
    received: 1,
    revokedReceived: 0,
    deliveryDueAt: deliveryDue,
    revokedDueAt: revokedDue,
    revocationRecheckAt: revokedDue + 2 * minute,
    cleanup: "confirmed",
    cases: { delivery: { status: "passed" }, revoked: { status: "passed" } },
  });
  expect(passing.pollTimes.at(-1)).toBeGreaterThanOrEqual(
    revokedDue + 7 * minute,
  );
});

test("accepts a Sunday recheck capped at midnight without treating a five-minute lease as proof", async () => {
  const nextDue = Date.parse("2026-12-21T00:00:00Z");
  const capped = setup({
    initialTime: Date.parse("2026-12-20T23:10:01Z"),
    scheduledDelivery: Date.parse("2026-12-20T23:14:00Z"),
    scheduledRevocation: Date.parse("2026-12-20T23:15:00Z"),
    nextDue,
  });
  await expect(capped.run()).resolves.toMatchObject({
    status: "passed",
    revocationRecheckAt: Date.parse("2026-12-20T23:17:01Z"),
  });
  const lease = setup({
    initialTime: Date.parse("2026-12-20T23:48:01Z"),
    scheduledDelivery: Date.parse("2026-12-20T23:52:00Z"),
    scheduledRevocation: Date.parse("2026-12-20T23:53:00Z"),
    nextDue,
  });
  await expect(lease.run()).resolves.toMatchObject({
    status: "failed",
    reason: "REVOCATION_RECHECK_MISSING",
  });
});

test("rejects a wrong message, a duplicate, or an unconfirmed purge", async () => {
  await expect(
    setup({ mail: [{ ...expectedMail, text: "Wrong link" }] }).run(),
  ).resolves.toMatchObject({
    status: "failed",
    reason: "MESSAGE_MISMATCH",
    cases: {
      delivery: { status: "failed" },
      revoked: { status: "passed" },
    },
  });
  await expect(
    setup({ mail: [expectedMail, expectedMail] }).run(),
  ).resolves.toMatchObject({ status: "failed", reason: "DUPLICATE_DELIVERY" });
  await expect(setup({ cleanup: false }).run()).resolves.toMatchObject({
    status: "blocked",
    reason: "CLEANUP_UNCONFIRMED",
  });
  await expect(
    setup({ cleanup: false, mail: [] }).run(),
  ).resolves.toMatchObject({
    status: "blocked",
    reason: "CLEANUP_UNCONFIRMED",
    cases: { delivery: { status: "failed" } },
  });
  await expect(
    setup({ suppressed: [expectedMail] }).run(),
  ).resolves.toMatchObject({ status: "failed", reason: "REVOKED_DELIVERY" });
});

test("retains a failed revocation assertion when purge cannot be confirmed", async () => {
  await expect(
    setup({ keepInvite: true, cleanup: false }).run(),
  ).resolves.toMatchObject({
    status: "blocked",
    reason: "CLEANUP_UNCONFIRMED",
    cases: {
      revoked: { status: "failed", reason: "REVOCATION_NOT_CONFIRMED" },
    },
  });
});

test("rejects a matching mail and sent row seen before the due time", async () => {
  const early = setup({ deliverAt: deliveryDue - minute });
  await expect(early.run()).resolves.toMatchObject({
    status: "failed",
    reason: "PREMATURE_DELIVERY",
    received: 1,
    cases: { delivery: { status: "failed" }, revoked: { status: "passed" } },
  });
  expect(early.pollTimes.at(-1)).toBeGreaterThanOrEqual(
    revokedDue + 7 * minute,
  );
});

test("rejects mail created before its due time even when the next poll is late", async () => {
  const createdAt = deliveryDue - 1_000;
  const early = setup({
    deliverAt: createdAt,
    mail: [{ ...expectedMail, createdAt }],
  });
  const result = await early.run();
  expect(early.pollTimes.find((at) => at >= createdAt)).toBe(
    deliveryDue + 1_000,
  );
  expect(result).toMatchObject({
    status: "failed",
    reason: "PREMATURE_DELIVERY",
    cases: { delivery: { status: "failed" }, revoked: { status: "passed" } },
  });
  expect(JSON.stringify(result)).not.toContain(String(createdAt));
});

test("keeps checking revocation after seeing a premature send while confirming the schedule", async () => {
  const early = setup({ sentOnFirstObservation: true });
  await expect(early.run()).resolves.toMatchObject({
    status: "failed",
    reason: "PREMATURE_DELIVERY",
    received: 1,
    cases: {
      delivery: { status: "failed", reason: "PREMATURE_DELIVERY" },
      revoked: { status: "passed" },
    },
  });
  expect(early.pollTimes.at(-1)).toBeGreaterThanOrEqual(
    revokedDue + 7 * minute,
  );
});

test("sets action and navigation bounds before signing in and cleans up on browser failure", async () => {
  const calls: [string, number?][] = [];
  launch.mockResolvedValueOnce({
    newContext: async () => ({
      setDefaultTimeout: (ms: number) => calls.push(["action", ms]),
      setDefaultNavigationTimeout: (ms: number) =>
        calls.push(["navigation", ms]),
      newPage: async () => {
        calls.push(["signIn"]);
        throw new Error("Synthetic page open failure.");
      },
    }),
    close: async () => {
      calls.push(["close"]);
    },
  });
  const run = setup();
  await expect(run.run(true)).resolves.toMatchObject({
    status: "failed",
    reason: "REMINDER_EXECUTION_FAILED",
    cleanup: "confirmed",
  });
  expect(calls).toEqual([
    ["action", 15_000],
    ["navigation", 15_000],
    ["signIn"],
    ["close"],
  ]);
  expect(run.cleanupCalls).toEqual(["disableTransport", "purgeFixtures"]);
});

test("restores the revoked fixture after transport is disabled and before purge", async () => {
  const run = setup();
  await run.run();
  expect(run.cleanupCalls).toEqual([
    "disableTransport",
    "restorePreferences",
    "restoreInvite",
    "purgeFixtures",
  ]);
});

test("blocks at the weekly boundary or when browser cleanup misses the cutoff", async () => {
  await expect(
    setup({ initialTime: Date.parse("2026-12-20T23:58:00Z") }).run(),
  ).resolves.toMatchObject({
    status: "blocked",
    reason: "REMINDER_WEEK_ROLLOVER",
  });
  const late = setup({ closeAt: deliveryDue });
  await expect(late.run()).resolves.toMatchObject({
    status: "blocked",
    reason: "REVOCATION_CUTOFF_MISSED",
  });
  expect(late.invokes).not.toContain("pilot:setInvite");
  await expect(setup({ revokeAt: revokedDue }).run()).resolves.toMatchObject({
    status: "blocked",
    reason: "REVOCATION_CUTOFF_MISSED",
  });
});

test("the inbox reader fails closed on an inaccessible or incomplete page", async () => {
  const denied = createReminderInbox(
    "re_fictionalRead",
    async () =>
      new Response("provider body that must stay private", { status: 403 }),
  );
  await expect(denied.probe("inbox.test")).rejects.toThrow(
    "REMINDER_INBOX_UNAVAILABLE",
  );
  const incomplete = createReminderInbox("re_fictionalRead", async () =>
    Response.json({ data: [], has_more: true }),
  );
  await expect(incomplete.read("bob@inbox.test", start)).rejects.toThrow(
    "REMINDER_INBOX_UNAVAILABLE",
  );
});

test("the inbox reader validates exact recipients and still detects duplicate listings", async () => {
  const item = {
    id: "a027b962-87c4-4595-97ef-567a20bd2eab",
    to: ["alice@inbox.test"],
    created_at: new Date(deliveryDue).toISOString(),
    subject: expectedMail.subject,
    text: expectedMail.text,
  };
  let lists = 0;
  let reads = 0;
  const inbox = createReminderInbox("re_fictionalRead", async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith(item.id)) {
      reads++;
      return Response.json(item);
    }
    lists++;
    expect(url.searchParams.get("to")).toBe("alice@inbox.test");
    expect(url.searchParams.get("start_date")).toBe(
      new Date(start).toISOString(),
    );
    return Response.json({
      has_more: false,
      data:
        lists === 1
          ? [item, { ...item, to: ["bob@inbox.test"] }]
          : [item, item],
    });
  });
  await expect(inbox.read("alice@inbox.test", start)).resolves.toEqual([
    expectedMail,
  ]);
  await expect(inbox.read("alice@inbox.test", start)).resolves.toEqual([
    expectedMail,
    expectedMail,
  ]);
  expect(lists).toBe(2);
  expect(reads).toBe(1);
});

test("stages mailbox bindings only in explicit reminder mode", async () => {
  const runner = "./run-hosted-acceptance.mjs";
  const { stageAcceptance } = await import(runner);
  const directory = await mkdtemp(
    join(tmpdir(), "coach-reminder-staging-test-"),
  );
  const fixtures = resolve("scripts/hosted-acceptance");
  try {
    const module = "convex/acceptanceReminders.ts";
    await stageAcceptance(join(directory, "default"), fixtures, false);
    await expect(access(join(directory, "default", module))).rejects.toThrow();
    await stageAcceptance(join(directory, "opt-in"), fixtures, false, true);
    await expect(
      access(join(directory, "opt-in", module)),
    ).resolves.toBeUndefined();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
