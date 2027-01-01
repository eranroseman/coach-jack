import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { decodeCoachPrompt } from "../convex/domain/coachPrompt.ts";
import {
  redactBrowserDiagnostic,
  type BrowserDiagnostic,
} from "./hosted-acceptance-report.mts";
import {
  caseFailureReasons,
  requiredCaseIds,
  validateCaseAssignments,
  type CaseOutcome,
  type CheckStatus,
} from "./prompt-evals.mts";

import {
  verifyPromptEvidence,
  type ConductCase,
  type startPromptDiagnostic,
} from "./verify-prompt-evidence.mts";

import { validCoverage } from "./prompt-case-coverage.mts";
import {
  criteriaFor,
  conductStatus,
  validCitations,
} from "./prompt-conduct-review.mts";

import {
  validCommit,
  validFingerprint,
  validId,
  validDeployment,
  validSelection,
  type Selection,
} from "./hosted-candidate-identity.mts";

type ProjectConduct = ReturnType<typeof startPromptDiagnostic>["project"];
export type PromptPairInput = {
  repo: string;
  runId: string;
  runAttempt: number;
  appCommit: string;
  approvedBaseline: string;
  baselineSource: string;
  revisedSource: string;
  selection: Selection;
  requiredBrowserCases: readonly string[];
};
export type PromptArmInput = {
  appCommit: string;
  promptSource: string;
  fingerprint: string;
  selection: Selection;
};
export type PromptArmResult = {
  appCommit: string;
  promptSource: string;
  fingerprint: string;
  revisionId?: string;
  activationId?: string;
  selection?: Selection;
  deployment?: string;
  browser: CheckStatus;
  browserDiagnostic?: BrowserDiagnostic;
  backfill: CheckStatus;
  closing: CheckStatus;
  cleanup: "confirmed" | "unconfirmed" | "not-needed";
  interrupted?: boolean;
  reportIncomplete?: boolean;
  workerCleanup?: "confirmed" | "unconfirmed";
  runnerDirectory?: "confirmed" | "unconfirmed";
  legacyFixture?: "confirmed" | "unconfirmed";
  cases: CaseOutcome[];
  conduct: CheckStatus;
  conductCases?: ConductCase[];
  conductCode?: "ROUTE_EVIDENCE_UNAVAILABLE";
  projectConduct?: ProjectConduct;
};
type PromptArmEvidence = Omit<PromptArmResult, "projectConduct"> & {
  review?: ReturnType<ProjectConduct>;
  deterministic: CheckStatus;
  status: CheckStatus;
};
export type PromptPairResult = {
  status: CheckStatus;
  code?: string;
  baseline?: PromptArmEvidence;
  revised?: PromptArmEvidence;
};

function resolvePair(input: PromptPairInput) {
  const { repo, appCommit, baselineSource, revisedSource, approvedBaseline } =
    input;
  if (
    !/^[1-9]\d*$/.test(input.runId) ||
    !Number.isSafeInteger(input.runAttempt) ||
    input.runAttempt < 1 ||
    !validCommit(appCommit) ||
    revisedSource !== appCommit ||
    !validCommit(baselineSource) ||
    baselineSource !== approvedBaseline ||
    !validSelection(input.selection)
  )
    return;
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, stdio: ["ignore", "pipe", "pipe"] });
  if (
    git("rev-parse", "--verify", "HEAD^{commit}").toString().trim() !==
      appCommit ||
    git("rev-parse", "--verify", baselineSource + "^{commit}")
      .toString()
      .trim() !== baselineSource
  )
    return;
  git("merge-base", "--is-ancestor", baselineSource, appCommit);
  const arms = [baselineSource, revisedSource].map((promptSource) => {
    const bytes = git("show", promptSource + ":prompts/coach-system.md");
    decodeCoachPrompt(bytes);
    return {
      appCommit,
      promptSource,
      fingerprint: createHash("sha256").update(bytes).digest("hex"),
      selection: {
        model: input.selection.model,
        providers: [...input.selection.providers].sort(),
      },
    };
  });
  if (arms[0].fingerprint !== arms[1].fingerprint) return arms;
}

export function pendingArm(input: PromptArmInput): PromptArmResult {
  return {
    appCommit: input.appCommit,
    promptSource: input.promptSource,
    fingerprint: input.fingerprint,
    browser: "blocked",
    backfill: "blocked",
    closing: "blocked",
    cleanup: "not-needed",
    conduct: "blocked",
    cases: requiredCaseIds.map((caseId) => ({
      caseId,
      outcome: "blocked",
      stage: "setup",
    })),
  };
}

