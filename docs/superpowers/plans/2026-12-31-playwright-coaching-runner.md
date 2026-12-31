# Playwright Coaching Runner Implementation Plan

The [combined Coach Jack implementation plan](2026-12-31-coach-jack-experience-and-browser-verification.md) is the execution plan for this migration and the experience changes. The runner migration is its first four tasks.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace custom execution of the 30 browser coaching cases with native Playwright Test specs while preserving their release evidence.

**Architecture:** Playwright runs the signed-in cases and transfers synthetic observations in its temporary JSON report. The launcher matches authoritative Convex captures, verifies serving routes before conduct review, and owns verified purge on cancellation. Prove the boundary with `consent-first-log` before switching the full catalog.

**Tech Stack:** TypeScript, Node.js 24, existing Playwright Test, Vitest, local Convex, and the hosted acceptance workflows.

**Spec:** [Replace the coaching browser runner with Playwright Test](../specs/2026-12-31-playwright-coaching-runner-design.md)

## Global Constraints

- Run coaching specs serially with one worker and zero retries.
- Give each case a fresh fictional account and disposable coaching record.
- Keep reviewer and route-reader credentials in the trusted launcher and give Chromium only the environment it needs to run.
- Keep raw serving-route records and identifiers in memory, apply [the data-handling rules](../../../AGENTS.md#data-handling), and publish the existing redacted release evidence.
- Preserve the case catalog, branch and turn counts, offline `failed-summary-retry`, and the strict versus comparison rules in the spec.
- Preserve an observed assertion failure even when subsequent evidence or cleanup is missing.
- An interrupted attempt stays blocked from qualification even after successful cleanup.

## Review Focus

- Duplicate, mismatched, or malformed JSON attachments block qualification while valid earlier case failures survive. Task 1 tests report parsing.
- A missing capture blocks a case and a known failed assertion survives missing capture or teardown. Task 2 tests both against a following case.
- A repeat or late signal cannot skip process shutdown, launcher purge, or cancellation classification. Task 2 tests the subprocess and launcher together.
- A cancelled baseline with verified purge leaves the revised arm blocked and unprovisioned. Task 3 tests both comparison arms.
- Scoped fixture access reaches the coaching CLI, and release credentials and response IDs stay out of worker artifacts and browser environments. Tasks 1 and 3 test the environment and publication boundaries.

---

### Task 1: Prove the native JSON handoff for `consent-first-log`

**Files**

- Create `playwright.coaching.config.ts`, `e2e/coaching/prompt.spec.ts`, `scripts/prompt-playwright.mts`, and `scripts/prompt-playwright.test.mts`.
- Modify `playwright.config.ts`, `tsconfig.json`, `scripts/prompt-browser.mts`, `scripts/prompt-suite.mts`, `scripts/local-acceptance.mts`, `scripts/local-acceptance/scriptedCoach.ts`, `scripts/local-acceptance.test.mts`, and `scripts/run-hosted-acceptance.mjs`.

**Interfaces**

- Reuse `EvalContext`, `ScenarioResult`, `CaseOutcome`, `collectPromptEvidence`, and `caseVerdict` from `scripts/prompt-evals.mts`. Export the existing `caseEvidence(ctx: EvalContext, result: ScenarioResult)` from `scripts/prompt-suite.mts` so both processes use the same matching logic.
- Export `observeBrowserCase(scenario: Scenario): Promise<ScenarioResult>` from `scripts/prompt-browser.mts`. Extract the existing start, case dispatch, and setup versus assertion error classification. Retain the existing `discardScenario` behavior and export it for ordinary signed-in fixture deletion.
- In `scripts/prompt-playwright.mts`, define `PromptPlaywrightInput` with `candidate: EvalContext["candidate"]`, `baseUrl`, `fixtures: readonly (readonly [BrowserCaseId, string])[]`, `accounts: EvalContext["accounts"]`, `mode: "strict" | "comparison"`, and `caseIds: readonly BrowserCaseId[]`. Define `ReportedPromptCase = ScenarioResult & { verdict: CaseOutcome; cleanupConfirmed: boolean }` and `parsePromptPlaywrightReport(report: unknown, expected: readonly BrowserCaseId[]): { cases: ReportedPromptCase[]; valid: boolean }`.
- Export `runPromptPlaywright(input: { directory: string; env: NodeJS.ProcessEnv; context: PromptPlaywrightInput; signal: AbortSignal }): Promise<PromptPlaywrightRun>`. Return `PromptPlaywrightRun = { cases: ReportedPromptCase[]; status: "completed" | "interrupted" | "blocked"; drained: boolean }`. `completed` means the runner exited and produced an interpretable report. A completed runner can report failed cases.

- [ ] **Write failing boundary tests.** In `scripts/prompt-playwright.test.mts`, test `accepts the synthetic coaching attachment and cleanup annotation` and `invalid case attachments cannot erase a valid earlier failure`. Use a Playwright JSON fixture with one `coaching-case` attachment per executed spec, `contentType: "application/json"`, base64 `body`, and matching test title. Assert a valid failed `consent-first-log` is retained when a later case has a duplicate, a mismatched title or case ID, a nonzero retry, unknown fields such as `steps`, or malformed JSON. Assert `valid` is false. Test `the coaching CLI receives only scoped fixture access` with unique fake deployment, reviewer and route-reader values. Assert only the scoped deployment value reaches the CLI and none reaches Chromium, report output, or command arguments.
- [ ] **Verify red.** Run `npm test -- scripts/prompt-playwright.test.mts` and expect the new parser and environment tests to fail with those boundaries absent.
- [ ] **Implement the native case and report format.** Discover `e2e/coaching/prompt.spec.ts` only through `playwright.coaching.config.ts`. Register the selected cases in the existing browser catalog order. Use `workers: 1`, `retries: 0`, `maxFailures: 1`, and existing per-action deadlines with `timeout: 0`. Disable browser traces, screenshots, video, and copy-prompt snapshots. Sanitize runner failure messages using the existing hosted browser spec pattern. Ignore `**/coaching/**` in the ordinary config and include the new config in TypeScript checks.
- [ ] **Attach and read one case.** Before signed-in teardown, attach `{ ...result, verdict }` under `coaching-case` using existing matched case evidence. On verified deletion, annotate `coaching-cleanup` with `confirmed`. Parse the attachment and annotation together. Treat absent cleanup proof as unconfirmed and never infer the case verdict from Playwright's exit code. Accept an unreported required case as unrun so the suite can mark it blocked. Validate titles, case IDs, closed verdict and failure fields, bounded turn coverage, and synthetic `BrowserTurn` fields. Tool captures and provider response IDs come from a fresh launcher read, using the exact record, conversation, and turn match.
- [ ] **Wire the real local fixture.** Pass `promptPilot?: boolean` to `runLocalAcceptance` and select it with `npm run acceptance:local -- --prompt-evals`. Reuse `stagePromptCapture` and `stageLocalCoach`. Provision one fresh `consent-first-log` account, initialize it, register its ID, and read `coachPrompts:status` for the loopback target. Teach the staged scripted gateway to accept the case's existing 20-minute walk request and emit unique response IDs. Use `runPromptPlaywright` from the trusted checkout and the staged directory for CLI reads and `prompt-report.json`. Pass validated `PromptPlaywrightInput` in `COACHING_RUN`, with an allowlisted child environment. Bind worker CLI reads to `acceptanceEvidence:read` and `acceptanceEvidence:snapshot` for the selected disposable account. Match the report in the launcher and require an unchanged coaching record before approval, one logged walk, and verified record deletion. Emit `Local coaching consent-first-log passed. Cleanup confirmed.` only when all checks pass.
- [ ] **Verify.** Run `npm test -- scripts/prompt-playwright.test.mts scripts/local-acceptance.test.mts scripts/prompt-evals.test.mts`, `npm run acceptance:local -- --prompt-evals`, and `npm run typecheck`. Run `npx playwright test --list` and verify the ordinary discovery contains no coaching specs.
- [ ] **Commit** only Task 1 paths as `Prove native coaching case and JSON report handoff`.

### Task 2: Prove stopping, signal handling, and launcher purge

**Files**

- Modify `scripts/prompt-playwright.mts`, `scripts/prompt-playwright.test.mts`, `e2e/coaching/prompt.spec.ts`, `scripts/local-acceptance.mts`, `scripts/local-acceptance.test.mts`, and the local branch of `scripts/run-hosted-acceptance.mjs`.

**Interfaces**

- Extend `runPromptPlaywright` to honor cancellation and bounded process shutdown through its existing `signal` input.
- Use `purgeHostedFixtures(invoke, registered)` after consuming the available report and before stopping the disposable backend. Keep cancellation and purge verification as separate facts.

- [ ] **Write failing policy and process tests.** In `scripts/prompt-playwright.test.mts`, add `comparison continues only after confirmed teardown`, using a temporary two-test native suite. Assert `started` equals `['first', 'second']` after a clean failed or blocked case in comparison, and `['first']` after a strict non-pass or unknown teardown. In `scripts/local-acceptance.test.mts`, add `cancellation drains the worker before verified purge` for `SIGTERM` with a failed verdict and `SIGHUP` without a report. Assert `events.indexOf('worker exit') < events.indexOf('purge')`, `status === 'interrupted'`, and successful purge. Signal again during purge and require it to finish. Signal after a complete report and require the attempt to stay interrupted. Assert `drained === false` on unverifiable shutdown and reject a confirmed case cleanup from that run.
- [ ] **Verify red.** Run `npm test -- scripts/prompt-playwright.test.mts scripts/local-acceptance.test.mts` and expect the new continuation and signal assertions to fail.
- [ ] **Enforce continuation in the worker.** Use matched case evidence and verified signed-in deletion to choose the final case outcome before Playwright can start the next case. In comparison only, use `testInfo.fail(true, "Continue after confirmed case teardown")` for a non-pass after confirmed teardown. Throw a fixed redacted error for each non-pass or unconfirmed teardown. Keep the provisional evidence attachment available even when the cleanup annotation is missing. Have the report reader add the blocked cleanup failure before applying `caseVerdict` again, so an observed assertion still takes precedence.
- [ ] **Supervise the worker from the launcher.** Use a detached asynchronous subprocess. Translate the first launcher interruption into one graceful `SIGINT` to the Playwright CLI and wait for it and its workers to exit. Retain the current 45-second grace bound. Escalate shutdown against the isolated process group on timeout and keep teardown unconfirmed when browser drain cannot be established. Account for Chromium's separate process group in the real cancellation check. Keep idempotent signal handling installed through purge. Read available verdicts before the purge removes trusted captures. After the worker stops, revoke invitations and check record and projection removal even when the report is missing. Return an interrupted outcome even when the recovered JSON reports all cases passed.
- [ ] **Verify the migration gate.** Run the Task 2 tests and `npm run acceptance:local -- --prompt-evals`. For the real loopback cancellation check, use a temporary spec that signals readiness after `observeBrowserCase` has produced observations and before ordinary teardown, then pauses. Run the existing pilot launcher twice, with fresh accounts, sending `SIGTERM` and `SIGHUP` on that readiness signal. Verify the launcher confirms removal of the record and captured projections after the worker stops. Keep the pause in the disposable fixture. Record the redacted outcomes and stop at this gate if parity requires rebuilding the custom loop.
- [ ] **Commit** only Task 2 paths as `Verify coaching cancellation and fixture purge with Playwright`.

### Task 3: Switch hosted diagnostics, comparison, and strict Release

**Files**

- Modify `e2e/coaching/prompt.spec.ts`, `scripts/prompt-suite.mts`, `scripts/prompt-suite.test.mts`, `scripts/run-hosted-acceptance.mjs`, `scripts/compare-hosted-prompts.mts`, `scripts/compare-hosted-prompts.test.mts`, and `scripts/acceptance-staging.test.mts`.

**Interfaces**

- Add `runBrowserCases: () => Promise<PromptPlaywrightRun>` to `SuiteOptions` and use it in the existing `runPromptSuite(ctx, directory, options)` entry point. Retain `mode`, `includePilot`, and `ReviewHooks`. Inject the native runner from the trusted launcher and controlled reports in unit tests.
- Extend `compareHostedPrompts(input, runArm, verify, signal?: AbortSignal)` with one launcher-owned signal shared across both arms. Report interrupted qualification separately from confirmed fixture purge.

- [ ] **Write failing cutover tests.** In `scripts/prompt-suite.test.mts`, test `native cases qualify only with complete evidence`: the offline retry precedes the worker, `cases.map(row => row.caseId)` equals `requiredCaseIds`, and review calls occur in `['capture', 'observations']` order for complete passing reports. Assert a truncated, duplicated, or interrupted report blocks approval and preserves known failures. In `scripts/compare-hosted-prompts.test.mts`, test `cancelled baseline with confirmed purge does not open the revised arm`: abort in the baseline callback, assert `runArm` is called once, and require both `revised.status` and pair `status` to be `blocked`. In `scripts/acceptance-staging.test.mts`, exercise a plain coaching diagnostic with fictional fixtures and assert launcher registration and purge occur even when `verify_fixture_cleanup` is false. Check that the existing redacted artifact excludes a synthetic reply marker and live-credential sentinels.
- [ ] **Verify red.** Run `npm test -- scripts/prompt-suite.test.mts scripts/compare-hosted-prompts.test.mts scripts/acceptance-staging.test.mts` and expect the new native report and cancellation contract tests to fail.
- [ ] **Cut over the launcher.** Select all 30 existing browser IDs in the trusted checkout. Keep ordinary hosted browser tests and their environment separate. Use the staged candidate directory for the existing deployment-scoped Convex CLI calls. Register cleanup targets at provisioning time for every coaching run, including ordinary `--prompt-evals`. Keep the shared cancellation signal alive from setup through purge and across comparison arms. Record actual purge confirmation independently of case teardown and interruption. Recompute case verdicts in the parent from authoritative capture, block a disagreement that would have allowed a case to run past the required stop, and keep closing identity, release evidence, and `includePilot: !browserFailure` behavior through the current entry points.
- [ ] **Verify.** Run `npm test -- scripts/prompt-suite.test.mts scripts/prompt-evals.test.mts scripts/compare-hosted-prompts.test.mts scripts/verify-prompt-evidence.test.mts scripts/acceptance-staging.test.mts scripts/hosted-consent.test.mts scripts/run-worker-benchmark.test.mts` and both `npm run acceptance:local` variants. Verify the trusted launcher still owns route verification, reviewer calibration, and redacted artifact output.
- [ ] **Commit** only Task 3 paths as `Run hosted coaching cases with Playwright Test`.

### Task 4: Verify hosted parity and retire the custom coaching loop

**Files**

- Modify `scripts/prompt-browser.mts`, `scripts/prompt-evals.mts`, `scripts/prompt-evals.test.mts`, `scripts/hosted-consent.mts`, and `docs/operations/run-hosted-tests-and-verify-releases.md`.
- Create `scripts/private-browser.mts` and `scripts/private-browser.test.mts` for the private browser lifecycle still used by hosted consent.

- [ ] **Collect hosted evidence.** Use [hosted verification](../../operations/run-hosted-tests-and-verify-releases.md) and authorized disposable targets. Before merge, the committed candidate can exercise its launcher using `npm run acceptance:hosted -- --prompt-evals`. The reviewed-branch workflow uses the launcher from `main`. For the reviewed cutover commit on `main`, dispatch `gh workflow run hosted-acceptance.yml --ref main -f prompt_evals=true -f verify_fixture_cleanup=true` and `gh workflow run hosted-prompt-comparison.yml --ref main -f baseline_prompt_sha="$baseline"` with the approved ancestor. Identify each exact run and attempt, watch to completion with `gh run watch "$run" --exit-status`, and confirm catalog, cleanup, identity, and redacted evidence. Follow [strict Release verification](../../operations/run-hosted-tests-and-verify-releases.md#verify-a-release-attempt), including `npm run verify:hosted -- --release "$run" "$attempt" "$commit"` after a successful attempt. Record any missing serving-route binding, retention approval, reviewer, production baseline, or authorization as a blocker. Keep the controlled strict tests as offline evidence.
- [ ] **Pin hosted consent coverage before removal.** Keep the debug guard and signal cleanup assertions for `withPrivateBrowser<T>` in `scripts/private-browser.test.mts`. Reuse the existing tests for close-once and bounded interruption. Move the coaching assertions about incomplete setup, teardown, and blocked capture to the Task 1 or Task 2 cases where they are exercised through the native runner.
- [ ] **Remove the coaching-only loop.** Delete `runScenarios` and loader coupling to the old runner. Move `withPrivateBrowser` and its debug guard to `scripts/private-browser.mts`, and import them directly where `scripts/hosted-consent.mts` still needs them. Keep the coaching scenario behaviors and exact catalog test. Document the local pilot command, standard hosted entry points, temporary report, and launcher cleanup in the existing runbook.
- [ ] **Verify.** Run `npm run verify` and the one-case local pilot again. Confirm `rg -n 'runScenarios|loadPromptBrowser' scripts e2e` returns no references, hosted consent tests pass, and the approved hosted checks used the native runner before declaring parity.
- [ ] **Commit** only the retirement paths as `Retire the custom coaching browser loop`.
