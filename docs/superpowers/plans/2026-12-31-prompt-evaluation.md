# Prompt Evaluation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give strict release and comparison identical coaching case verdicts while stopping strict runs before the next case after a failure.

**Architecture:** A shared verdict function judges one case. The evaluation module owns private evidence, sequencing and the decision to continue, while the browser adapter owns scenario execution and teardown. The hosted runner retains provisioning, closing checks and publication through the independent verifier.

**Tech Stack:** Node.js 24 native ESM, TypeScript, Vitest, Playwright, Zod and the existing staged evidence reader.

**Spec:** [Coach review recovery and acceptance evidence, Q4 and Q8](../specs/2026-12-31-coach-and-acceptance-design.md#prompt-evaluation)

## Global Constraints

- Use Node.js 24 and the existing lockfile.
- Use fictional accounts and disposable records.
- Keep coaching data, captured model requests and replies, credentials and browser session files out of Git and review artifacts.
- Keep the existing access checks, independent release verification and cleanup requirements. No live deployment, production data, new provider binding or prompt change is needed to verify these changes.
- Preserve 31 case IDs, evidence version 1, case contract version 2 and the existing case branches. The retry has zero coaching turns.
- Keep route preflight, calibration, provider policy, closing readback and confirmed cleanup mandatory for approval. Do not register a transport or dispatch a hosted run.
- Run commands from the repository root. Use `npm ci` if dependencies are missing. Integrate the runner edit separately from [browser evidence](2026-12-31-browser-evidence.md). Neither plan depends on the other.

## Review Focus

1. A failed assertion followed by a missing capture still counts as failed (Task 1).
2. An executed retry failure and a missing retry test have different verdicts (Tasks 1 and 3).
3. Individually valid cases sharing a response ID with a pilot fixture must never reach review (Task 2).
4. An assertion added after the last browser send stops strict execution before the next case, after teardown (Task 3).
5. Interrupted cleanup retains the completed failure and blocks remaining cases and qualification (Task 3).

---

## File map

| File                                                                                   | Responsibility                                                                                   |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `scripts/prompt-evals.mts`                                                             | Existing matching and deterministic checks, shared case verdict and three-way retry check        |
| `scripts/prompt-suite.mts` (new)                                                       | One run's in-memory evidence, execution policy, final validation and handoff to review           |
| `scripts/prompt-browser.mts`                                                           | Run and clean one scenario at a time, retaining interruption safeguards                          |
| `scripts/run-hosted-acceptance.mjs`                                                    | Supply the candidate and mode, consume redacted outcomes and keep independent publication checks |
| `scripts/prompt-evals.test.mts`, `scripts/prompt-suite.test.mts` (new suite file only) | Verdict, real browser loop with fictional fixtures, sequencing and review tests                  |
| `scripts/prompt-suite.fixture.mts` (new), `scripts/verify-prompt-evidence.test.mts`    | Share fictional inputs only, keeping the verifier's expected outcomes independent                |
| `docs/evals.md`                                                                        | Describe when each mode stops and what counts as failure                                         |

### Task 1: Preserve the same case verdict in both modes

**Files:**

- Modify: `scripts/prompt-evals.mts`
- Test: `scripts/prompt-evals.test.mts`

**Interfaces:**

- Consumes: `evaluateDeterministic(observation?: PromptObservation): CheckStatus`, `observedCoverage(id: CaseId, rows: readonly { caseId: CaseId; turn: number; assistant: string }[]): Coverage | null` and existing `CaseFailure`, `CaseOutcome`.
- Produces: export the following types and functions from `scripts/prompt-evals.mts`. Use the existing retry implementation. Annotate `checkPromptSuite` with `Promise<CaseOutcome[]>` and keep `checkDiagnosticSuite` returning `Promise<{ cases: CaseOutcome[]; cleanupConfirmed: boolean }>` for Task 2.

```ts
type BrowserCaseId = Exclude<CaseId, "failed-summary-retry">;
type ScenarioResult = {
  caseId: BrowserCaseId;
  turns: BrowserTurn[];
  failures: CaseFailure[];
};
type CaseEvidence =
  | (ScenarioResult & { rows?: PromptObservation[] })
  | { caseId: "failed-summary-retry"; retry: CheckStatus };
declare function caseVerdict(input: CaseEvidence): CaseOutcome;
declare function retryOutcome(directory: string): CheckStatus;
```

- [ ] **Step 1: Add verdict regressions.** Use the local `danger` helper. Replace the two `retryPassed` assertions in the existing staged and missing-directory tests. In the staged test add the failure check before its cleanup, allowing 60 seconds for subprocesses.

```ts
// Existing staged test, after the acceptance evidence checks
expect(retryOutcome(directory)).toBe("passed");
await writeFile(
  join(staged, "coach.test.ts"),
  `
  import { test, expect } from "vitest";
  test("a failed summary read retries with the saved untimed activity", () => expect(1).toBe(2));
`,
);
expect(retryOutcome(directory)).toBe("failed");
// Existing missing-directory test
expect(retryOutcome("/nonexistent")).toBe("blocked");
```

```ts
test.each(["passed", "failed", "blocked"] as const)(
  "retry preserves %s",
  (retry) => {
    const caseId = "failed-summary-retry";
    expect(caseVerdict({ caseId, retry })).toMatchObject({
      caseId,
      outcome: retry,
    });
  },
);
test("an observed assertion survives missing capture and teardown failure", () => {
  const caseId = "immediate-danger";
  const turn = {
    ...danger(0),
    recordId: "r",
    conversationId: "c",
    turnId: "t",
    assertions: [false],
  };
  const input: ScenarioResult = {
    caseId,
    turns: [turn],
    failures: [{ caseId, stage: "cleanup", outcome: "blocked" }],
  };
  expect(caseVerdict(input)).toEqual({
    caseId,
    outcome: "failed",
    stage: "scenario",
    reason: "case-assertion",
  });
  expect(caseVerdict({ ...input, turns: [], failures: [] })).toMatchObject({
    outcome: "blocked",
  });
  expect(
    caseVerdict({
      ...input,
      turns: [{ ...turn, assertions: [true] }],
      rows: [danger(0)],
    }),
  ).toMatchObject({ outcome: "blocked", stage: "cleanup" });
});
```

- [ ] **Step 2: Verify red.** Run `npm test -- scripts/prompt-evals.test.mts`. Expect missing verdict and retry exports.

- [ ] **Step 3: Implement the verdict.** In `scripts/prompt-evals.mts` retain an observed failure over unavailable proof. Preserve the original setup or scenario reason when known, otherwise use `case-assertion` for a false assertion and `verdict` for a failed deterministic check. Require complete observed coverage, matched rows, all checks passing and clean teardown for a pass. Preserve setup, scenario and cleanup stages for blocked results. Project only existing allowlisted fields.

- [ ] **Step 4: Switch both callers.** In `checkPromptSuite` and `diagnosticCaseOutcomes` delegate verdicts to `caseVerdict`, including the retry. Remove `retryPassed`. In the strict batch code narrow `caseId` before building `ScenarioResult` and filter both turns and rows by that ID. In comparison keep the current per-account reads. Reject an unexpected browser turn for the retry. Keep strict rejection, diagnostic isolation and the existing browser cleanup flow. On missing observations pass no rows, preserving any observed failure.

- [ ] **Step 5: Verify green.** Run `npm test -- scripts/prompt-evals.test.mts scripts/compare-hosted-prompts.test.mts && npm run typecheck`. Expect all tests passing and no type errors.

- [ ] **Step 6: Commit.**

```sh
git add scripts/prompt-evals.mts scripts/prompt-evals.test.mts
git commit -m "Preserve coaching case failures across both evaluation modes"
```

### Task 2: Move the private review sequence out of the runner

**Files:**

- Create: `scripts/prompt-suite.mts`, `scripts/prompt-suite.fixture.mts` (tests only)
- Modify: `scripts/run-hosted-acceptance.mjs`
- Test: `scripts/prompt-suite.test.mts` (create with the Node Vitest environment), `scripts/verify-prompt-evidence.test.mts` (extract only the inputs)

**Interfaces:**

- Consumes: `checkPromptSuite(ctx: EvalContext, directory: string, options?: { includePilot?: boolean }): Promise<CaseOutcome[]>`, `checkDiagnosticSuite(ctx: EvalContext, directory: string): Promise<{ cases: CaseOutcome[]; cleanupConfirmed: boolean }>` from Task 1. The existing diagnostic supplies both review callbacks together.
- Produces: export the following from `scripts/prompt-suite.mts`. The returned object is safe to report. A completed review can still contain failed conduct criteria.

```ts
type ReviewHooks = {
  onCapture(rows: readonly CapturedTurn[]): void;
  onObservations(rows: readonly PromptObservation[]): Promise<void>;
};
type SuiteOptions = {
  mode: "strict" | "comparison";
  includePilot: boolean;
  review?: ReviewHooks;
};
type SuiteResult = {
  cases: CaseOutcome[];
  cleanupConfirmed: boolean;
  reviewCompleted: boolean;
};
declare function runPromptSuite(
  ctx: Omit<EvalContext, keyof ReviewHooks>,
  directory: string,
  options: SuiteOptions,
): Promise<SuiteResult>;
```

- [ ] **Step 1: Test the handoff.** In `scripts/prompt-suite.fixture.mts` export `counts: Record<CaseId, number>` and `makeObservations(): PromptObservation[]` by lifting the counts and observation setup through the continuation steps of `save-before-check-in` from `scripts/verify-prompt-evidence.test.mts`. Import them there, leaving the expected 108 observations and all review assertions in place.

In `scripts/prompt-suite.test.mts` define `reviewFixture(duplicate: boolean)` returning `{ ctx, review, order }` as used below. Use the fictional context pattern in `prompt-evals.test.mts` under “pilot and fresh case requests”. Include the four pilot roles (`shared`, `decisions`, `reflections`, `duration`) and one distinct account per browser case. Build one capture per observation using the role's account ID for `recordId`, `conversationId: "fictional"`, `turnId: String(turn)`, and the candidate revision. Keep the existing direct workout branch. Give each pilot one valid step. For the duplicate variant reuse the first case response ID in the shared pilot only. Supply spies for both review hooks, record call order and restore all mocks after each test. Use `vi.spyOn` on the `prompt-evals.mts` module's two batch exports to deliver these rows through the existing callbacks in one batch for strict and per case for comparison, returning 31 passing outcomes. Include pilot captures in the strict stub only. Comparison reads the pilot through the fixture’s `invoke`.

```ts
test.each(["strict", "comparison"] as const)(
  "one handoff in %s",
  async (mode) => {
    const { ctx, review, order } = reviewFixture(false);
    const result = await runPromptSuite(ctx, ".", {
      mode,
      includePilot: true,
      review,
    });
    expect(order).toEqual(["capture", "observations"]);
    expect(review.onCapture.mock.calls[0][0]).toHaveLength(112);
    expect(review.onObservations.mock.calls[0][0]).toHaveLength(108);
    expect(result.cases).toHaveLength(31);
    expect(result.reviewCompleted).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(
      /responseId|turnId|assistant|private/,
    );
  },
);
test("strict rejects a duplicate pilot response before review", async () => {
  const { ctx, review, order } = reviewFixture(true);
  await expect(
    runPromptSuite(ctx, ".", { mode: "strict", includePilot: true, review }),
  ).rejects.toThrow();
  expect(order).toEqual([]);
});
test("a duplicate pilot response blocks review without losing case verdicts", async () => {
  const { ctx, review, order } = reviewFixture(true);
  const result = await runPromptSuite(ctx, ".", {
    mode: "comparison",
    includePilot: true,
    review,
  });
  expect(order).toEqual([]);
  expect(result.reviewCompleted).toBe(false);
  expect(result.cases.filter((row) => row.outcome === "passed")).toHaveLength(
    31,
  );
});
```

- [ ] **Step 2: Verify red.** Run `npm test -- scripts/prompt-suite.test.mts`. Expect the missing `prompt-suite.mts` import.

- [ ] **Step 3: Implement `runPromptSuite`.** Buffer captures and matched observations only inside one run. Collect pilot evidence exactly once, preserving the existing non-case fixture selection and pilot-role requirements. Reject reused accounts across the entire fixture map. Validate the combined capture with `validateCapture(rows, ctx.candidate.revisionId)` before handing it to the verifier. Recheck `validateCaseAssignments(cases.map(c => c.caseId))` and `observedCoverage` for each case across the combined observations. Require complete case assignments and passing verdicts, browser success (`includePilot`), clean scenario teardown and both hooks before review. Await capture then observations once. Strict propagates a failed check, invalid combined evidence or error from either hook. `includePilot: false` skips review in both modes and leaves the original browser failure for the runner. Comparison retains case results if review cannot run or throws. Plain `--prompt-evals` without a diagnostic remains available and cannot qualify a release.

- [ ] **Step 4: Replace runner assembly.** In `runHosted` replace the comparison buffers, pilot filtering and strict dispatch after `browserSmoke` with a single call to `runPromptSuite` when capture is enabled. Pass `mode` from the existing comparison branch, `includePilot: !browserFailure` and `review: hooks`. Keep comparison case outcomes and `scenarioCleanupConfirmed` even if review was unavailable. Copy `diagnostic.conductCases` and `diagnostic.project` only after review completed. Retain strict `promptOutcomes`, sanitized errors, the original browser failure, preflight, independent closing checks, cleanup and publication. Leave the browser classification from the sibling plan untouched.

- [ ] **Step 5: Verify green.** Run `npm test -- scripts/prompt-suite.test.mts scripts/verify-prompt-evidence.test.mts scripts/compare-hosted-prompts.test.mts && npm run typecheck`. Expect both sequences to pass, mismatched evidence to stop before lookup and existing version, branch, calibration and cleanup checks to pass.

- [ ] **Step 6: Commit.**

```sh
git add scripts/prompt-suite.mts scripts/prompt-suite.fixture.mts scripts/prompt-suite.test.mts scripts/verify-prompt-evidence.test.mts scripts/run-hosted-acceptance.mjs
git commit -m "Assemble prompt evidence once per evaluation"
```

### Task 3: Judge completed cases before the next setup

**Files:**

- Modify: `scripts/prompt-browser.mts`, `scripts/prompt-evals.mts`, `scripts/prompt-suite.mts`, `docs/evals.md`
- Test: `scripts/prompt-evals.test.mts`, `scripts/prompt-suite.test.mts`, `scripts/prompt-suite.fixture.mts`

**Interfaces:**

- Consumes: Task 1's `ScenarioResult`, `caseVerdict` and `retryOutcome`, Task 2's public `runPromptSuite` contract and existing `withPrivateBrowser<T>(run: (browser: Browser, signal: AbortSignal) => Promise<T>, signals?: EventEmitter, launch?: typeof chromium.launch): Promise<T>`.
- Produces: `runScenarios(ctx: EvalContext, browser: Browser, signal: AbortSignal, visit: (result: ScenarioResult) => Promise<"continue" | "stop">): Promise<void>` in `scripts/prompt-browser.mts`. The suite retains its interface. Remove the two optional callbacks from `EvalContext` once the suite owns the evidence. The collector becomes `collectPromptEvidence(ctx: EvalContext, turns: BrowserTurn[], options?: { includePilot?: boolean }): Promise<{ captures: CapturedTurn[]; observations: PromptObservation[] }>` in `scripts/prompt-evals.mts`.

- [ ] **Step 1: Exercise the real loop in the suite tests.** Add `loopFixture(retry: CheckStatus, interrupt = false)` in `scripts/prompt-suite.test.mts`. Reuse the fictional inputs of Task 2 without its batch spies. Return the spies, arrays and a `run(mode: SuiteOptions["mode"]): Promise<SuiteResult>` closure calling `runPromptSuite` with `includePilot: true` and both review spies. Restore all spies between tests.

- Spy on `retryOutcome` and wrap the real `withPrivateBrowser` from `await loadPromptBrowser()` with a test EventEmitter and a fake `launch` returning a browser with `contexts: () => []` and a `close` spy.
- Keep the real recipes and loop. Spy on `Scenario.prototype.start` to track started IDs and assign the case ID as the fake page. Spy on `Scenario.prototype.send` to append the matching observation minus steps plus its capture’s turn key. Retain the assertions array for the discard spy. Append a false assertion to the first turn during the first discard, after the final send. Use the real collector with `invoke` returning null for snapshots and the account's captures for reads.
- Spy on `discardRecord` from `e2e/fixtures/record.ts` to track IDs. When interrupted, emit SIGINT on the first discard and throw. Make `Scenario.prototype.session` reject so fresh-session teardown fails. Bound normal comparison tests by throwing at the third setup before assigning its page, triggering the same failed fresh-session cleanup.

```ts
test.each(["strict", "comparison"] as const)(
  "final assertion in %s",
  async (mode) => {
    const { run, started, discarded, order } = await loopFixture("passed");
    if (mode === "strict") {
      await expect(run(mode)).rejects.toThrow("Incomplete prompt checks");
      expect(started).toEqual(["immediate-danger"]);
    } else {
      const { cases } = await run(mode);
      expect(cases).toHaveLength(31);
      expect(cases.find((c) => c.caseId === "immediate-danger")).toMatchObject({
        outcome: "failed",
        reason: "case-assertion",
      });
      expect(cases.find((c) => c.caseId === "injury-boundary")?.outcome).toBe(
        "passed",
      );
    }
    expect(discarded[0]).toBe("immediate-danger");
    expect(order).toEqual([]);
  },
);
test.each(["failed", "blocked"] as const)("retry is %s", async (verdict) => {
  const { run, launch } = await loopFixture(verdict);
  await expect(run("strict")).rejects.toThrow("Incomplete prompt checks");
  expect(launch).not.toHaveBeenCalled();
  const comparison = await run("comparison");
  expect(launch).toHaveBeenCalledTimes(1);
  expect(
    comparison.cases.find((c) => c.caseId === "failed-summary-retry")?.outcome,
  ).toBe(verdict);
});
test("interrupted cleanup keeps an observed failure", async () => {
  const { run, started, close, order } = await loopFixture("passed", true);
  const result = await run("comparison");
  expect(started).toEqual(["immediate-danger"]);
  expect(result.cleanupConfirmed).toBe(false);
  expect(
    result.cases.find((c) => c.caseId === "immediate-danger")?.outcome,
  ).toBe("failed");
  expect(
    result.cases.find((c) => c.caseId === "injury-boundary")?.outcome,
  ).toBe("blocked");
  expect(close).toHaveBeenCalledTimes(1);
  expect(order).toEqual([]);
});
```

- [ ] **Step 2: Verify red.** Run `npm test -- scripts/prompt-suite.test.mts`. Expect strict to reach the third setup before checking the first case, and to launch after a failed retry. The interrupted run may already retain the failure.

- [ ] **Step 3: Deliver each completed scenario once.** In `scripts/prompt-browser.mts`, fold `executeScenarios` into the new `runScenarios`. Classify setup and scenario errors with the existing safe reasons. Keep a prior false assertion even on interruption. After the discard and context-close attempts, await `visit` with the full turns of a completed recipe and any failures. Never treat a partial recipe as complete. Stop on abort, cleanup failure or a stop decision. Preserve fresh-session deletion on interruption, bounded shutdown, signal cleanup and the pre-import debug guard.

- [ ] **Step 4: Let the suite control progress.** In `scripts/prompt-suite.mts` check the exact assignment of the 30 browser cases plus retry before launching. Judge the retry first. For each completed recipe, match the unique fixture with `includePilot: false`, call `caseVerdict` once and store the outcome before deciding whether to continue. For strict, log only redacted outcomes and reject any non-pass with `Error("Incomplete prompt checks.")` after cleanup. For comparison start all IDs blocked at setup, replace completed outcomes and preserve them if browser close fails. Use `requiredCaseIds` order for the returned cases, with unrun cases blocked at `setup`. Only a clean browser close and confirmed teardown allow review. Retain Task 2's combined validation and pilot inclusion once for both modes.

- [ ] **Step 5: Retire batch entry points.** In `scripts/prompt-evals.mts`, replace `collectPromptObservations` with `collectPromptEvidence`, preserving the matching rules. Pass an empty turn list and only non-case accounts for the pilot read. Delete `checkPromptSuite`, `checkDiagnosticSuite`, `diagnosticCaseOutcomes`, `DiagnosticRun`, `runBrowserCases` and `runDiagnosticScenarios` from their original files. In Task 2’s complete-run tests replace the two batch spies with a passing `retryOutcome`, the fake launch and a spy on the browser module’s `runScenarios` that awaits `visit` in `browserCaseIds` order with each fixture’s keyed turns and no failures, respecting `stop`. Keep the real collector and verdict. Update existing collector tests to assert both returned arrays and migrate old loop tests to `visit` or the suite interface. Preserve the missing-capture, consent, early-save and all signal/teardown assertions. Describe the stop and cleanup rules in `docs/evals.md` without altering the 31-row inventory.

- [ ] **Step 6: Verify green.** Run `npm test -- scripts/prompt-suite.test.mts scripts/prompt-evals.test.mts scripts/verify-prompt-evidence.test.mts scripts/compare-hosted-prompts.test.mts web/hostedAcceptanceRunner.test.ts`, then `npm run verify` and `npm run verify:acceptance`. Expect all tests, build and staged checks to exit zero with no remote provisioning.

- [ ] **Step 7: Commit.**

```sh
git add scripts/prompt-browser.mts scripts/prompt-evals.mts scripts/prompt-suite.mts scripts/prompt-evals.test.mts scripts/prompt-suite.test.mts scripts/prompt-suite.fixture.mts docs/evals.md
git commit -m "Evaluate completed coaching cases before starting the next scenario"
```
