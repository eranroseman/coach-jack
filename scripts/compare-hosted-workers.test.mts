import { expect, test } from "vitest";
import {
  type BenchmarkRow,
  compareHostedWorkers,
} from "./compare-hosted-workers.mts";

test("the hosted worker trial cannot promote incomplete or unsafe results", () => {
  const serial: BenchmarkRow = {
    appCommit: "fixture-commit",
    fingerprint: "fixture-fingerprint",
    model: "fixture/model",
    providers: ["provider-a", "provider-b"],
    workers: 1,
    browserMs: 200_000,
    requiredCasesPassed: true,
    cleanupPassed: true,
    gateway429: 0,
  };
  const parallel: BenchmarkRow = { ...serial, workers: 2, browserMs: 155_000 };
  const goodPairs = Array.from({ length: 5 }, () => ({ serial, parallel }));
  const withParallel = (changes: Partial<BenchmarkRow>) =>
    goodPairs.map((pair, i) =>
      i === 0 ? { serial, parallel: { ...parallel, ...changes } } : pair,
    );

  expect(compareHostedWorkers(goodPairs)).toEqual({
    eligible: true,
    improvement: 0.225,
  });
  expect(compareHostedWorkers(goodPairs.slice(0, 4)).eligible).toBe(false);
  expect(compareHostedWorkers([...goodPairs, goodPairs[0]]).eligible).toBe(
    false,
  );
  expect(
    compareHostedWorkers(
      withParallel({ providers: ["provider-b", "provider-a"] }),
    ).eligible,
  ).toBe(true);
  expect(
    compareHostedWorkers(withParallel({ browserMs: Number.NaN })).eligible,
  ).toBe(false);
  expect(compareHostedWorkers(withParallel({ workers: 1 })).eligible).toBe(
    false,
  );
  for (const changes of [
    { fingerprint: "different" },
    { appCommit: "different" },
    { model: "different/model" },
    { providers: ["provider-a"] },
    { requiredCasesPassed: false },
    { cleanupPassed: false },
    { gateway429: 1 },
    { gateway429: null },
  ]) {
    expect(compareHostedWorkers(withParallel(changes)).eligible).toBe(false);
    expect(
      compareHostedWorkers(
        goodPairs.map((pair) => ({
          ...pair,
          serial: { ...serial, ...changes },
        })),
      ).eligible,
    ).toBe(false);
  }
  expect(
    compareHostedWorkers(
      goodPairs.map((pair) => ({
        ...pair,
        parallel: { ...parallel, browserMs: 161_000 },
      })),
    ).eligible,
  ).toBe(false);
  expect(
    compareHostedWorkers(
      goodPairs.map((pair) => ({
        ...pair,
        parallel: { ...parallel, browserMs: 160_000 },
      })),
    ).eligible,
  ).toBe(true);
  expect(
    compareHostedWorkers(
      goodPairs.map((pair, i) =>
        i === 0
          ? {
              serial: { ...serial, appCommit: "different" },
              parallel: { ...parallel, appCommit: "different" },
            }
          : pair,
      ),
    ).eligible,
  ).toBe(false);
});
