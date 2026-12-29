import { z } from "zod";
import { hostedCaseStatuses } from "./hosted-acceptance-report.mts";

const counts = z.strictObject({
  pages: z.int().positive(),
  eligible: z.int().nonnegative(),
  inserted: z.int().nonnegative(),
});
const commit = z.string().regex(/^[a-f0-9]{40}$/);
const timestamp = z.iso.datetime({ precision: 3 });
const evidenceSchema = z.strictObject({
  version: z.literal(1),
  runId: z.string().regex(/^[1-9][0-9]*$/),
  runAttempt: z.int().positive(),
  appCommit: commit,
  sourceCommit: commit,
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  deployment: z.string().regex(/^[a-z0-9-]+$/),
  activationId: z.string().regex(/^[a-zA-Z0-9_-]+$/),
  model: z.string().regex(/^[a-zA-Z0-9._/-]+$/),
  providers: z.array(z.string().regex(/^[a-zA-Z0-9._-]+$/)).min(1),
  startedAt: timestamp,
  finishedAt: timestamp,
  visibility: z.literal("passed"),
  cases: z.array(
    z.strictObject({
      id: z.string().min(1),
      status: z.enum(hostedCaseStatuses),
      durationMs: z.number().nonnegative(),
    }),
  ),
  backfill: z.strictObject({ dryRun: counts, apply: counts, replay: counts }),
});

export type HostedEvidence = z.infer<typeof evidenceSchema>;

export function verifyHostedEvidence(
  input: unknown,
  expected: {
    runId: string;
    runAttempt: number;
    appCommit: string;
    sourceCommit: string;
    fingerprint: string;
    requiredCases: readonly string[];
  },
): HostedEvidence {
  const parsed = evidenceSchema.safeParse(input);
  if (!parsed.success) throw new Error("Invalid hosted release evidence.");
  const evidence = parsed.data;
  if (new Set(evidence.providers).size !== evidence.providers.length)
    throw new Error("Duplicate hosted providers.");
  evidence.providers.sort();
  if (
    evidence.runId !== expected.runId ||
    evidence.runAttempt !== expected.runAttempt ||
    evidence.appCommit !== expected.appCommit ||
    evidence.sourceCommit !== expected.sourceCommit ||
    evidence.fingerprint !== expected.fingerprint
  ) {
    throw new Error(
      "Hosted release evidence does not match the release identity.",
    );
  }
  if (Date.parse(evidence.finishedAt) < Date.parse(evidence.startedAt)) {
    throw new Error("Hosted release evidence timestamps are out of order.");
  }

  const remaining = new Set(expected.requiredCases);
  if (
    remaining.size === 0 ||
    remaining.size !== expected.requiredCases.length ||
    evidence.cases.some(
      ({ id, status }) => status !== "passed" || !remaining.delete(id),
    ) ||
    remaining.size !== 0
  ) {
    throw new Error(
      "Hosted release evidence requires each passing browser case exactly once.",
    );
  }
  const { dryRun, apply, replay } = evidence.backfill;
  if (
    dryRun.eligible !== 1 ||
    dryRun.inserted !== 0 ||
    apply.eligible !== 1 ||
    apply.inserted !== 1 ||
    replay.eligible !== 0 ||
    replay.inserted !== 0
  ) {
    throw new Error(
      "Hosted release evidence requires a successful legacy decline rehearsal.",
    );
  }
  return evidence;
}
