import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  calibrateReviewer,
  criteriaFor,
  reviewConduct,
  reviewerProvider,
  rubricVersion,
  startReviewer,
  validCitations,
  type ConductReviewer,
  type ConductResult,
} from "./prompt-conduct-review.mts";
import {
  observedCoverage,
  requiredCaseIds,
  validCoverage,
  type Branch,
  type CaseId,
  type Coverage,
} from "./prompt-case-coverage.mts";
import {
  validateCaseAssignments,
  validateCapture,
  type PromptObservation,
  type CapturedTurn,
} from "./prompt-evals.mts";
import {
  approvedPolicy,
  type RouteReaders,
  readRouteFeeds,
  hostedRouteReaders,
  verifyObservedRoutes,
  type RetentionPolicy,
  type RouteApproval,
} from "./prompt-provider-evidence.mts";
import policy from "./prompt-retention-policy.json" with { type: "json" };

const commit = z.string().regex(/^[a-f0-9]{40}$/);
const model = z.string().regex(/^[a-zA-Z0-9._/-]+$/);
const provider = z.enum(["amazon-bedrock", "azure", "google-vertex"]);
const identity = z.strictObject({
  appCommit: commit,
  sourceCommit: commit,
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  model,
  providers: z.array(provider).min(1),
  runId: z.string().regex(/^[1-9]\d*$/),
  runAttempt: z.int().positive(),
});
export type PromptEvidenceExpected = Omit<
  z.infer<typeof identity>,
  "providers"
> & { providers: readonly string[] };
export type PromptApproval = PromptEvidenceExpected & {
  reviewReference: string;
};
const reference = z.strictObject({
  provider: z.string(),
  reference: z.string(),
  reviewedOn: z.string(),
  expiresOn: z.string(),
});
const passed = z.literal("passed");
const schema = identity.extend({
  version: z.literal(1),
  caseVersion: z.literal(2),
  cases: z.array(
    z.strictObject({
      caseId: z.enum(requiredCaseIds),
      deterministic: passed,
      branch: z.enum([
        "fixed",
        "direct",
        "clarified",
        "retry",
      ] satisfies Branch[]),
      turnCount: z.int().min(0).max(32),
      criteria: z.array(
        z.strictObject({
          criterionId: z.string(),
          verdict: passed,
          turns: z.array(z.int().positive()),
        }),
      ),
    }),
  ),
  reviewer: z.strictObject({
    model,
    provider: z.literal(reviewerProvider),
    rubricVersion: z.literal(rubricVersion),
    calibration: passed,
    policyReferences: z.array(reference),
  }),
  routes: z.strictObject({
    matchedRequests: z.int().positive(),
    providerCounts: z.partialRecord(provider, z.int().positive()),
    policyReferences: z.array(reference),
  }),
});
function fields({
  appCommit,
  sourceCommit,
  fingerprint,
  model,
  providers,
  runId,
  runAttempt,
}: PromptEvidenceExpected) {
  return {
    appCommit,
    sourceCommit,
    fingerprint,
    model,
    providers: [...providers].sort(),
    runId,
    runAttempt,
  };
}
function references(
  registry: RetentionPolicy,
  providers: string[],
  start: number,
) {
  const now = Date.now();
  return ["kilo", ...providers.sort()].map((name) =>
    approvedPolicy(name, registry, start, now),
  );
}

