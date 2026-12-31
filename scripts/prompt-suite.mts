import { observedCoverage } from "./prompt-case-coverage.mts";
import {
  caseVerdict,
  collectPromptEvidence,
  loadPromptBrowser,
  retryOutcome,
  type CaseId,
  type CaseFailure,
  type ScenarioResult,
  requiredCaseIds,
  validateCapture,
  validateCaseAssignments,
  type CapturedTurn,
  type CaseOutcome,
  type EvalContext,
  type PromptObservation,
} from "./prompt-evals.mts";

export type ReviewHooks = {
  onCapture(rows: readonly CapturedTurn[]): void;
  onObservations(rows: readonly PromptObservation[]): Promise<void>;
};
export type SuiteOptions = {
  mode: "strict" | "comparison";
  includePilot: boolean;
  review?: ReviewHooks;
};
export type SuiteResult = {
  cases: CaseOutcome[];
  cleanupConfirmed: boolean;
  reviewCompleted: boolean;
};

export async function caseEvidence(
  ctx: EvalContext,
  { caseId, turns, failures }: ScenarioResult,
) {
  const account = ctx.fixtures.get(caseId);
  const accounts = [...ctx.fixtures.values()];
  if (!account || accounts.indexOf(account) !== accounts.lastIndexOf(account)) {
    const setup: CaseFailure = {
      caseId,
      outcome: "blocked",
      stage: "setup",
      reason: "capture-incomplete",
    };
    return { failures: [setup, ...failures] };
  }
  if (
    failures.some((f) => f.stage !== "cleanup") ||
    turns.some((t) => t.caseId !== caseId)
  )
    return { failures };
  const evidence = await collectPromptEvidence(
    { ...ctx, fixtures: new Map([[caseId, account]]) },
    turns,
    { includePilot: false },
  ).catch(() => undefined);
  return { failures, evidence };
}

export async function runPromptSuite(
  ctx: EvalContext,
  directory: string,
  { mode, includePilot, review }: SuiteOptions,
): Promise<SuiteResult> {
  const captures: CapturedTurn[] = [];
  const observations: PromptObservation[] = [];
  const { browserCaseIds, withPrivateBrowser, runScenarios } =
    await loadPromptBrowser();
  const retryId = "failed-summary-retry";
  if (!validateCaseAssignments([...browserCaseIds, retryId]))
    throw new Error("Incomplete prompt catalog.");
  const outcomes = new Map<CaseId, CaseOutcome>();
  const retry = caseVerdict({
    caseId: retryId,
    retry: retryOutcome(directory),
  });
  outcomes.set(retryId, retry);
  let cleanupConfirmed = true;
  if (mode === "comparison" || retry.outcome === "passed") {
    try {
      await withPrivateBrowser((browser, signal) =>
        runScenarios(ctx, browser, signal, async (scenario) => {
          if (scenario.failures.some((f) => f.stage === "cleanup"))
            cleanupConfirmed = false;
          const { evidence, failures } = await caseEvidence(ctx, scenario);
          const outcome = caseVerdict({
            ...scenario,
            failures,
            rows: evidence?.observations,
          });
          outcomes.set(scenario.caseId, outcome);
          if (evidence) {
            captures.push(...evidence.captures);
            observations.push(...evidence.observations);
          }
          return mode === "strict" && outcome.outcome !== "passed"
            ? "stop"
            : "continue";
        }),
      );
    } catch {
      // An interrupted browser or failed close cannot erase delivered verdicts.
      cleanupConfirmed = false;
    }
  }
  if (mode === "strict")
    console.log(
      "Prompt deterministic checks",
      JSON.stringify([...outcomes.values()]),
    );
  const result: SuiteResult = {
    cases: requiredCaseIds.map(
      (caseId) =>
        outcomes.get(caseId) ?? { caseId, outcome: "blocked", stage: "setup" },
    ),
    cleanupConfirmed,
    reviewCompleted: false,
  };
  try {
    if (
      !cleanupConfirmed ||
      result.cases.some((row) => row.outcome !== "passed")
    )
      throw new Error("Incomplete prompt checks.");
    if (!includePilot) return result;
    const caseRoles = new Set<string>(requiredCaseIds);
    const pilot = new Map(
      [...ctx.fixtures].filter(([role]) => !caseRoles.has(role)),
    );
    const evidence = await collectPromptEvidence(
      { ...ctx, fixtures: pilot },
      [],
    );
    captures.push(...evidence.captures);
    if (
      !validateCapture(captures, ctx.candidate.revisionId) ||
      observations.some((row) => !requiredCaseIds.includes(row.caseId)) ||
      requiredCaseIds.some(
        (id) =>
          !observedCoverage(
            id,
            observations.filter((row) => row.caseId === id),
          ),
      )
    )
      throw new Error("Incomplete prompt evidence.");
    if (review) {
      if (
        typeof review.onCapture !== "function" ||
        typeof review.onObservations !== "function"
      )
        throw new Error("Incomplete review hooks.");
      await review.onCapture(captures);
      await review.onObservations(observations);
      result.reviewCompleted = true;
    }
  } catch (error) {
    if (mode === "strict") throw error;
  }
  return result;
}
