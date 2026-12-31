import { observedCoverage } from "./prompt-case-coverage.mts";
import {
  checkDiagnosticSuite,
  checkPromptSuite,
  collectPromptObservations,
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

export async function runPromptSuite(
  ctx: Omit<EvalContext, keyof ReviewHooks>,
  directory: string,
  { mode, includePilot, review }: SuiteOptions,
): Promise<SuiteResult> {
  const captures: CapturedTurn[] = [];
  const observations: PromptObservation[] = [];
  const context: EvalContext = {
    ...ctx,
    onCapture: (rows) => {
      captures.push(...rows);
    },
    onObservations: async (rows) => {
      observations.push(...rows);
    },
  };
  const outcome =
    mode === "strict"
      ? {
          cases: await checkPromptSuite(context, directory, { includePilot }),
          cleanupConfirmed: true,
        }
      : await checkDiagnosticSuite(context, directory);
  const result = { ...outcome, reviewCompleted: false };
  try {
    if (
      !validateCaseAssignments(result.cases.map((row) => row.caseId)) ||
      !result.cleanupConfirmed ||
      result.cases.some((row) => row.outcome !== "passed")
    )
      throw new Error("Incomplete prompt checks.");
    if (!includePilot) return result;
    if (new Set(ctx.fixtures.values()).size !== ctx.fixtures.size)
      throw new Error("Ambiguous fixtures.");
    if (mode === "comparison") {
      if (!review) return result;
      const caseRoles = new Set<string>(
        requiredCaseIds.filter((id) => id !== "failed-summary-retry"),
      );
      const pilot = new Map(
        [...ctx.fixtures].filter(([role]) => !caseRoles.has(role)),
      );
      await collectPromptObservations({ ...context, fixtures: pilot });
    }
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
