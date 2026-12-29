import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

const benchmarkRow = z.object({
  deployment: z.string().trim().min(1),
  appCommit: z.string().trim().min(1),
  fingerprint: z.string().trim().min(1),
  model: z.string().trim().min(1),
  providers: z.array(z.string().trim().min(1)).min(1),
  workers: z.union([z.literal(1), z.literal(2)]),
  browserMs: z.number().positive().finite(),
  requiredCasesPassed: z.boolean(),
  cleanupPassed: z.boolean(),
  gateway429: z.number().int().nonnegative().nullable(),
});

export type BenchmarkRow = z.infer<typeof benchmarkRow>;

const benchmarkPair = z.object({
  serial: benchmarkRow,
  parallel: benchmarkRow,
});
type BenchmarkPair = z.infer<typeof benchmarkPair>;
const benchmarkPairs = z.array(benchmarkPair).length(5);

function identity(row: BenchmarkRow) {
  return {
    appCommit: row.appCommit,
    fingerprint: row.fingerprint,
    model: row.model,
    providers: [...new Set(row.providers)].sort(),
  };
}

function median(times: number[]): number {
  return times.sort((a, b) => a - b)[2];
}

export function compareHostedWorkers(pairs: readonly BenchmarkPair[]): {
  eligible: boolean;
  improvement: number;
} {
  const parsed = benchmarkPairs.safeParse(pairs);
  if (!parsed.success) return { eligible: false, improvement: 0 };

  const deployments = parsed.data.flatMap(({ serial, parallel }) => [
    serial.deployment,
    parallel.deployment,
  ]);
  const distinct = new Set(deployments).size === deployments.length;
  const expected = identity(parsed.data[0].serial);
  const complete = parsed.data.every(
    ({ serial, parallel }) =>
      serial.workers === 1 &&
      parallel.workers === 2 &&
      [serial, parallel].every(
        (row) =>
          isDeepStrictEqual(identity(row), expected) &&
          row.requiredCasesPassed &&
          row.cleanupPassed &&
          row.gateway429 === 0,
      ),
  );
  const serialMs = median(parsed.data.map(({ serial }) => serial.browserMs));
  const parallelMs = median(
    parsed.data.map(({ parallel }) => parallel.browserMs),
  );
  const improvement = (serialMs - parallelMs) / serialMs;
  return { eligible: distinct && complete && improvement >= 0.2, improvement };
}

if (import.meta.main) {
  try {
    if (process.argv.length !== 3) throw new Error("Expected one JSON file.");
    const pairs = JSON.parse(await readFile(process.argv[2], "utf8"));
    const result = compareHostedWorkers(pairs);
    console.log(JSON.stringify(result));
    if (!result.eligible) process.exitCode = 1;
  } catch {
    console.error(
      "Supply one readable JSON file containing the redacted benchmark pairs.",
    );
    process.exitCode = 1;
  }
}
