// @vitest-environment node
import { expect, test } from "vitest";
import {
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
