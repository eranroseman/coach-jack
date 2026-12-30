// @vitest-environment node
import { spawnSync } from "node:child_process";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import {
  checkReminderConfig,
  chooseReminderSchedule,
  createReminderInbox,
  runReminderDeliveryCheck,
} from "./reminder-acceptance.mts";

const sha = "a".repeat(40);
const readyEnv = {
  GITHUB_ACTIONS: "true",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/main",
  GITHUB_REF_PROTECTED: "true",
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
    checkReminderConfig({ ...readyEnv, GITHUB_REF_PROTECTED: "false" }, sha),
  ).toEqual(["GITHUB_REF_PROTECTED"]);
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
  nextDue = revokedDue + 62 * minute,
  mail = [expectedMail],
  cleanup = true,
  suppressed = [] as typeof mail,
  initialTime = start,
  closeAt = null as number | null,
  revokeAt = null as number | null,
} = {}) {
  let clock = initialTime;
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
  const run = () =>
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
            ? clock >= revokedDue
              ? suppressed
              : []
            : clock >= deliveryDue
              ? mail
              : [];
        },
        invoke: (name, args) => {
          invokes.push(name);
          const fixture = args as { accountId?: string; enabled?: boolean };
          switch (name) {
            case "acceptanceReminders:observe": {
              const isDelivery = fixture.accountId === delivery.accountId;
              return {
                active: true,
                admitted: isDelivery || admitted,
                nextDue: isDelivery
                  ? deliveryDue
                  : clock >= revokedDue + 2 * minute
                    ? nextDue
                    : revokedDue,
                deliveryRows: isDelivery && clock >= deliveryDue ? 1 : 0,
                acceptedRows: isDelivery && clock >= deliveryDue ? 1 : 0,
              };
            }
            case "pilot:setInvite":
              admitted = fixture.enabled === true;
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
      open,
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
    ...expectedMail,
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
