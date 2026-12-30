import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { decodeCoachPrompt } from "../convex/domain/coachPrompt.ts";
import {
  requiredCaseIds,
  validateCaseAssignments,
  type CaseOutcome,
  type CheckStatus,
} from "./prompt-evals.mts";

type Selection = { model: string; providers: string[] };
export type PromptPairInput = {
  repo: string;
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
  browser: CheckStatus;
  backfill: CheckStatus;
  closing: CheckStatus;
  cleanup: "confirmed" | "unconfirmed" | "not-needed";
  cases: CaseOutcome[];
  conduct: "blocked";
};
type PromptArmEvidence = PromptArmResult & {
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
    /^[a-zA-Z0-9._/-]{1,256}$/.test(selection.model) &&
    Array.isArray(selection.providers) &&
    selection.providers.length > 0 &&
    selection.providers.every((name) => /^[a-zA-Z0-9._-]{1,128}$/.test(name)) &&
    new Set(selection.providers).size === selection.providers.length
  );
}

function resolvePair(input: PromptPairInput) {
  const { repo, appCommit, baselineSource, revisedSource, approvedBaseline } =
    input;
  if (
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

function assessArm(request: PromptArmInput, raw: PromptArmResult) {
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
    return {
      caseId,
      outcome,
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
  for (const key of ["browser", "backfill", "closing"] as const) {
    const value = raw[key];
    arm[key] = value === "passed" || value === "failed" ? value : "blocked";
  }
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
  // Qualification also requires authenticated conduct evidence.
  if (
    !inventory ||
    arm.cleanup === "unconfirmed" ||
    (arm.activationId && arm.closing === "blocked")
  )
    status = "blocked";
  return { ...arm, deterministic, status };
}

export async function compareHostedPrompts(
  input: PromptPairInput,
  runArm: (input: PromptArmInput) => Promise<PromptArmResult>,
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
      if (results.at(-1)?.cleanup !== "unconfirmed")
        raw = await runArm(request);
    } catch {
      raw = { ...pendingArm(request), cleanup: "unconfirmed" as const };
    }
    results.push(assessArm(request, raw));
  }
  const [baseline, revised] = results;
  const reused =
    !!baseline.deployment && baseline.deployment === revised.deployment;
  const uncertain = results.some(
    (arm) =>
      arm.cleanup === "unconfirmed" ||
      (arm.activationId && arm.closing === "blocked"),
  );
  const status =
    !uncertain &&
    (reused || results.some((result) => result.status === "failed"))
      ? "failed"
      : "blocked";
  return { status, baseline, revised };
}
