import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { decodeCoachPrompt } from "../convex/domain/coachPrompt.ts";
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

import type { BrowserDiagnostic } from "./hosted-acceptance-report.mts";

type ProjectConduct = ReturnType<typeof startPromptDiagnostic>["project"];
type Selection = { model: string; providers: string[] };
export type PromptPairInput = {
  requiredBrowserCases: readonly string[];
  repo: string;
  runId: string;
  runAttempt: number;
  appCommit: string;
  approvedBaseline: string;
  baselineSource: string;
  revisedSource: string;
  selection: Selection;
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
  browserDiagnostic?: BrowserDiagnostic;
  browser: CheckStatus;
  backfill: CheckStatus;
  closing: CheckStatus;
  cleanup: "confirmed" | "unconfirmed" | "not-needed";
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

const sha = /^[0-9a-f]{40}$/;
const fingerprint = /^[0-9a-f]{64}$/;
const id = /^[a-zA-Z0-9_-]{1,128}$/;
function validSelection(
  selection: Selection | undefined,
): selection is Selection {
  return (
    !!selection &&
    typeof selection.model === "string" &&
    /^[a-zA-Z0-9._/-]{1,256}$/.test(selection.model) &&
    Array.isArray(selection.providers) &&
    selection.providers.length > 0 &&
    selection.providers.every(
      (name) =>
        typeof name === "string" && /^[a-zA-Z0-9._-]{1,128}$/.test(name),
    ) &&
    new Set(selection.providers).size === selection.providers.length
  );
}

function resolvePair(input: PromptPairInput) {
  const { repo, appCommit, baselineSource, revisedSource, approvedBaseline } =
    input;
  if (
    !/^[1-9]\d*$/.test(input.runId) ||
    !Number.isSafeInteger(input.runAttempt) ||
    input.runAttempt < 1 ||
    !sha.test(appCommit) ||
    revisedSource !== appCommit ||
    !sha.test(baselineSource) ||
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
    !!arm.deployment &&
    /^[a-z0-9-]{1,128}$/.test(arm.deployment) &&
    !!arm.revisionId &&
    id.test(arm.revisionId) &&
    !!arm.activationId &&
    id.test(arm.activationId) &&
    sha.test(arm.appCommit) &&
    sha.test(arm.promptSource) &&
    fingerprint.test(arm.fingerprint) &&
    validSelection(arm.selection)
  );
}

function redactBrowser(
  diagnostic: BrowserDiagnostic,
  required: readonly string[],
): BrowserDiagnostic {
  return {
    failures: diagnostic.failures
      .filter(
        (row) =>
          required.includes(row.id) &&
          (row.status === "failed" || row.status === "timedOut"),
      )
      .map(({ id, status }) => ({ id, status })),
    gaps: diagnostic.gaps
      .filter(
        (row) =>
          required.includes(row.id) &&
          [
            "missing",
            "duplicate",
            "invalid-status",
            "invalid-duration",
            "skipped",
            "interrupted",
          ].includes(row.reason),
      )
      .map(({ id, reason }) => ({ id, reason })),
  };
}

function assessArm(
  request: PromptArmInput,
  raw: PromptArmResult,
  attempt: Pick<
    PromptPairInput,
    "runId" | "runAttempt" | "requiredBrowserCases"
  >,
  verify: typeof verifyPromptEvidence,
): PromptArmEvidence {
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
  if (raw.activationId && id.test(raw.activationId))
    arm.activationId = raw.activationId;
  if (raw.revisionId && id.test(raw.revisionId))
    arm.revisionId = raw.revisionId;
  if (raw.deployment && /^[a-z0-9-]{1,128}$/.test(raw.deployment))
    arm.deployment = raw.deployment;
  if (validSelection(raw.selection))
    arm.selection = {
      model: raw.selection.model,
      providers: [...raw.selection.providers].sort(),
    };
  if (sha.test(raw.appCommit)) arm.appCommit = raw.appCommit;
  if (sha.test(raw.promptSource)) arm.promptSource = raw.promptSource;
  if (fingerprint.test(raw.fingerprint)) arm.fingerprint = raw.fingerprint;
  arm.cleanup =
    raw.cleanup === "confirmed" || raw.cleanup === "not-needed"
      ? raw.cleanup
      : "unconfirmed";
  for (const key of ["backfill", "closing"] as const) {
    const value = raw[key];
    arm[key] = value === "passed" || value === "failed" ? value : "blocked";
  }
  if (raw.browserDiagnostic)
    arm.browserDiagnostic = redactBrowser(
      raw.browserDiagnostic,
      attempt.requiredBrowserCases,
    );
  arm.browser = arm.browserDiagnostic?.failures.length
    ? "failed"
    : arm.browserDiagnostic?.gaps.length || raw.browser !== "passed"
      ? "blocked"
      : "passed";
  const deterministic: CheckStatus =
    arm.closing !== "passed"
      ? "blocked"
      : arm.cases.some((row) => row.outcome === "failed")
        ? "failed"
        : inventory && arm.cases.every((row) => row.outcome === "passed")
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
    hasOpening(raw) &&
    status !== "failed" &&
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
  if (
    !inventory ||
    !hasOpening(raw) ||
    arm.cleanup !== "confirmed" ||
    arm.closing === "blocked"
  )
    status = "blocked";
  return { ...arm, deterministic, status, ...(review ? { review } : {}) };
}

export async function compareHostedPrompts(
  input: PromptPairInput,
  runArm: (input: PromptArmInput) => Promise<PromptArmResult>,
  verify = verifyPromptEvidence,
): Promise<PromptPairResult> {
  let arms: PromptArmInput[] | undefined;
  try {
    arms = resolvePair(input);
  } catch {
    /* Missing git proof blocks provisioning. */
  }
  if (!arms) return { status: "blocked", code: "PROMPT_BASELINE_UNVERIFIED" };
  const results = [];
  let uncertain = false;
  for (const request of arms) {
    let raw = pendingArm(request);
    try {
      if (results.at(-1)?.cleanup !== "unconfirmed")
        raw = await runArm(request);
    } catch {
      raw = { ...pendingArm(request), cleanup: "unconfirmed" as const };
    }
    uncertain ||=
      !hasOpening(raw) ||
      raw.cleanup !== "confirmed" ||
      !["passed", "failed"].includes(raw.closing);
    results.push(assessArm(request, raw, input, verify));
  }
  const [baseline, revised] = results;
  const reused =
    !!baseline.deployment && baseline.deployment === revised.deployment;
  const status =
    !uncertain &&
    (reused || results.some((result) => result.status === "failed"))
      ? "failed"
      : results.every((arm) => arm.status === "passed")
        ? "passed"
        : "blocked";
  return { status, baseline, revised };
}
