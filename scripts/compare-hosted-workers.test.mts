import { expect, test } from "vitest";
import {
  type BenchmarkRow,
  compareHostedWorkers,
} from "./compare-hosted-workers.mts";

test("the hosted worker trial cannot promote incomplete or unsafe results", () => {
  const serial: BenchmarkRow = {
    deployment: "serial-fixture",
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
  const parallel: BenchmarkRow = {
    ...serial,
    deployment: "parallel-fixture",
    workers: 2,
    browserMs: 155_000,
  };
  const goodPairs = Array.from({ length: 5 }, (_, i) => ({
    serial: { ...serial, deployment: `serial-${i}` },
    parallel: { ...parallel, deployment: `parallel-${i}` },
  }));
  const withParallel = (changes: Partial<BenchmarkRow>) =>
    goodPairs.map((pair, i) =>
      i === 0 ? { ...pair, parallel: { ...pair.parallel, ...changes } } : pair,
    );

  expect(compareHostedWorkers(goodPairs)).toEqual({
    eligible: true,
    improvement: 0.225,
  });
  const serialTimes = [1_000_000, 150_000, 225_000, 175_000, 200_000];
  const parallelTimes = [160_000, 155_000, 1_500_000, 120_000, 140_000];
  const variedPairs = goodPairs.map((pair, i) => ({
    serial: { ...pair.serial, browserMs: serialTimes[i] },
    parallel: { ...pair.parallel, browserMs: parallelTimes[i] },
  }));
  expect(compareHostedWorkers(variedPairs)).toEqual({
    eligible: true,
    improvement: 0.225,
  });
  expect(
    compareHostedWorkers(
      withParallel({ deployment: goodPairs[1].serial.deployment }),
    ).eligible,
  ).toBe(false);
  expect(
    compareHostedWorkers(Array.from({ length: 5 }, () => goodPairs[0]))
      .eligible,
  ).toBe(false);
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
          serial: { ...pair.serial, ...changes },
        })),
      ).eligible,
    ).toBe(false);
  }
  expect(
    compareHostedWorkers(
      goodPairs.map((pair) => ({
        ...pair,
        parallel: { ...pair.parallel, browserMs: 161_000 },
      })),
    ).eligible,
  ).toBe(false);
  expect(
    compareHostedWorkers(
      goodPairs.map((pair) => ({
        ...pair,
        parallel: { ...pair.parallel, browserMs: 160_000 },
      })),
    ).eligible,
  ).toBe(true);
  expect(
    compareHostedWorkers(
      goodPairs.map((pair, i) =>
        i === 0
          ? {
              serial: { ...pair.serial, appCommit: "different" },
              parallel: { ...pair.parallel, appCommit: "different" },
            }
          : pair,
      ),
    ).eligible,
  ).toBe(false);
});