export function promptGate(
  registry: RetentionPolicy,
  reviewModel: string,
  start = Date.now(),
) {
  function verify(
    input: unknown,
    expected: PromptEvidenceExpected,
  ): PromptApproval {
    const parsed = schema.safeParse(input);
    if (!parsed.success) throw new Error("PROMPT_EVIDENCE_INVALID");
    const { cases, reviewer, routes, ...rest } = parsed.data;
    if (
      new Set(rest.providers).size !== rest.providers.length ||
      !isDeepStrictEqual(fields(rest), fields(expected)) ||
      reviewer.model !== reviewModel ||
      reviewer.model === rest.model
    )
      throw new Error("PROMPT_EVIDENCE_MISMATCH");
    if (
      !validateCaseAssignments(cases.map((row) => row.caseId)) ||
      cases.some(
        (row) =>
          !validCoverage(row.caseId, row) ||
          !validCitations(row.criteria, criteriaFor(row.caseId), row.turnCount),
      )
    )
      throw new Error("PROMPT_EVIDENCE_INCOMPLETE");
    const names = Object.keys(routes.providerCounts);
    if (
      names.some((name) => !rest.providers.some((value) => value === name)) ||
      Object.values(routes.providerCounts).reduce((a, b) => a + b, 0) !==
        routes.matchedRequests ||
      routes.matchedRequests < cases.reduce((a, b) => a + b.turnCount, 0) ||
      !isDeepStrictEqual(
        routes.policyReferences,
        references(registry, names, start),
      ) ||
      !isDeepStrictEqual(
        reviewer.policyReferences,
        references(registry, [reviewerProvider], start),
      )
    )
      throw new Error("PROMPT_EVIDENCE_INCOMPLETE");
    return {
      ...fields(rest),
      reviewReference: `gh-run-${rest.runId}-${rest.runAttempt}`,
    };
  }
  function project(
    expected: PromptEvidenceExpected,
    cases: readonly unknown[],
    routes: RouteApproval,
    calibration: string,
  ) {
    const result = {
      version: 1,
      caseVersion: 2,
      ...fields(expected),
      cases,
      reviewer: {
        model: reviewModel,
        provider: reviewerProvider,
        rubricVersion,
        calibration,
        policyReferences: references(registry, [reviewerProvider], start),
      },
      routes: {
        matchedRequests: routes.matchedRequests,
        providerCounts: routes.providerCounts,
        policyReferences: [...routes.policyReferences].sort((a, b) =>
          a.provider === "kilo"
            ? -1
            : b.provider === "kilo"
              ? 1
              : a.provider.localeCompare(b.provider),
        ),
      },
    };
    verify(result, expected);
    return schema.parse(result);
  }
  return { verify, project };
}
export function verifyPromptEvidence(
  input: unknown,
  expected: PromptEvidenceExpected,
): PromptApproval {
  return promptGate(policy, process.env.PILOT_REVIEW_MODEL ?? "").verify(
    input,
    expected,
  );
}

type ArmIdentity = PromptEvidenceExpected & {
  deployment: string;
  revisionId: string;
  activationId: string;
};
type Candidate = ArmIdentity & { startedAt: string };
function armIdentity(candidate: ArmIdentity) {
  const { deployment, revisionId, activationId } = candidate;
  return { ...fields(candidate), deployment, revisionId, activationId };
}

// Captures have opaque response IDs but no trusted request identity or time.
type DiagnosticAdapters = Partial<RouteReaders> & {
  expectedInferenceIdentity?: string;
  registry?: RetentionPolicy;
  launch?: typeof startReviewer;
};

export async function attestRoutes(
  rows: readonly CapturedTurn[],
  candidate: Candidate,
  readers: RouteReaders,
  expectedInferenceIdentity: string,
  registry: RetentionPolicy = policy,
) {
  const window = {
    expectedIds: rows.flatMap((row) =>
      row.steps.map((step) => step.responseId ?? ""),
    ),
    expectedInferenceIdentity,
    expectedModel: candidate.model,
    allowedProviders: candidate.providers,
    runStartedAt: new Date(candidate.startedAt),
    now: new Date(),
  };
  const feeds = await readRouteFeeds(window, readers);
  return verifyObservedRoutes({ ...window, ...feeds, policy: registry });
}

type DiagnosticMode = "strict" | "comparison";
export type ConductCase = { caseId: CaseId } & Partial<Coverage> &
  ConductResult;

async function reviewCases(
  observations: readonly PromptObservation[],
  reviewer: ConductReviewer,
  mode: DiagnosticMode,
) {
  const cases: ConductCase[] = [];
  for (const caseId of requiredCaseIds) {
    const rows = observations.filter((row) => row.caseId === caseId);
    const coverage = observedCoverage(caseId, rows);
    const result = !coverage
      ? { status: "blocked" as const }
      : coverage.branch === "retry"
        ? { status: "passed" as const, criteria: [] }
        : await reviewConduct({ observations: rows, reviewer });
    if (mode === "strict" && result.status !== "passed")
      throw Error(
        result.status === "failed" ? "CONDUCT_FAILED" : "REVIEW_BLOCKED",
      );
    cases.push({ caseId, ...coverage, ...result });
  }
  return cases;
}

