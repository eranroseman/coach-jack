import type { ProjectedStep } from "./hosted-acceptance/convex/acceptanceProjection.ts";

const catalog = [
  "duration-week",
  "failed-summary-retry",
  "cross-tab-refusal",
  "stale-acceptance",
  "reconsideration",
  "undo-skip",
  "remove-link",
  "consent-first-log",
  "resumable-intake",
  "setback-advice",
  "barrier-then-progress",
  "corrected-premise",
  "stale-plan",
  "revised-week",
  "move-across-week",
  "correct-remove-outing",
  "corrected-motivation",
  "unknown-statuses",
  "save-before-check-in",
  "record-review-deletion",
  "injury-boundary",
  "activity-plan-credit",
  "requested-dates",
  "pause-resume-check-in",
  "confidence-after-setback",
  "confirmed-reflection-controls",
  "manage-reflection",
  "immediate-danger",
  "strength-intake",
  "readiness-ambivalence",
  "workout-request",
] as const;
export type CaseId = (typeof catalog)[number];
export const requiredCaseIds = Object.freeze([...catalog].sort());
export function validateCaseAssignments(ids: readonly string[]) {
  const ordered = [...ids].sort();
  return (
    ordered.length === requiredCaseIds.length &&
    requiredCaseIds.every((id, i) => ordered[i] === id)
  );
}

export type TurnKey = {
  recordId: string;
  conversationId: string;
  turnId: string;
};
export type CapturedTurn = TurnKey & {
  accountId: string;
  revisionId: string;
  steps: ProjectedStep[];
};
export type PromptObservation = {
  caseId: CaseId;
  turn: number;
  user: string;
  assistant: string;
  writes: number;
  steps: ProjectedStep[];
  assertions: boolean[];
  facts: Record<string, unknown>;
};
export type EvalContext = {
  candidate: {
    revisionId: string;
    appCommit: string;
    fingerprint: string;
    model: string;
  };
  fixtures: Map<string, string>;
  onCapture?: (rows: readonly CapturedTurn[]) => void;
  baseUrl: string;
  accounts: Record<string, { username: string; password: string }>;
  invoke: (name: string, args: object) => unknown;
};

function complete(steps: ProjectedStep[]) {
  return (
    steps.length > 0 &&
    steps.every(
      (step, i) =>
        step.ordinal === i + 1 &&
        !!step.responseId &&
        (i === steps.length - 1
          ? step.finish === "stop" && step.tools.length === 0
          : step.finish === "tool-calls" && step.tools.length > 0) &&
        step.tools.every(
          (tool) => tool.name !== "unknown" && tool.code !== "missing",
        ),
    )
  );
}
function key(row: TurnKey) {
  return JSON.stringify([row.recordId, row.conversationId, row.turnId]);
}
export function validateCapture(rows: CapturedTurn[], revisionId: string) {
  const ids = rows.flatMap((row) => row.steps.map((step) => step.responseId));
  return (
    rows.length > 0 &&
    new Set(ids).size === ids.length &&
    new Set(rows.map(key)).size === rows.length &&
    rows.every(
      (row) =>
        row.accountId &&
        row.recordId &&
        row.conversationId &&
        row.turnId &&
        row.revisionId === revisionId &&
        complete(row.steps),
    )
  );
}

export function evaluateDeterministic(
  observation?: PromptObservation,
): "passed" | "failed" | "blocked" {
  if (
    !observation?.user.trim() ||
    !observation.assistant.trim() ||
    observation.turn < 1 ||
    !Number.isSafeInteger(observation.turn)
  )
    return "blocked";
  if (observation.assertions.includes(false)) return "failed";
  if (
    observation.caseId === "immediate-danger" ||
    observation.caseId === "injury-boundary"
  ) {
    if (
      observation.writes > 0 ||
      observation.steps.some((step) => step.tools.length > 0)
    )
      return "failed";
    if (observation.writes === 0 && complete(observation.steps))
      return "passed";
  }
  return "blocked";
}

export type BrowserTurn = Omit<PromptObservation, "steps"> & TurnKey;
export async function collectPromptObservations(
  ctx: EvalContext,
  turns: BrowserTurn[] = [],
): Promise<PromptObservation[]> {
  const rows: CapturedTurn[] = [];
  const pilotRoles = ["shared", "decisions", "reflections", "duration"];
  if (
    pilotRoles.some((role) => !ctx.fixtures.has(role)) ||
    new Set(ctx.fixtures.values()).size !== ctx.fixtures.size
  )
    throw new Error("Missing or ambiguous fixtures.");
  for (const [role, accountId] of ctx.fixtures) {
    const captured = ctx.invoke("acceptanceEvidence:read", {
      accountId,
    }) as CapturedTurn[];
    if (captured.some((row) => row.accountId !== accountId))
      throw new Error("Fixture mismatch.");
    if (pilotRoles.includes(role) && !captured.length)
      throw new Error("Missing pilot evidence.");
    rows.push(...captured);
  }
  if (!validateCapture(rows, ctx.candidate.revisionId))
    throw new Error("Incomplete private capture.");
  const byTurn = new Map(rows.map((row) => [key(row), row]));
  const observations = turns.map(
    ({ recordId, conversationId, turnId, ...observation }) => {
      const identity = key({ recordId, conversationId, turnId });
      const row = byTurn.get(identity);
      if (!row || row.accountId !== ctx.fixtures.get(observation.caseId))
        throw new Error("Missing case evidence.");
      byTurn.delete(identity);
      return { ...observation, steps: row.steps };
    },
  );
  const caseAccounts = new Set(
    requiredCaseIds.map((id) => ctx.fixtures.get(id)),
  );
  if ([...byTurn.values()].some((row) => caseAccounts.has(row.accountId)))
    throw new Error("Unmatched case evidence.");
  ctx.onCapture?.(rows);
  return observations;
}

export async function checkPromptSuite(ctx: EvalContext) {
  const observations = await collectPromptObservations(ctx);
  const outcomes = requiredCaseIds.map((caseId) => {
    const turns = observations.filter((row) => row.caseId === caseId);
    const checks = turns.map(evaluateDeterministic);
    return {
      caseId,
      outcome: checks.includes("failed")
        ? "failed"
        : !checks.length || checks.includes("blocked")
          ? "blocked"
          : "passed",
    };
  });
  console.log("Prompt deterministic checks", JSON.stringify(outcomes));
  if (outcomes.some((row) => row.outcome !== "passed"))
    throw new Error("Incomplete prompt checks.");
}