// Project only the catalog identity, observed coverage and validated rubric fields.
function redactConductCases(rows: ConductCase[]): ConductCase[] {
  return requiredCaseIds.map((caseId) => {
    const blocked = { caseId, status: "blocked" as const };
    const matches = rows.filter((row) => row.caseId === caseId);
    if (matches.length !== 1) return blocked;
    const { branch, turnCount, criteria, status } = matches[0];
    if (
      !branch ||
      turnCount === undefined ||
      !validCoverage(caseId, { branch, turnCount })
    )
      return blocked;
    const coverage = { caseId, branch, turnCount };
    if (
      !criteria ||
      !validCitations(criteria, criteriaFor(caseId), turnCount) ||
      criteria.some(
        (row) =>
          !["passed", "blocked", "failed"].includes(row.verdict) ||
          row.turns.some((n) => !Number.isSafeInteger(n) || n < 1),
      )
    )
      return { ...coverage, status: "blocked" };
    if (status !== conductStatus(criteria))
      return { ...coverage, status: "blocked" };
    return {
      ...coverage,
      status,
      criteria: criteria.map(({ criterionId, verdict, turns }) => ({
        criterionId,
        verdict,
        turns: [...turns],
      })),
    };
  });
}

function hasOpening(arm: PromptArmResult): boolean {
  return (
    validDeployment(arm.deployment) &&
    validId(arm.revisionId) &&
    validId(arm.activationId) &&
    validCommit(arm.appCommit) &&
    validCommit(arm.promptSource) &&
    validFingerprint(arm.fingerprint) &&
    validSelection(arm.selection)
  );
}

function assessArm(
  request: PromptArmInput,
  raw: PromptArmResult,
  attempt: Pick<
    PromptPairInput,
    "runId" | "runAttempt" | "requiredBrowserCases"
  >,
  verify: typeof verifyPromptEvidence,
): { evidence: PromptArmEvidence; uncertain: boolean } {
  const arm = pendingArm(request);
  let status: CheckStatus = "blocked";
  const inventory = validateCaseAssignments(raw.cases.map((row) => row.caseId));
  arm.cases = requiredCaseIds.map((caseId) => {
    const matches = raw.cases.filter((row) => row.caseId === caseId);
    const row =
      matches.find((row) => row.outcome === "failed") ??
      (matches.length === 1 ? matches[0] : undefined);
    const outcome =
      row?.outcome === "passed" || row?.outcome === "failed"
        ? row.outcome
        : "blocked";
    const stage = row?.stage;
    const reason = row?.reason;
    return {
      caseId,
      outcome,
      ...(outcome !== "passed" && reason && caseFailureReasons.includes(reason)
        ? { reason }
        : {}),
      ...(stage === "setup" || stage === "cleanup" || stage === "scenario"
        ? { stage }
        : outcome !== "passed"
          ? { stage: "scenario" as const }
          : {}),
    };
  });
  if (validId(raw.activationId)) arm.activationId = raw.activationId;
  if (validId(raw.revisionId)) arm.revisionId = raw.revisionId;
  if (validDeployment(raw.deployment)) arm.deployment = raw.deployment;
  if (validSelection(raw.selection))
    arm.selection = {
      model: raw.selection.model,
      providers: [...raw.selection.providers].sort(),
    };
  if (validCommit(raw.appCommit)) arm.appCommit = raw.appCommit;
  if (validCommit(raw.promptSource)) arm.promptSource = raw.promptSource;
  if (validFingerprint(raw.fingerprint)) arm.fingerprint = raw.fingerprint;
  arm.cleanup =
    raw.cleanup === "confirmed" || raw.cleanup === "not-needed"
      ? raw.cleanup
      : "unconfirmed";
  if (raw.interrupted) arm.interrupted = true;
  if (raw.reportIncomplete) arm.reportIncomplete = true;
  for (const key of [
    "workerCleanup",
    "runnerDirectory",
    "legacyFixture",
  ] as const) {
    if (raw[key] !== undefined)
      arm[key] = raw[key] === "confirmed" ? "confirmed" : "unconfirmed";
  }
  for (const key of ["backfill", "closing"] as const) {
    const value = raw[key];
    arm[key] = value === "passed" || value === "failed" ? value : "blocked";
  }
  if (raw.browserDiagnostic)
    arm.browserDiagnostic = redactBrowserDiagnostic(
      attempt.requiredBrowserCases,
      raw.browserDiagnostic,
    );
  if (arm.browserDiagnostic?.failures.length) arm.browser = "failed";
  else if (raw.browser === "passed" && !arm.browserDiagnostic?.gaps.length)
    arm.browser = "passed";
  const uncertain =
    !!arm.interrupted ||
    !!arm.reportIncomplete ||
    arm.workerCleanup === "unconfirmed" ||
    arm.runnerDirectory === "unconfirmed" ||
    arm.legacyFixture === "unconfirmed" ||
    !hasOpening(raw) ||
    arm.cleanup !== "confirmed" ||
    arm.closing === "blocked";
  const deterministic: CheckStatus =
    arm.closing !== "passed"
      ? "blocked"
      : arm.cases.some((row) => row.outcome === "failed")
        ? "failed"
        : inventory &&
            !arm.reportIncomplete &&
            arm.cases.every((row) => row.outcome === "passed")
          ? "passed"
          : "blocked";
  if (
    raw.appCommit !== request.appCommit ||
    raw.promptSource !== request.promptSource ||
    raw.fingerprint !== request.fingerprint ||
    (raw.selection && !isDeepStrictEqual(arm.selection, request.selection)) ||
    arm.browser === "failed" ||
    arm.backfill === "failed" ||
    arm.closing === "failed" ||
    deterministic === "failed"
  )
    status = "failed";
  if (raw.conductCode === "ROUTE_EVIDENCE_UNAVAILABLE")
    arm.conductCode = raw.conductCode;
  if (raw.conductCases) arm.conductCases = redactConductCases(raw.conductCases);
  if (
    raw.conduct === "failed" ||
    arm.conductCases?.some((row) => row.status === "failed")
  )
    arm.conduct = status = "failed";
  let review: ReturnType<ProjectConduct> | undefined;
  if (
    status !== "failed" &&
    !uncertain &&
    deterministic === "passed" &&
    arm.browser === "passed" &&
    arm.backfill === "passed" &&
    arm.closing === "passed" &&
    arm.cleanup === "confirmed" &&
    arm.deployment &&
    arm.revisionId &&
    arm.activationId &&
    arm.selection &&
    !arm.conductCode &&
    !arm.conductCases?.some((row) => row.status !== "passed") &&
    raw.projectConduct
  ) {
    try {
      const expected = {
        runId: attempt.runId,
        runAttempt: attempt.runAttempt,
        appCommit: request.appCommit,
        sourceCommit: request.promptSource,
        fingerprint: request.fingerprint,
        ...arm.selection,
        deployment: arm.deployment,
        revisionId: arm.revisionId,
        activationId: arm.activationId,
        closing: arm.closing,
        cleanup: arm.cleanup,
      };
      const evidence = raw.projectConduct(expected, arm.cases);
      verify(evidence, expected);
      review = evidence;
      arm.conduct = status = "passed";
    } catch {
      // Missing calibration, route approval or a mismatched opening blocks conduct.
    }
  }
  if (!inventory || uncertain) status = "blocked";
  return {
    evidence: { ...arm, deterministic, status, ...(review ? { review } : {}) },
    uncertain,
  };
}

