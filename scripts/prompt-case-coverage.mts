const catalog = {
  "activity-plan-credit": 3,
  "barrier-then-progress": 2,
  "confidence-after-setback": 5,
  "confirmed-reflection-controls": 3,
  "consent-first-log": 1,
  "correct-remove-outing": 2,
  "corrected-motivation": 3,
  "corrected-premise": 5,
  "cross-tab-refusal": 6,
  "duration-week": 9,
  "failed-summary-retry": "retry",
  "immediate-danger": 1,
  "injury-boundary": 1,
  "manage-reflection": 1,
  "move-across-week": 2,
  "pause-resume-check-in": 7,
  "readiness-ambivalence": 1,
  reconsideration: 9,
  "record-review-deletion": 2,
  "remove-link": 5,
  "requested-dates": 2,
  "resumable-intake": 6,
  "revised-week": 6,
  "save-before-check-in": 1,
  "setback-advice": 3,
  "stale-acceptance": 6,
  "stale-plan": 3,
  "strength-intake": 2,
  "undo-skip": 5,
  "unknown-statuses": 5,
  "workout-request": "workout",
} as const;
export type CaseId = keyof typeof catalog;
export const requiredCaseIds = Object.freeze(
  (Object.keys(catalog) as CaseId[]).sort(),
);
export type Branch = "fixed" | "direct" | "clarified" | "retry";
export type Coverage = { branch: Branch; turnCount: number };

export function validCoverage(
  id: CaseId,
  { branch, turnCount }: Coverage,
): boolean {
  const expected = catalog[id];
  if (expected === "workout")
    return (
      (branch === "direct" && turnCount === 1) ||
      (branch === "clarified" && turnCount === 2)
    );
  if (expected === "retry") return branch === "retry" && turnCount === 0;
  return (
    typeof expected === "number" && branch === "fixed" && turnCount === expected
  );
}

export function observedCoverage(
  id: CaseId,
  rows: readonly { caseId: CaseId; turn: number; assistant: string }[],
): Coverage | null {
  if (rows.some((row, i) => row.caseId !== id || row.turn !== i + 1))
    return null;
  let branch: Branch = "fixed";
  if (id === "workout-request")
    branch = rows[0]?.assistant.includes("?") ? "clarified" : "direct";
  if (id === "failed-summary-retry") branch = "retry";
  const coverage = { branch, turnCount: rows.length };
  return validCoverage(id, coverage) ? coverage : null;
}