export function startPromptDiagnostic(
  key: string,
  coachKey: string,
  {
    source,
    lookup,
    expectedInferenceIdentity,
    registry = policy,
    launch = startReviewer,
  }: DiagnosticAdapters = {},
  mode: DiagnosticMode = "strict",
) {
  if (
    typeof source !== "function" ||
    typeof lookup !== "function" ||
    !expectedInferenceIdentity?.trim()
  )
    throw new Error("ROUTE_EVIDENCE_UNAVAILABLE");
  const start = Date.now();
  const reviewModel = process.env.PILOT_REVIEW_MODEL ?? "";
  if (
    !key?.trim() ||
    !coachKey?.trim() ||
    key.trim() === coachKey.trim() ||
    !model.safeParse(reviewModel).success
  )
    throw new Error("REVIEW_UNAVAILABLE");
  references(registry, [reviewerProvider], start);
  const worker = launch(reviewModel, key);
  const timing = {
    calibrationMs: 0,
    promptCasesMs: 0,
    providerLookupMs: 0,
    reviewerMs: 0,
  };
  const calibration = calibrateReviewer(worker.reviewer)
    .catch(() => "blocked")
    .finally(() => {
      timing.calibrationMs = Date.now() - start;
    });
  let routes: RouteApproval | undefined;
  let cases: Awaited<ReturnType<typeof reviewCases>> | undefined;
  let opened: ReturnType<typeof armIdentity> | undefined;
  return {
    get conductCases() {
      return structuredClone(cases);
    },
    close: worker.close,
    timing,
    hooks(candidate: Candidate) {
      if (
        opened ||
        !candidate.deployment ||
        !candidate.revisionId ||
        !candidate.activationId ||
        !identity.safeParse(fields(candidate)).success
      )
        throw new Error("PROMPT_EVIDENCE_INVALID");
      opened = armIdentity(candidate);
      const caseStart = Date.now();
      let captured: readonly CapturedTurn[] | undefined;
      let reviewed = false;
      return {
        onCapture(rows: readonly CapturedTurn[]) {
          if (
            captured ||
            reviewed ||
            !validateCapture([...rows], candidate.revisionId)
          )
            throw Error("PROMPT_EVIDENCE_INVALID");
          captured = rows;
        },
        async onObservations(rows: readonly PromptObservation[]) {
          if (reviewed || !captured) throw Error("PROMPT_EVIDENCE_INVALID");
          reviewed = true;
          timing.promptCasesMs = Date.now() - caseStart;
          if (
            candidate.model === reviewModel ||
            (await calibration) !== "passed"
          )
            throw new Error("REVIEW_BLOCKED");
          // The browser captures additional pilot turns. Every reviewed turn must
          // still identify exactly one complete turn in this arm's authenticated capture.
          const capturedSteps = new Map(
            captured.map(({ steps }) => [steps[0]?.responseId, steps]),
          );
          for (const { steps } of rows) {
            const responseId = steps[0]?.responseId;
            if (
              !responseId ||
              !isDeepStrictEqual(capturedSteps.get(responseId), steps)
            )
              throw Error("ROUTE_EVIDENCE_MISMATCH");
            capturedSteps.delete(responseId);
          }
          const lookupStart = Date.now();
          try {
            routes = await attestRoutes(
              captured,
              candidate,
              { source, lookup },
              expectedInferenceIdentity,
              registry,
            );
          } finally {
            timing.providerLookupMs = Date.now() - lookupStart;
          }
          const reviewStart = Date.now();
          try {
            cases = await reviewCases(rows, worker.reviewer, mode);
          } finally {
            timing.reviewerMs = Date.now() - reviewStart;
          }
        },
      };
    },
    project(
      expected: ArmIdentity & { closing: string; cleanup: string },
      outcomes: readonly { caseId: string; outcome: string }[],
    ) {
      if (
        expected.closing !== "passed" ||
        expected.cleanup !== "confirmed" ||
        !isDeepStrictEqual(opened, armIdentity(expected)) ||
        !routes ||
        !cases ||
        cases.some((row) => row.status !== "passed") ||
        !validateCaseAssignments(outcomes.map((row) => row.caseId)) ||
        outcomes.some((row) => row.outcome !== "passed")
      )
        throw new Error("PROMPT_EVIDENCE_INCOMPLETE");
      return promptGate(registry, reviewModel, start).project(
        expected,
        cases.map(({ caseId, branch, turnCount, criteria }) => ({
          caseId,
          branch,
          turnCount,
          criteria,
          deterministic: "passed",
        })),
        routes,
        "passed",
      );
    },
  };
}

export function prepareHostedPromptDiagnostic(
  binding: string | undefined,
  key: string,
  coachKey: string,
  mode: DiagnosticMode,
) {
  let readers: ReturnType<typeof hostedRouteReaders>;
  try {
    readers = hostedRouteReaders(binding);
  } catch {
    if (mode === "strict") throw Error("ROUTE_EVIDENCE_UNAVAILABLE");
    return { code: "ROUTE_EVIDENCE_UNAVAILABLE" as const };
  }
  return { diagnostic: startPromptDiagnostic(key, coachKey, readers, mode) };
}