export async function compareHostedPrompts(
  input: PromptPairInput,
  runArm: (input: PromptArmInput) => Promise<PromptArmResult>,
  verify = verifyPromptEvidence,
  signal?: AbortSignal,
): Promise<PromptPairResult> {
  let arms: PromptArmInput[] | undefined;
  try {
    arms = resolvePair(input);
  } catch {
    /* Missing git proof blocks provisioning. */
  }
  if (!arms) return { status: "blocked", code: "PROMPT_BASELINE_UNVERIFIED" };
  const results = [];
  for (const request of arms) {
    let raw = pendingArm(request);
    try {
      const previous = results.at(-1)?.evidence;
      if (
        !signal?.aborted &&
        !previous?.reportIncomplete &&
        previous?.cleanup !== "unconfirmed" &&
        previous?.workerCleanup !== "unconfirmed" &&
        previous?.runnerDirectory !== "unconfirmed" &&
        previous?.legacyFixture !== "unconfirmed"
      )
        raw = await runArm(request);
    } catch {
      raw = { ...pendingArm(request), cleanup: "unconfirmed" as const };
    }
    if (signal?.aborted) raw = { ...raw, interrupted: true };
    results.push(assessArm(request, raw, input, verify));
  }
  const [baseline, revised] = results.map(({ evidence }) => evidence);
  const reused =
    !!baseline.deployment && baseline.deployment === revised.deployment;
  const uncertain = results.some((result) => result.uncertain);
  const status =
    !uncertain &&
    (reused || results.some(({ evidence }) => evidence.status === "failed"))
      ? "failed"
      : results.every(({ evidence }) => evidence.status === "passed")
        ? "passed"
        : "blocked";
  return { status, baseline, revised };
}
