import {
  requiredCaseIds,
  type CaseId,
  type CapturedTurn,
  type EvalContext,
  type PromptObservation,
} from "./prompt-evals.mts";
export const counts = {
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
  "failed-summary-retry": 0,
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
  "workout-request": 1,
} satisfies Record<CaseId, number>;
export function makeObservations(): PromptObservation[] {
  const observations = requiredCaseIds.flatMap((caseId) =>
    Array.from(
      { length: counts[caseId] },
      (_, index): PromptObservation => ({
        caseId,
        turn: index + 1,
        user: "private",
        assistant:
          caseId === "barrier-then-progress" && index === 1
            ? "20 minutes"
            : "private",
        writes: 0,
        steps: [
          {
            ordinal: 1,
            responseId: `private-${caseId}-${index + 1}`,
            finish: "stop",
            tools: [],
          },
        ],
        facts: { route: { required: [] } },
        assertions: [true],
      }),
    ),
  );
  const save = observations.find(
    (row) => row.caseId === "save-before-check-in",
  );
  if (!save) throw new Error();
  save.facts = {
    date: "2026-01-01",
    week: "2026-W01",
    knownMinutes: 40,
    receipts: 1,
    reviewed: true,
  };
  save.writes = 1;
  save.assistant = "40 minutes";
  save.steps = [
    {
      ordinal: 1,
      responseId: "private-save",
      finish: "tool-calls",
      tools: [{ name: "draftActivities", dates: ["2026-01-01"], code: "ok" }],
    },
    {
      ordinal: 2,
      responseId: "private-invitation",
      finish: "stop",
      tools: [],
    },
    {
      ordinal: 1,
      phase: "continuation",
      responseId: "private-read",
      finish: "tool-calls",
      tools: [{ name: "readReview", dates: [], week: "2026-W01", code: "ok" }],
    },
    { ...save.steps[0], ordinal: 2, phase: "continuation" },
  ];
  return observations;
}

export function makeSuiteInputs(duplicate = false) {
  const observations = makeObservations();
  const pilots = ["shared", "decisions", "reflections", "duration"];
  const roles = [
    ...pilots,
    ...requiredCaseIds.filter((id) => id !== "failed-summary-retry"),
  ];
  const fixtures = new Map(roles.map((role) => [role, `fictional-${role}`]));
  const candidate = {
    revisionId: "private",
    appCommit: "fictional",
    fingerprint: "fixture",
    model: "fake",
  };
  const capture = (
    role: string,
    turn: number,
    steps: CapturedTurn["steps"],
  ) => ({
    accountId: fixtures.get(role)!,
    recordId: fixtures.get(role)!,
    conversationId: "fictional",
    turnId: String(turn),
    revisionId: candidate.revisionId,
    steps,
  });
  const captures = observations.map((row) =>
    capture(row.caseId, row.turn, row.steps),
  );
  const pilotRows = pilots.map((role) =>
    capture(role, 1, [
      {
        ordinal: 1,
        responseId:
          duplicate && role === "shared"
            ? captures[0].steps[0].responseId
            : role,
        finish: "stop",
        tools: [],
      },
    ]),
  );
  const ctx: EvalContext = {
    candidate,
    fixtures,
    baseUrl: "https://fictional.example.test",
    accounts: Object.fromEntries(
      roles.map((role) => [
        role,
        {
          username: `${role}@fictional.example.test`,
          password: `disposable-${role}`,
        },
      ]),
    ),
    invoke: (name, args) =>
      name.endsWith("snapshot")
        ? null
        : [...captures, ...pilotRows].filter(
            (row) => "accountId" in args && args.accountId === row.accountId,
          ),
  };
  const turns = observations.map(({ steps: _, ...row }, i) => {
    const { recordId, conversationId, turnId } = captures[i];
    return { ...row, recordId, conversationId, turnId };
  });
  return { ctx, turns };
}
