// @vitest-environment node
import { expect, test, vi } from "vitest";
import {
  type AppAttempt,
  readAppAttempt,
  saveAppAttempt,
  type DeploymentApi,
  readVerifiedRelease,
  recordVerifiedRelease,
  type VerifiedRelease,
} from "./release-receipt.mts";

const target = "example-otter-123";
const testedAppCommit = "a".repeat(40);
const previous: VerifiedRelease = {
  version: 1,
  runId: "11",
  runAttempt: 1,
  target,
  testedAppCommit,
  deployedAppCommit: testedAppCommit,
  prompt: {
    sourceCommit: testedAppCommit,
    fingerprint: "b".repeat(64),
    revisionId: "fixture-revision",
    activationId: "fixture-activation",
    model: "fixture/model",
    providers: ["Fixture"],
  },
  previous: null,
};
const candidate: VerifiedRelease = {
  ...previous,
  runId: "12",
  testedAppCommit: "c".repeat(40),
  previous: {
    deployedAppCommit: previous.deployedAppCommit,
    prompt: previous.prompt,
  },
};

function deployment(id: number, release: VerifiedRelease) {
  return {
    id,
    environment: "production-verified",
    task: "coach-jack-release",
    sha: release.testedAppCommit,
    ref: release.testedAppCommit,
    payload: JSON.stringify(release),
  };
}

function fixture(
  entries: ReturnType<typeof deployment>[] = [],
  states = new Map<number, string>(),
) {
  const api: DeploymentApi = {
    async list(page) {
      return page === 1 ? entries : [];
    },
    async latestStatus(id) {
      return states.has(id)
        ? { id, environment: "production-verified", state: states.get(id) }
        : null;
    },
    async create(release) {
      const created = deployment(1 + entries.length, release);
      entries.push(created);
      return created;
    },
    async markSuccess(id) {
      if (states.get(id) === "success")
        throw new Error("Fixture received duplicate success");
      states.set(id, "success");
      return { id, environment: "production-verified", state: "success" };
    },
  };
  return { api, entries, states };
}

test("only the latest successful valid receipt is selectable", async () => {
  const { api } = fixture(
    [
      deployment(1, previous),
      deployment(2, candidate),
      deployment(3, { ...candidate, target: "other-otter-456" }),
    ],
    new Map([
      [1, "success"],
      [2, "in_progress"],
      [3, "success"],
    ]),
  );
  await expect(readVerifiedRelease(api, target)).resolves.toEqual(previous);
});

test("the same run attempt reuses the deployment and success status", async () => {
  const { api, entries, states } = fixture();
  await recordVerifiedRelease(api, candidate);
  await recordVerifiedRelease(api, candidate);
  expect(entries).toHaveLength(1);
  expect(states.size).toBe(1);
  await expect(readVerifiedRelease(api, target)).resolves.toEqual(candidate);
});

test("resumes a matching deployment whose success was never recorded", async () => {
  const { api, entries } = fixture([deployment(1, candidate)]);
  await recordVerifiedRelease(api, candidate);
  expect(entries).toHaveLength(1);
  await expect(readVerifiedRelease(api, target)).resolves.toEqual(candidate);
});

test.each([
  ["create", true],
  ["create", false],
  ["markSuccess", true],
  ["markSuccess", false],
] as const)(
  "reconciles an ambiguous %s with visibility %s without repeating a POST",
  async (operation, visible) => {
    vi.useFakeTimers();
    try {
      const { api, entries, states } = fixture();
      let writes = 0;
      let readsSinceWrite = 0;
      if (operation === "create") {
        const { create, list } = api;
        api.create = async (release) => {
          writes++;
          await create(release);
          throw new Error("Fixture lost response after create");
        };
        api.list = (page) => {
          if (writes > 0 && (!visible || ++readsSinceWrite < 3)) {
            return Promise.resolve([]);
          }
          return list(page);
        };
      } else {
        const { markSuccess, latestStatus } = api;
        api.markSuccess = async (id, receipt) => {
          writes++;
          await markSuccess(id, receipt);
          throw new Error("Fixture lost response after success");
        };
        api.latestStatus = (id) => {
          if (writes > 0 && (!visible || ++readsSinceWrite < 3)) {
            return Promise.resolve(null);
          }
          return latestStatus(id);
        };
      }

      const result = recordVerifiedRelease(api, candidate).then(
        () => "confirmed",
        (error: Error) => error.message,
      );
      await vi.runAllTimersAsync();
      expect(await result).toBe(
        visible ? "confirmed" : "Could not confirm the verified release write.",
      );
      expect(writes).toBe(1);
      expect(entries).toHaveLength(1);
      expect(states.size).toBe(operation === "create" && !visible ? 0 : 1);
    } finally {
      vi.useRealTimers();
    }
  },
);

test("app attempts survive an ambiguous POST, select the newest checkpoint and never count as verified", async () => {
  const entries: unknown[] = [];
  const appCommit = candidate.testedAppCommit;
  const attempt: AppAttempt = {
    version: 1,
    prior: previous,
    appCommit,
    runId: "12",
    runAttempt: 1,
  };
  const api = {
    async listAttempts(page: number) {
      return entries.slice(page - 1, page);
    },
    async createAttempt(payload: AppAttempt) {
      entries.push({
        id: entries.length + 1,
        task: "coach-jack-app-attempt",
        environment: "production-app-attempt",
        sha: appCommit,
        ref: appCommit,
        payload: JSON.stringify(payload),
      });
      throw new Error("lost response");
    },
  };
  expect(await saveAppAttempt(api, attempt)).toEqual({ id: 1, attempt });
  const empty = { pages: 1, eligible: 0 as const, inserted: 0 as const };
  const checkpoint = {
    ...attempt,
    backfill: {
      runId: "12",
      runAttempt: 2,
      dryRun: empty,
      apply: empty,
      replay: empty,
    },
  };
  expect(await saveAppAttempt(api, checkpoint)).toEqual({
    id: 2,
    attempt: checkpoint,
  });
  expect(entries).toHaveLength(2);
  const verified = fixture().api;
  verified.list = api.listAttempts;
  expect(await readVerifiedRelease(verified, target)).toBeNull();
  await expect(readAppAttempt(api, "other-otter-456")).rejects.toThrow();
  entries.push({ id: 3 });
  await expect(readAppAttempt(api, target)).rejects.toThrow();
});
