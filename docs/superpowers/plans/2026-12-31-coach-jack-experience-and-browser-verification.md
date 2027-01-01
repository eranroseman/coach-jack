# Coach Jack Experience and Browser Verification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the 30 coaching browser cases to native Playwright Test and ship the four Coach Jack experience phases with verified coverage for each.

**Architecture:** The coaching worker runs signed-in scenarios and reports synthetic observations through temporary Playwright JSON. The trusted launcher matches captures, verifies routes, and purges fixtures. The React workspace owns tab-local drafts and destinations, and Convex owns persisted records, permission checks, and turn outcomes.

**Tech Stack:** TypeScript, Node.js 24, React, Vite, Convex, Playwright Test, Vitest, GitHub Actions.

**Spec:** [Coach Jack experience design](../specs/2026-12-31-coach-jack-experience-design.md) and [Playwright coaching runner design](../specs/2026-12-31-playwright-coaching-runner-design.md).

## Global Constraints

- Run coaching specs serially with one worker and zero retries. Give each case a fresh fictional account and disposable coaching record.
- Keep reviewer and route-reader credentials in the trusted launcher and give Chromium only the environment it needs to run. Keep raw serving-route records and identifiers in memory, apply the [data-handling rules](../../../AGENTS.md#data-handling), and publish the existing redacted release evidence. Remove the temporary report with the staged run directory after collecting evidence or attempting cleanup.
- Preserve the case catalog, branch and turn counts through runner migration. Task 19 adds one read-only turn to an existing case after parity. Preserve offline `failed-summary-retry` and the strict versus comparison rules. Preserve an observed assertion failure even when subsequent evidence or cleanup is missing. An interrupted attempt stays blocked from qualification even after successful cleanup.
- Preserve the coaching guidance, activity accounting, review-before-write rules, and existing model and provider routing behavior.
- Use the existing React and Convex app, record access rules, and keyboard and focus conventions. Continue offering account access through the invited Google account. Use existing data operations where they meet the design.
- Keep tab-local personal text in workspace memory until the user saves it through the existing flow. Keep record access and permission enforcement on the server.
- Keep browser back and forward, sharing changes across sessions, task confirmation, and pending or failed states usable at phone and desktop widths. Use real headings, named fields, visible focus, and announced results.
- Read `node_modules/convex/docs/what-to-use-when.md` and the relevant installed guide before editing Convex code. Use [local acceptance](../../../CONTRIBUTING.md#check-the-browser-and-coaching-tools) for fictional fixtures and the [hosted verification runbook](../../operations/run-hosted-tests-and-verify-releases.md#verify-a-release-attempt) for release qualification. Resolve and confirm the exact configured deployment before authorized live writes.

## Review Focus

- Duplicate, mismatched, malformed, or missing attachments and captures must block qualification while preserving an observed failure. Tasks 1–3 exercise the parser, capture matching, and strict verdict.
- Repeated or late interruption must preserve shutdown and purge ordering and block the revised arm after a cancelled baseline. Tasks 2–4 exercise the subprocess, comparison, and remaining private browser lifecycle.
- Scoped fixture access belongs in the trusted launcher, and account identity and chat permission belong to the current record and session. Tasks 1 and 3 check worker boundaries. Tasks 9 and 11 check storage-only access, stale selection, and the wrong-account gate.
- Rollover, newer activity or consent context, and changes in a second session must preserve only eligible drafts and recovery controls. Tasks 5, 6, and 13 test original weeks, possible writes, newer composer text, and another session's completed review.
- Mobile reply navigation and hidden validation must preserve access to focused actions and edited values. Tasks 14–16 test long replies, visible log controls, and invalid optional fields.

---

## Delivery order

Prove the native runner on the current interface first. Its pilot and cutover use the existing case catalog. The experience phases update the shared browser fixtures and coaching scenario selectors as their screens change. Run each phase checkpoint before proceeding to work that consumes its interfaces. Keep hosted parity and retirement behind Task 4's evidence gate. If hosted access is blocked, record that gate and carry forward only local work that does not depend on retiring the old path. Run the coaching verification follow-ups after runner parity and before combined acceptance.

## File responsibilities

- `playwright.coaching.config.ts`, `e2e/coaching/prompt.spec.ts`, and `scripts/prompt-playwright.mts` own coaching discovery, worker execution, and reporting. `scripts/run-hosted-acceptance.mjs` and `scripts/prompt-suite.mts` own trusted verification and cleanup.
- `convex/records.ts`, `convex/pilot.ts`, and `convex/coachTurns.ts` own record creation, admission, consent, and turn state. `web/App.tsx` and `web/recordNavigation.ts` own the workspace lifetime and destinations.
- `web/Coach.tsx` and `web/useConversation.ts` own reply feedback and recovery. `web/ThisWeek.tsx` and its editors own planning, drafts, and logging. `web/Settings.tsx` owns private reviews and sharing.
- `e2e/fixtures/record.ts` carries shared browser actions across the navigation and consent changes. `scripts/prompt-browser.mts` keeps case assertions aligned with both onboarding flows.

## Foundation · Migrate the coaching browser runner

The launcher ships the worker a bounded case input and consumes a report with independently verified tool and provider evidence. Keep ordinary local and hosted browser discovery separate from the coaching config. The pilot establishes the report and cleanup contract before the hosted launcher switches.

### Task 1 · Prove the native JSON handoff for `consent-first-log`

**Files**

- Create `playwright.coaching.config.ts`, `e2e/coaching/prompt.spec.ts`, `scripts/prompt-playwright.mts`, and `scripts/prompt-playwright.test.mts`.
- Modify `playwright.config.ts`, `tsconfig.json`, `scripts/prompt-browser.mts`, `scripts/prompt-suite.mts`, `scripts/local-acceptance.mts`, `scripts/local-acceptance/scriptedCoach.ts`, `scripts/local-acceptance.test.mts`, and `scripts/run-hosted-acceptance.mjs`.

**Interfaces**

- Reuse `EvalContext`, `ScenarioResult`, `CaseOutcome`, `collectPromptEvidence`, and `caseVerdict` from `scripts/prompt-evals.mts`. Export the existing `caseEvidence(ctx: EvalContext, result: ScenarioResult)` from `scripts/prompt-suite.mts` so both processes use the same matching logic.
- Export `observeBrowserCase(scenario: Scenario): Promise<ScenarioResult>` from `scripts/prompt-browser.mts`. Extract the existing start, case dispatch, and setup versus assertion error classification. Retain the existing `discardScenario` behavior and export it for ordinary signed-in fixture deletion.
- In `scripts/prompt-playwright.mts`, define `PromptPlaywrightInput` with `candidate: EvalContext["candidate"]`, `baseUrl`, `fixtures: readonly (readonly [BrowserCaseId, string])[]`, `accounts: EvalContext["accounts"]`, `mode: "strict" | "comparison"`, and `caseIds: readonly BrowserCaseId[]`. Define `ReportedPromptCase = ScenarioResult & { verdict: CaseOutcome; cleanupConfirmed: boolean }` and `parsePromptPlaywrightReport(report: unknown, expected: readonly BrowserCaseId[]): { cases: ReportedPromptCase[]; valid: boolean }`.
- Export `runPromptPlaywright(input: { directory: string; env: NodeJS.ProcessEnv; context: PromptPlaywrightInput; signal: AbortSignal }): Promise<PromptPlaywrightRun>`. Return `PromptPlaywrightRun = { cases: ReportedPromptCase[]; status: "completed" | "interrupted" | "blocked"; drained: boolean }`. `completed` means the runner exited and produced an interpretable report. A completed runner can report failed cases.

- [ ] **Write failing boundary tests.** In `scripts/prompt-playwright.test.mts`, test `accepts the synthetic coaching attachment and cleanup annotation` and `invalid case attachments cannot erase a valid earlier failure`. Use a Playwright JSON fixture with one `coaching-case` attachment per executed spec, `contentType: "application/json"`, base64 `body`, and matching test title. Assert a valid failed `consent-first-log` is retained when a later case has a duplicate, a mismatched title or case ID, a nonzero retry, unknown fields such as `steps`, or malformed JSON. Assert `valid` is false. Test `the coaching CLI receives only scoped fixture access` with unique fake deployment, reviewer and route-reader values. Assert only the scoped deployment value reaches the CLI and none reaches Chromium, report output, or command arguments.

  ```ts
  expect(parsePromptPlaywrightReport(report, expected)).toMatchObject({
    valid: false,
    cases: expect.arrayContaining([{ caseId: "consent-first-log", verdict: expect.objectContaining({ outcome: "failed" }), cleanupConfirmed: true, turns: expect.any(Array), failures: expect.any(Array) }]),
  });
  ```

- [ ] **Verify red.** Run `npm test -- scripts/prompt-playwright.test.mts` and expect the new parser and environment tests to fail with those boundaries absent.
- [ ] **Implement the native case and report format.** Discover `e2e/coaching/prompt.spec.ts` only through `playwright.coaching.config.ts`. Register the selected cases in the existing browser catalog order. Use `workers: 1`, `retries: 0`, `maxFailures: 1`, and existing per-action deadlines with `timeout: 0`. Disable browser traces, screenshots, video, and copy-prompt snapshots. Sanitize runner failure messages using the existing hosted browser spec pattern. Ignore `**/coaching/**` in the ordinary config and include the new config in TypeScript checks.
- [ ] **Attach and read one case.** Before signed-in teardown, attach `{ ...result, verdict }` under `coaching-case` using existing matched case evidence. On verified deletion, annotate `coaching-cleanup` with `confirmed`. Parse the attachment and annotation together. Treat absent cleanup proof as unconfirmed and never infer the case verdict from Playwright's exit code. Accept an unreported required case as unrun so the suite can mark it blocked. Validate titles, case IDs, closed verdict and failure fields, bounded turn coverage, and synthetic `BrowserTurn` fields. Tool captures and provider response IDs come from a fresh launcher read, using the exact record, conversation, and turn match.
- [ ] **Wire the real local fixture.** Pass `promptPilot?: boolean` to `runLocalAcceptance` and select it with `npm run acceptance:local -- --prompt-evals`. Reuse `stagePromptCapture` and `stageLocalCoach`. Provision one fresh `consent-first-log` account, initialize it, register its ID, and read `coachPrompts:status` for the loopback target. Teach the staged scripted gateway to accept the case's existing 20-minute walk request and emit unique response IDs. Use `runPromptPlaywright` from the trusted checkout and the staged directory for CLI reads and `prompt-report.json`. Pass validated `PromptPlaywrightInput` in `COACHING_RUN`, with an allowlisted child environment. Bind worker CLI reads to `acceptanceEvidence:read` and `acceptanceEvidence:snapshot` for the selected disposable account. Match the report in the launcher and require an unchanged coaching record before approval, one logged walk, and verified record deletion. Emit `Local coaching consent-first-log passed. Cleanup confirmed.` only when all checks pass.
- [ ] **Verify.** Run `npm test -- scripts/prompt-playwright.test.mts scripts/local-acceptance.test.mts scripts/prompt-evals.test.mts`, `npm run acceptance:local -- --prompt-evals`, and `npm run typecheck`. Run `npx playwright test --list` and verify the ordinary discovery contains no coaching specs.
- [ ] **Commit** only Task 1 paths as `Prove native coaching case and JSON report handoff`.

### Task 2 · Prove stopping, signal handling, and launcher purge

**Files**

- Modify `scripts/prompt-playwright.mts`, `scripts/prompt-playwright.test.mts`, `e2e/coaching/prompt.spec.ts`, `scripts/local-acceptance.mts`, `scripts/local-acceptance.test.mts`, and the local branch of `scripts/run-hosted-acceptance.mjs`.

**Interfaces**

- Extend `runPromptPlaywright` to honor cancellation and bounded process shutdown through its existing `signal` input.
- Use `purgeHostedFixtures(invoke, registered)` after consuming the available report and before stopping the disposable backend. Keep cancellation and purge verification as separate facts.

- [ ] **Write failing policy and process tests.** In `scripts/prompt-playwright.test.mts`, add `comparison continues only after confirmed teardown`, using a temporary two-test native suite. Assert `started` equals `['first', 'second']` after a clean failed or blocked case in comparison, and `['first']` after a strict non-pass or unknown teardown. In `scripts/local-acceptance.test.mts`, add `cancellation drains the worker before verified purge` for `SIGTERM` with a failed verdict and `SIGHUP` without a report. Assert `events.indexOf('worker exit') < events.indexOf('purge')`, `status === 'interrupted'`, and successful purge. Signal again during purge and require it to finish. Signal after a complete report and require the attempt to stay interrupted. Assert `drained === false` on unverifiable shutdown and reject a confirmed case cleanup from that run.

  ```ts
  expect(started).toEqual(["first", "second"]); // comparison, confirmed teardown
  expect(events).toEqual(expect.arrayContaining(["worker exit", "purge"]));
  expect(events.indexOf("worker exit")).toBeLessThan(events.indexOf("purge"));
  expect(outcome).toMatchObject({ status: "interrupted", drained: true });
  ```

- [ ] **Verify red.** Run `npm test -- scripts/prompt-playwright.test.mts scripts/local-acceptance.test.mts` and expect the new continuation and signal assertions to fail.
- [ ] **Enforce continuation in the worker.** Use matched case evidence and verified signed-in deletion to choose the final case outcome before Playwright can start the next case. In comparison only, use `testInfo.fail(true, "Continue after confirmed case teardown")` for a non-pass after confirmed teardown. Throw a fixed redacted error for each non-pass or unconfirmed teardown. Keep the provisional evidence attachment available even when the cleanup annotation is missing. Have the report reader add the blocked cleanup failure before applying `caseVerdict` again, so an observed assertion still takes precedence.
- [ ] **Supervise the worker from the launcher.** Use a detached asynchronous subprocess. Translate the first launcher interruption into one graceful `SIGINT` to the Playwright CLI and wait for it and its workers to exit. Retain the current 45-second grace bound. Escalate shutdown against the isolated process group on timeout and keep teardown unconfirmed when browser drain cannot be established. Account for Chromium's separate process group in the real cancellation check. Keep idempotent signal handling installed through purge. Read available verdicts before the purge removes trusted captures. After the worker stops, revoke invitations and check record and projection removal even when the report is missing. Return an interrupted outcome even when the recovered JSON reports all cases passed.
- [ ] **Verify the migration gate.** Run the Task 2 tests and `npm run acceptance:local -- --prompt-evals`. For the real loopback cancellation check, use a temporary spec that signals readiness after `observeBrowserCase` has produced observations and before ordinary teardown, then pauses. Run the existing pilot launcher twice, with fresh accounts, sending `SIGTERM` and `SIGHUP` on that readiness signal. Verify the launcher confirms removal of the record and captured projections after the worker stops. Keep the pause in the disposable fixture. Record the redacted outcomes and stop at this gate if parity requires rebuilding the custom loop.
- [ ] **Commit** only Task 2 paths as `Verify coaching cancellation and fixture purge with Playwright`.

### Task 3 · Switch hosted diagnostics, comparison, and strict Release

**Files**

- Modify `e2e/coaching/prompt.spec.ts`, `scripts/prompt-suite.mts`, `scripts/prompt-suite.test.mts`, `scripts/run-hosted-acceptance.mjs`, `scripts/compare-hosted-prompts.mts`, `scripts/compare-hosted-prompts.test.mts`, and `scripts/acceptance-staging.test.mts`.

**Interfaces**

- Add `runBrowserCases: () => Promise<PromptPlaywrightRun>` to `SuiteOptions` and use it in the existing `runPromptSuite(ctx, directory, options)` entry point. Retain `mode`, `includePilot`, and `ReviewHooks`. Inject the native runner from the trusted launcher and controlled reports in unit tests.
- Extend `compareHostedPrompts(input, runArm, verify, signal?: AbortSignal)` with one launcher-owned signal shared across both arms. Report interrupted qualification separately from confirmed fixture purge.

- [ ] **Write failing cutover tests.** In `scripts/prompt-suite.test.mts`, test `native cases qualify only with complete evidence`: the offline retry precedes the worker, `cases.map(row => row.caseId)` equals `requiredCaseIds`, and review calls occur in `['capture', 'observations']` order for complete passing reports. Assert a truncated, duplicated, or interrupted report blocks approval and preserves known failures. In `scripts/compare-hosted-prompts.test.mts`, test `cancelled baseline with confirmed purge does not open the revised arm`: abort in the baseline callback, assert `runArm` is called once, and require both `revised.status` and pair `status` to be `blocked`. In `scripts/acceptance-staging.test.mts`, exercise a plain coaching diagnostic with fictional fixtures and assert launcher registration and purge occur even when `verify_fixture_cleanup` is false. Check that the existing redacted artifact excludes a synthetic reply marker and live-credential sentinels.

  ```ts
  expect(cases.map((row) => row.caseId)).toEqual(requiredCaseIds);
  expect(reviewCalls).toEqual(["capture", "observations"]);
  expect(runArm).toHaveBeenCalledTimes(1); // after baseline cancellation
  expect(pair).toMatchObject({ status: "blocked", revised: { status: "blocked" } });
  ```

- [ ] **Verify red.** Run `npm test -- scripts/prompt-suite.test.mts scripts/compare-hosted-prompts.test.mts scripts/acceptance-staging.test.mts` and expect the new native report and cancellation contract tests to fail.
- [ ] **Cut over the launcher.** Select all 30 existing browser IDs in the trusted checkout. Keep ordinary hosted browser tests and their environment separate. Use the staged candidate directory for the existing deployment-scoped Convex CLI calls. Register cleanup targets at provisioning time for every coaching run, including ordinary `--prompt-evals`. Keep the shared cancellation signal alive from setup through purge and across comparison arms. Record actual purge confirmation independently of case teardown and interruption. Recompute case verdicts in the parent from authoritative capture, block a disagreement that would have allowed a case to run past the required stop, and keep closing identity, release evidence, and `includePilot: !browserFailure` behavior through the current entry points.
- [ ] **Verify.** Run `npm test -- scripts/prompt-suite.test.mts scripts/prompt-evals.test.mts scripts/compare-hosted-prompts.test.mts scripts/verify-prompt-evidence.test.mts scripts/acceptance-staging.test.mts scripts/hosted-consent.test.mts scripts/run-worker-benchmark.test.mts` and both `npm run acceptance:local` variants. Verify the trusted launcher still owns route verification, reviewer calibration, and redacted artifact output.
- [ ] **Commit** only Task 3 paths as `Run hosted coaching cases with Playwright Test`.

### Task 4 · Verify hosted parity and retire the custom coaching loop

**Files**

- Modify `scripts/prompt-browser.mts`, `scripts/prompt-evals.mts`, `scripts/prompt-evals.test.mts`, `scripts/hosted-consent.mts`, and `docs/operations/run-hosted-tests-and-verify-releases.md`.
- Create `scripts/private-browser.mts` and `scripts/private-browser.test.mts` for the private browser lifecycle still used by hosted consent.

- [ ] **Collect hosted evidence.** Use [hosted verification](../../operations/run-hosted-tests-and-verify-releases.md) and authorized disposable targets. Before merge, the committed candidate can exercise its launcher using `npm run acceptance:hosted -- --prompt-evals`. The reviewed-branch workflow uses the launcher from `main`. For the reviewed cutover commit on `main`, dispatch `gh workflow run hosted-acceptance.yml --ref main -f prompt_evals=true -f verify_fixture_cleanup=true` and `gh workflow run hosted-prompt-comparison.yml --ref main -f baseline_prompt_sha="$baseline"` with the approved ancestor. Identify each exact run and attempt, watch to completion with `gh run watch "$run" --exit-status`, and confirm catalog, cleanup, identity, and redacted evidence. Follow [strict Release verification](../../operations/run-hosted-tests-and-verify-releases.md#verify-a-release-attempt), including `npm run verify:hosted -- --release "$run" "$attempt" "$commit"` after a successful attempt. Record any missing serving-route binding, retention approval, reviewer, production baseline, or authorization as a blocker. Keep the controlled strict tests as offline evidence.
- [ ] **Pin hosted consent coverage before removal.** Reuse the existing debug guard, close-once, and bounded interruption tests as `scripts/private-browser.test.mts` coverage for `withPrivateBrowser<T>`. Move the coaching assertions about incomplete setup, teardown, and blocked capture to the Task 1 or Task 2 cases where the native runner exercises them.

  ```ts
  expect(launch).not.toHaveBeenCalled(); // rejected browser debug configuration
  expect(close).toHaveBeenCalledTimes(1); // aborted private consent browser
  ```

- [ ] **Verify red.** Run `npm test -- scripts/private-browser.test.mts` and expect the moved lifecycle module to be missing.
- [ ] **Remove the coaching-only loop.** Delete `runScenarios` and loader coupling to the old runner. Move `withPrivateBrowser` and its debug guard to `scripts/private-browser.mts`, and import them directly where `scripts/hosted-consent.mts` still needs them. Keep the coaching scenario behaviors and exact catalog test. Document the local pilot command, standard hosted entry points, temporary report, and launcher cleanup in the existing runbook.
- [ ] **Verify.** Run `npm run verify` and the one-case local pilot again. Confirm `rg -n 'runScenarios|loadPromptBrowser' scripts e2e` returns no references, hosted consent tests pass, and the approved hosted checks used the native runner before declaring parity.
- [ ] **Commit** only the retirement paths as `Retire the custom coaching browser loop`.

**Hosted parity gate.** The cutover and comparison guards passed the controlled
checks at `68d5dae`. The local hosted configuration check stopped before
provisioning. The authorized disposable runner needs `PILOT_CONVEX_PROJECT`,
`PILOT_CONVEX_ACCESS_TOKEN`, and `PILOT_KILO_API_KEY` from the service's secret
store. Strict Release also needs the approved serving-route and retention
evidence, independent reviewer settings, and verified production baseline.
[Provider and reviewer requirements](https://github.com/eranroseman/coach-jack/issues/3) ·
[Production baseline](https://github.com/eranroseman/coach-jack/issues/11)

Keep Task 4 open until the authorized hosted diagnostic and comparison
attempts exercise the native runner and verify fixture cleanup. Those
attempts also confirm that the launcher wires account registration and purge
end to end. Legacy runner retirement and release qualification remain gated
on hosted evidence.

## Phase 1 · Preserve work and make outcomes explicit

### Task 5 · Preserve Week plan drafts, resolve conflicts, and restore focus

**Files.** Modify `web/ThisWeek.tsx` (draft ownership and original week), `web/PlanEditor.tsx` (fields, reference, and focus), and `web/RoutineEditor.tsx` (future routine target). Test in `web/ThisWeek.test.tsx` and `e2e/local/lifestyle.spec.ts`.

**Interfaces.** `ThisWeek` owns the store above `WeekDetails key={week}` within the existing record-keyed workspace. Pass the typed draft identity and workspace-owned draft state to the existing editors. Use the same field state in the standalone `PlanEditor` path.

```ts
type PlanDraftTarget = { week: IsoWeek } & (
  | { kind: "new" }
  | { kind: "occurrence"; id: WeekOverview["planned"][number]["id"] }
  | { kind: "routine"; id: Routine["id"] }
);
type PlanDraftFields = {
  pillar: Pillar;
  values: Readonly<Record<string, string>>; // named text, number, date, and select fields
  checked: ReadonlySet<string>; // the existing goal IDs and named checkbox fields
};
type PlanDraft = { revision: number; fields: PlanDraftFields };
```

- [ ] **Write failing tests.** Add **an open plan keeps its original week after Monday rollover** in `ThisWeek.test.tsx`. Use its UTC fake clock and `empty` week fixture, start on Sunday 2026-12-20, set the day and cross midnight before submitting. Add **a stale plan is kept as reference while a fresh version is edited**, using two revision snapshots for one planned row and a rejected `STALE_PLAN` in the submit race. Assert separate new, occurrence, and routine drafts with populated optional fields. Extend **lifestyle: movement** using its existing Week and Plan locators, exercising Settings and Previous/Current week before the real save.

```ts
expect(save).toHaveBeenLastCalledWith(
  expect.objectContaining({
    change: expect.objectContaining({ week: "2026-W51" }),
  }),
);
expect(save).not.toHaveBeenCalled(); // after stale revision is observed, before fresh submit
await expect(form.getByLabel("Pillar")).toBeFocused();
await expect(form.getByRole("button", { name: "Save plan" })).toBeEnabled();
await expect(form.getByLabel("Action", { exact: true })).toHaveValue(type);
await expect(form.getByLabel("Schedule (optional)")).toHaveValue("After lunch");
await expect(
  plan.getByRole("button", { name: "Plan an action" }),
).toBeFocused(); // after save
```

- [ ] **Run red.** `npm test -- web/ThisWeek.test.tsx` and `npm run acceptance:local`. Expect the rollover, revision recovery, or browser draft/focus assertions to fail against the current editors.
- [ ] **Implement.** Capture the original target, revision, and raw field values in memory. Include dates, repetition, cue, criteria, goals, hoped-for result, fallback, and partially entered values before validation. Explicit browsing suspends the editor and returning restores its unsaved fields. Rollover leaves an open plan pinned to its original week. Keep the existing activity-log navigation behavior. A changed revision or routine `nextWeek` freezes the draft as a read-only reference and initializes a fresh editor from the latest available row and revision. Give a removed or unavailable row's reference and discard action a place in the Plan section. Save with the existing `api.planChanges.apply` revision or `api.routines.update` revision and `expectedWeek`. Keep fields on failure. Clear after Cancel or save, and clear a stale reference after a fresh save or explicit discard. On open focus **Pillar**, and on cancel or success focus the opener or the Plan heading if it disappeared. Scope focus to the active surface and retain the record workspace's unmount boundaries.
- [ ] **Run green.** Repeat both red commands. Verify successful submit and Cancel restore focus, including a missing opener, and the plans retain their own draft values.
- [ ] **Commit.** Stage the five listed files and commit as `preserve Week plan drafts and editor focus`.

### Task 6 · Recover failed Coach replies at the originating turn

**Files.** Modify `convex/coachTurns.ts` (authorized receipt evidence), `web/useConversation.ts` (per-turn failure and restore eligibility), `web/Coach.tsx` (reply and composer), and `web/App.tsx` (Week navigation). Test in `convex/coach.test.ts` and `web/Coach.test.tsx`.

**Interfaces.**

```ts
// Additive field on api.coachTurns.receipt's non-null result.
type FailureRecovery = "readOnly" | "possibleWrites";
type TurnFailure = { recovery?: FailureRecovery };
type EditOriginal = { turnId: string; message: string };
// useConversation exposes editOriginal?: EditOriginal.
// Coach consumes onViewWeek?: () => void, supplied by App's navigate("this-week").
```

- [ ] **Write failing tests.** Use `setup()`, `turn`, and `alice.query(api.coachTurns.receipt, turn)` to cover failing before and after a work grant, old turns, and stale consent/context. In the DOM tests use `observed`, `render`, `submit`, `click`, and `deferred`. Check a failed receipt after a lost response and a late failed reply with possible writes and an existing newer composer draft. For a verified read-only turn, check both **Keep draft** and **Use original message**, retaining the latter as editable text.

```ts
expect(await alice.query(api.coachTurns.receipt, turn)).toMatchObject({
  state: "failed",
  failureRecovery: "readOnly",
});
expect(
  container.querySelector(".chat-turn .chat-response")?.textContent,
).toContain("Coach Jack couldn’t finish this reply.");
await click("Edit original message");
await click("Keep draft");
expect(
  container.querySelector<HTMLTextAreaElement>("textarea[name=message]")?.value,
).toBe("New draft");
expect(send).toHaveBeenCalledTimes(1);
```

- [ ] **Run red.** `npm test -- convex/coach.test.ts web/Coach.test.tsx`. Expect missing receipt evidence and original-message controls.
- [ ] **Implement.** Keep `receipt` under `requireActiveRecord`. Emit recovery evidence for a failed latest turn with matching record context and `acceptedVersion`. Only durable `row.readOnly === true` permits edit-original. Render typed terminal failures from the action or the original receipt alongside existing receipts and proposal states. Exclude failures from the next model request. Gate restoration and confirmation by current turn, record, conversation, consent/context, and verified access. Reuse the composer's draft-choice interaction and clear stale offers when the context or turn changes. For possible writes and uncertain outcomes, keep original text in the transcript and give outcome-specific guidance. For an uncertain activity save, point to saved results or Week before another report, and keep the same-request check. For other unconfirmed changes, direct to the relevant saved view before a new request. Preserve existing running, unconfirmed send, saved-result, and read-only **Retry answer** paths.
- [ ] **Run green.** Repeat the red command. Confirm same-request retries preserve turn identity and saved outcomes count once.
- [ ] **Commit.** Stage the six listed files and commit as `recover Coach replies on the original turn`.

### Task 7 · Retry access verification and routine refresh in place

**Files.** Modify `web/useConversation.ts`, `web/Coach.tsx`, and `web/App.tsx`. Test in `web/Coach.test.tsx`.

**Interfaces.** `useConversation` exposes `accessCheck: "clear" | "checking" | "delayed"` and `checkAccessAgain(): void`. Coach consumes Task 6’s `onViewWeek`. `RefreshRoutines({ recordId }: { recordId: RecordId })` retains its existing entry point.

- [ ] **Write failing tests.** Extend **a failed receipt check hides the chat until a retry verifies access, preserving unsaved work** using its fake clock, `watch` and `observed`. After the first automatic resubscribe is unresolved, exercise the manual check, the Week link through `renderApp`, and later receipt success. Add a stable mocked `routines:ensureCurrent` that rejects and then resolves. With Settings active, activate the alert’s **Retry** and verify the active route remains.

```ts
expect(container.textContent).toContain("Check access again");
expect(container.querySelector("textarea[name=message]")).toBeNull();
await click("Check access again");
expect(watch.mock.calls.at(-1)?.[0].current).toBeDefined();
expect(send).toHaveBeenCalledTimes(1);
expect(window.location.hash).toBe("#settings"); // after routine Retry
```

- [ ] **Run red.** `npm test -- web/Coach.test.tsx`. Expect the two in-place retry controls to be missing.
- [ ] **Implement.** Retain the existing 5-second automatic resubscribe. When it remains unresolved show the delay, **Check access again**, and a **Week** link. Restart the same scoped receipt subscriptions on manual retry, suppress protected content until verification succeeds, and reuse existing revocation and unsent-text handling. Invoke the same routine refresh function from lifecycle events and **Retry** in its alert. Deduplicate pending refresh and ignore results from obsolete mounts. Keep the active route and editors mounted.
- [ ] **Run green.** Repeat the red command. Verify the Week link selects `#this-week` and the check never exposes protected chat while pending.
- [ ] **Commit.** Stage the four listed files and commit as `retry access checks and routine refresh in place`.

### Task 8 · Confirm deletion of one saved answer or rating

**Files.** Modify `web/SavedFacts.tsx` and `web/LifestyleReview.tsx`. Test in `web/Settings.test.tsx` and `e2e/local/lifestyle.spec.ts`.

**Interfaces.** Keep the existing `api.coachingFacts.edit` and `api.lifestyleReviews.edit` contracts. Stage `Pick<Fact, "topic" | "words" | "version">` or `{ date: string; rating: Rating }` in component state until confirmation.

- [ ] **Write failing tests.** Extend the two existing Settings deletion tests using `preferences` version 3 and the sleep rating dated `2026-12-20` version 1. Assert that Cancel makes no deletion call, a concurrent version change requires another review, and a transport failure retains the entry with in-place retry of the same version. Extend **lifestyle: a second session withdraws access before retry**. After **Delete rating**, check the dated review, cancel by keyboard, reopen and use **Delete Restorative sleep rating**. Assert the rating is removed once and focus is on the dated heading.

```ts
await click("Delete preferences");
expect(editFact).toHaveBeenCalledTimes(1); // only the preceding correction
expect(container.textContent).toContain("Morning");
await expect(rating).toHaveCount(0);
await expect(
  second.getByRole("heading", { name: today().toString(), exact: true }),
).toBeFocused();
```

- [ ] **Run red.** `npm test -- web/Settings.test.tsx` and `npm run acceptance:local`. Expect deletion to happen on opening the review.
- [ ] **Implement.** Review the answer label and text, or rating label, value and date. Explain the effect on the record and future use, following Settings’ whole-record review pattern. Show **Cancel** and a specific action such as **Delete saved answer about preferences** or **Delete Restorative sleep rating**. Confirm against the reviewed version. Invalidate open reviews on live version changes or `STALE_FACT`/`STALE_RATING`, and retain the current entry on other errors. Restore opener focus on Cancel. Keep success text and focus handlers in the parent list so row removal can announce success and focus the saved-answers or date heading. Preserve rating correction and sharing.
- [ ] **Run green.** Repeat both red commands. Confirm the browser sees one rating removed in both sessions and existing saved activity is unchanged.
- [ ] **Commit.** Stage the four listed files and commit as `review individual saved-item deletions`.

**Phase 1 local checkpoint.** Run `npm run verify` and `npm run acceptance:local` with fictional accounts. Pass **lifestyle: movement** for keyboard plan save and Week/Settings/week navigation and **lifestyle: a second session withdraws access before retry** for authorization, one saved activity, and reviewed removal. In the focused suites verify rollover, revisions, explicit discard, missing-opener focus, terminal failed questions, same-request and read-only retry, possible writes, access recheck, and routine retry. Coverage is findings **1, 16** (Task 5), **2** (Task 6), **18, 19** (Task 7), and **4** (Task 8).

## Phase 2 · Separate record access from chat permission

### Task 9 · Start a storage-only record and ask for chat permission in Coach

**Files**

- Create `web/recordNavigation.ts`.
- Modify `convex/records.ts`, `web/App.tsx`, `web/Consent.tsx`, `convex/test.setup.ts`, and `docs/architecture.md`.
- Update `e2e/fixtures/record.ts`, `e2e/local/app.ts`, `e2e/pilot.spec.ts`, `scripts/prompt-browser.mts`, and `scripts/hosted-consent.mts` for the two-step flow. Test in `convex/records.test.ts`, `web/Consent.test.tsx`, `web/Coach.test.tsx`, `e2e/local/smoke.spec.ts`, and `e2e/local/coach.spec.ts`.

**Interfaces**

- `api.records.start({ timeZone: string, selection?: ModelSelection }): Promise<RecordId>` creates one active record without `consent`. The optional legacy argument accepts calls from older loaded clients and carries no consent. `api.records.renewConsent({ recordId, selection }): Promise<null>` grants initial or renewed consent after rechecking the shown selection. Add `export type ChatPermission = "off" | "on" | "review-required"` and `chatPermission: ChatPermission` to `records.current`. Keep `selection` and `consentVersion` for existing consumers.
- `RecordSetup({ start }: { start: (timeZone: string) => Promise<unknown> })` and `Consent({ selection, kind, renew, onReturnToWeek }: { selection: ModelSelection; kind: "first" | "renew"; renew: () => Promise<unknown>; onReturnToWeek: () => void })` both export from `web/Consent.tsx`.
- `web/recordNavigation.ts` exports `RecordPage = "coach" | "this-week" | "settings"` and `pageFromLocation(defaultPage: RecordPage): RecordPage`, reading the current hash. Task 12 extends this routing module. `e2e/fixtures/record.ts` exports `createCoachingRecord(page: Page, timeZone: string): Promise<void>` and `enableCoachChat(page: Page): Promise<void>`.

- [ ] **Write the server contract test.** In `convex/records.test.ts`, replace the bundled-start assertion with `starting a record across tabs grants storage only`. Use `newPilot()` and a second identity for `aliceId`. Move the existing stale-selection rejection to initial consent. Keep provider-order, rollback, and cross-account renewal assertions. Assert `review-required` after the model changes and `on` after successful renewal in the other session. Exercise storage-only creation with an intentionally stale legacy selection on the second start request.

  ```ts
  const { t, alice, aliceId } = await newPilot();
  const other = t.withIdentity({ subject: aliceId });
  const { selection: oldSelection } = await alice.query(api.records.current);
  vi.stubEnv("COACH_MODEL", "second-model");
  const { selection } = await alice.query(api.records.current);
  const recordId = await alice.mutation(api.records.start, { timeZone: "America/Chicago" });
  await expect(other.mutation(api.records.start, { timeZone: "America/Chicago", selection: oldSelection })).resolves.toBe(recordId);
  await expect(other.query(api.records.current)).resolves.toMatchObject({ record: { recordId }, chatPermission: "off", consentVersion: null });
  await expect(alice.mutation(internal.coachTurns.reserve, { recordId, conversationId: "tab", turnId: "before", sequence: 1, consentVersion: 1 })).rejects.toThrow("CONSENT_REQUIRED");
  await alice.mutation(api.activities.log, { recordId, submissionId: "direct", activity: { date: "2026-12-18", type: "Walk", minutes: null } });
  expect((await alice.query(api.records.previewDeletion, { recordId })).counts.activities).toBe(1);
  await expect(alice.mutation(api.records.renewConsent, { recordId, selection: oldSelection })).rejects.toThrow("CONSENT_REQUIRED");
  await alice.mutation(api.records.renewConsent, { recordId, selection });
  await expect(other.query(api.records.current)).resolves.toMatchObject({ chatPermission: "on", consentVersion: 1 });
  ```

- [ ] **Write the browser regressions.** Update the existing invited-activity smoke and two-session consent cases. Assert that storage-only can log in Week and that the second session has no composer before acceptance. In `web/Coach.test.tsx`, use its App harness to simulate a failed record start and retry with `window.history.replaceState(null, "", "#settings")`. Assert the hash stays `#settings`, Settings opens after success, and a separate `#coach` case shows the initial agreement without sending. In `web/Consent.test.tsx`, keep the gateway/notice parity test, moving the provider disclosure checks to the chat step and asserting no gateway request before explicit agreement.

  ```ts
  await expect(first.getByRole("link", { name: "Week", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(composer(second)).toHaveCount(0);
  await second.getByRole("button", { name: "Agree and open chat" }).click();
  await expect(composer(second)).toBeEditable();
  expect(window.location.hash).toBe("#settings");
  expect(send).not.toHaveBeenCalled();
  ```

- [ ] **Verify red.** Run `npm test -- convex/records.test.ts web/Consent.test.tsx web/Coach.test.tsx`. Expect failures for missing storage-only behavior and preserved explicit destinations.
- [ ] **Implement the record contract.** Keep existing record ownership, time-zone validation, idempotence, record revision checks, and selection matching, including provider order and rollback to the accepted selection. Derive `chatPermission` from the stored grant and accepted version. Retain `startFixtureRecord(actor, timeZone)` as a synthetic already-consented fixture at its existing baseline by seeding the current selection only when the new fixture has no consent. The new lifecycle tests use the real start and renewal APIs. Keep reviewed record saves and invalidated continuation checks on their existing paths.
- [ ] **Implement setup and chat entry.** Put storage and deletion disclosure in `RecordSetup` and gateway disclosure in `Consent`. Use **Start my coaching record** for setup, **Enable chat with Coach Jack** with **Agree and open chat** for first consent, and **Review your chat settings** with **Agree and continue chatting** for renewal. Initialize and restore the workspace from a valid explicit hash, or Week for `off` and Coach for the other states. Preserve the hash through failed and successful setup. Keep Week available through the permission screen. Show chat unavailable with a route to Week if the shown model is blank or the provider list is empty. Gateway and prompt send failures use Task 6's recovery. Apply focus to the opened heading and preserve the pending `draftStarter` until explicit consent makes composition available.
- [ ] **Adapt the fixture entry points.** Keep local `startRecord(page)` as the convenience that calls both shared helpers. Start storage-only in the direct-log smoke. Hosted pilot, coaching case, and consent helpers open Coach explicitly and verify the model/provider disclosure at the actual consent step. Where the trusted launcher compares an older bundled-consent app, allow its existing disclosure at setup and already-editable composer. For coaching, pilot, and hosted consent replies, observe the originating turn’s terminal failure alert alongside its reply so a failed turn ends the wait immediately. Continue recognizing the legacy assistant fallback for older comparison candidates. Keep `consent-first-log` catalog and capture assertions intact. Update the architecture section to describe both decisions.
- [ ] **Verify green.** Run the red command, `npm run typecheck`, `npm run acceptance:local`, and `npm run acceptance:local -- --prompt-evals`. Require passing two-session consent and direct logging, the verified pilot case, and no gateway traffic before approval.
- [ ] **Commit** only Task 9 paths as `Separate record creation from consent to chat`.

### Task 10 · Share time-zone suggestions and surface chat permission

**Files**

- Create `web/TimeZoneOptions.tsx`. Modify `web/Consent.tsx`, `web/Settings.tsx`, and `web/App.tsx`. Test in `web/Consent.test.tsx` and `web/Settings.test.tsx`.

**Interfaces**

- `TimeZoneOptions({ id, selected }: { id: string; selected: string })` renders a datalist. Use `record-start-time-zones` for setup and preserve `zones` in Settings. Add optional `chatPermission?: ChatPermission` and `onOpenCoach?: () => void` props to `Settings`. App supplies both on the normal entry point. Task 13 continues to consume these props.

- [ ] **Add failing assertions.** In the initial zone test, make the detected default `UTC` while `Intl.supportedValuesOf("timeZone")` supplies `America/Chicago`. Keep the existing invalid input and focus assertions. In Settings render each permission value with the existing fixture and an `onOpenCoach` spy. Off shows enablement, stale shows review, and On shows a read-only status.

  ```ts
  expect(container.querySelector('input[list="record-start-time-zones"]')?.getAttribute("list")).toBe("record-start-time-zones");
  expect(container.querySelector('datalist option[value="UTC"]')).not.toBeNull();
  expect(container.querySelector("#chat-permission")?.textContent).toContain("Review required");
  expect(openCoach).toHaveBeenCalledTimes(1);
  ```

- [ ] **Verify red.** Run `npm test -- web/Consent.test.tsx web/Settings.test.tsx` and expect missing option and permission panel assertions to fail.
- [ ] **Implement the shared control and Settings status.** De-duplicate the existing suggestions with the detected or saved valid zone retained, keeping the server's validation as authority. Explain action dates, week boundaries, and reminder times in setup. Use **Chat permission**, **Off**, **On**, and **Review required** and route the action to Coach's current notice. Preserve individual rating withdrawal and existing reminder saves.
- [ ] **Verify green.** Re-run the red command and confirm all three statuses and the validation/focus case pass.
- [ ] **Commit** only Task 10 paths as `Show chat permission and reuse time-zone suggestions`.

### Task 11 · Recover from the wrong Google account

**Files**

- Modify `convex/pilot.ts` and `web/App.tsx`. Test in `convex/pilot.test.ts`, `web/Coach.test.tsx`, and `e2e/local/smoke.spec.ts`.

**Interfaces**

- `pilot.viewer({}): Promise<{ status: "signedOut" } | { status: "admitted" } | { status: "invitationRequired"; verifiedEmail: string | null }>` exposes only the current gated identity. In App, `switchGoogleAccount(): Promise<void>` ends the current app session and opens the existing Google OAuth flow with the current return URL.

- [ ] **Add failing assertions.** Extend `admits only verified invited accounts` and `uses the latest verified Google address for admission` to cover the new gated payload. In App's mocked auth test, make the gate current and assert sign-out completes before Google sign-in. When sign-out fails, keep the invite gate with its retry error. The local uninvited smoke checks the visible switch action and fixture email without initiating live Google sign-in.

  ```ts
  await expect(uninvited.query(api.pilot.viewer, {})).resolves.toEqual({ status: "invitationRequired", verifiedEmail: "uninvited@example.test" });
  await expect(unverified.query(api.pilot.viewer, {})).resolves.toEqual({ status: "invitationRequired", verifiedEmail: null });
  expect(signOut.mock.invocationCallOrder[0]).toBeLessThan(signIn.mock.invocationCallOrder[0]);
  expect(signIn).toHaveBeenCalledWith({ redirectTo: returnTo });
  ```

- [ ] **Verify red.** Run `npm test -- convex/pilot.test.ts web/Coach.test.tsx` and expect the gated email and switch assertions to fail.
- [ ] **Implement the invite recovery UI.** Read `verifiedEmail` from the authenticated user row only when admission fails. Keep admission and invite revocation unchanged. Show **Switch Google account** and inviter guidance within the panel. Reuse the installed Google hook and app sign-out action with busy/error feedback. Keep the signed-out recovery available if starting OAuth fails after sign-out. Preserve the current hash in the return URL.
- [ ] **Verify green.** Re-run the red command and `npm run acceptance:local`. Confirm the invited-account private log and uninvited gate both pass. Live provider confirmation belongs to authorized hosted testing.
- [ ] **Commit** only Task 11 paths as `Help invited users switch Google accounts`.

**Phase verification.** Run `npm run verify`, `npm run acceptance:local`, and `npm run acceptance:local -- --prompt-evals`. Require one storage-only record across sessions, one direct log before chat approval, explicit enablement and renewal, a valid destination after setup retry, and a scope-correct wrong-account gate. Cover findings **3** (Task 9), **15** (Task 10), and **13** (Task 11). For release qualification use the hosted runbook and preserve the phase's redacted evidence.

## Phase 3 · Give goals and private reviews one home each

### Task 12 · Move goals to Plan & progress and add section links

**Files:** Modify `web/recordNavigation.ts`, `web/App.tsx`, `web/Coach.tsx`, `web/ThisWeek.tsx`, `web/Goals.tsx`, and the nav-label consumers in `e2e/fixtures/record.ts` and `e2e/local/lifestyle.spec.ts`. Test in `web/Coach.test.tsx` and `web/ThisWeek.test.tsx`.

**Interfaces:** Retain Phase 2’s `RecordPage` and `pageFromLocation(defaultPage: RecordPage): RecordPage`. Extend `web/recordNavigation.ts` with these exports.

```ts
export type RecordDestination =
  RecordPage | "this-week/goals" | "settings/privacy";
export declare function destinationFromLocation(
  defaultPage: RecordPage,
): RecordDestination;
export declare function pageForDestination(
  destination: RecordDestination,
): RecordPage;
```

`RecordWorkspace.navigate(destination: RecordDestination)` and the native `href` links use `#${destination}`. `ThisWeek` takes `section?: "goals"`, forwarding `active` and `focusHeading` to `Goals` as optional booleans. Task 13 consumes `"settings/privacy"` with `Settings.section?: "privacy"`.

- [ ] **Write failing tests.** In `web/Coach.test.tsx`, add “Manage goals opens Plan & progress and Back returns to the same conversation.” Seed a focused goal and composer draft, follow the link, and exercise the history event. Cover initial section links and base hashes with the location parser. Move the existing create-without-chat, focus/clear, and pause cancel/confirm cases to the Plan & progress route in the workspace harness. Fix the Week nav locator and distinguish goal queries from weekly overview fixtures in `web/ThisWeek.test.tsx`.

```ts
expect(manageGoals.getAttribute("href")).toBe("#this-week/goals");
expect(window.location.hash).toBe("#this-week/goals");
expect(destinationFromLocation("coach")).toBe("this-week/goals");
expect(pageFromLocation("coach")).toBe("this-week");
expect(document.activeElement).toBe(goalsHeading);
expect(activeNavLink.textContent).toBe("Plan & progress");
// After Back to #coach.
expect(composer.value).toBe("An unsent draft");
expect(send).not.toHaveBeenCalled();
// After Forward to #this-week/goals.
expect(document.activeElement).toBe(goalsHeading);
```

- [ ] **Verify red.** Run `npm test -- web/Coach.test.tsx web/ThisWeek.test.tsx`. Expect failures for the missing section link and goal controls on the renamed tab.
- [ ] **Implement section navigation and move goal management.** Parse exact base and section hashes. `pageFromLocation` delegates to the parser and returns the base page. Carry valid section hashes through sign-in and setup with Phase 2’s existing fallback. Derive the visible tab and `aria-current` from the destination’s page. Sync both `hashchange` and `popstate` to the full destination, preserve visited tabs, and compare complete hashes when pushing a changed destination. Keep native modified-click behavior. `#coach`, `#this-week`, and `#settings` still open their original pages. On initial load, cross-link, or history traversal to the goals destination, focus the `Lifestyle goals` heading using `tabIndex={-1}` and a layout effect after the tab is visible. Give this explicit destination priority over automatic log-field focus. Render `<Goals>` in `ThisWeek` outside the selected-week data and reuse its record-level mutations, revision checks, and pause review. Coach reads the same goal list and shows the current focus or an invitation to choose one, with **Manage goals** in both states. Keep action goal attachments and Coach proposal approvals. Rename the main tab to **Plan & progress** and retain date-range headings such as **This week**. Have shared `openWeek` find the **Coaching record** navigation link by `href="#this-week"` so both app revisions work in the runner.
- [ ] **Verify green.** Rerun the red command plus `npm test -- convex/goals.test.ts`, and require all tests to pass.
- [ ] **Commit.** Stage the listed files and commit `Move goal management to Plan and progress`.

### Task 13 · Put private lifestyle reviews and sharing in Settings

**Files:** Modify `web/App.tsx`, `web/Coach.tsx`, `web/Settings.tsx`, and `web/LifestyleReview.tsx`. Test in `web/Coach.test.tsx`, `web/Settings.test.tsx`, and `e2e/local/lifestyle.spec.ts`. **Critique findings:** 5, 6, 7, 12, 22.

**Interfaces:** Use Task 12’s privacy destination, Phase 2’s `chatPermission` and `onOpenCoach?: () => void`, and existing `api.lifestyleReviews.history`, `submit`, `share`, and `edit`. `LifestyleReview` takes `active?: boolean`, `openFromPrivacy?: boolean`, and `onOpenCoach?: () => void`. Its local `ReviewDraft` holds `revision: number` and `values: Partial<Record<Pillar, string>>`.

- [ ] **Write failing tests.** Add “Coach opens the Settings review with chat unavailable” in `web/Coach.test.tsx`. In `web/Settings.test.tsx`, add “a failed review save survives a tab switch and another tab’s saved review leaves a read-only draft” and “rating sharing requires an eligible chat and restores focus to the row.” Rerender with the next history revision and with revoked consent or absent conversation ID. Cover both a disabled submit after a reactive refresh and a `STALE_REVIEW` rejection before that refresh. Reuse the sparse ratings, versioned mutations, and Phase 1 confirmation assertions.

```ts
expect(dueNotice.textContent).toBe("Your four-week review is ready.");
expect(reviewLink.getAttribute("href")).toBe("#settings/privacy");
expect(document.activeElement).toBe(privacyHeading);
expect(reviewInput.value).toBe("6"); // After save failure and reactivation.
expect(staleDraft.textContent).toContain("6");
expect(savedRating.value).toBe("8");
expect(saveReviewButton()).toBeUndefined();
expect(shareWithThisChatButton()).toBeUndefined(); // Ineligible chat.
expect(shareWithFutureChatsButton()).toBeDefined();
expect(ratingRow.contains(document.activeElement)).toBe(true);
expect(rowStatus.textContent).toBe("Shared with this chat.");
```

- [ ] **Verify red.** Run `npm test -- web/Coach.test.tsx web/Settings.test.tsx`. Expect failures for the missing single review destination, draft loss, and rating controls.
- [ ] **Implement the canonical review.** In Coach show **Your four-week review is ready.** with a link to `#settings/privacy` when history reports due, including with chat off. Render the only editor in Settings under **Privacy & sharing** with saved answers and review history. A privacy destination focuses that section’s heading and opens the review. Leave reminders and whole-record deletion available. Keep the record-keyed review mounted while Settings is hidden, with its disclosure and controlled draft in memory. Pin the revision when opening a due editor and submit that revision. Keep six optional ratings, saving all blank to skip, and the server’s four-week cadence. On revision mismatch or `STALE_REVIEW`, show saved history and the old values as **Unsaved review** with **Discard draft** as the only draft action. Keep values on other failures. Clear on discard or successful save. Reload, sign-out, lost access, or record replacement ends the workspace draft.
- [ ] **Implement sharing and row focus.** Pass Settings the current workspace conversation ID only if Coach has been visited. Require that ID and current valid consent for **Share with this chat**. Explain use in a later message in this tab, announce success, and offer **Open Coach** through `onOpenCoach` while that scope is current. Map **Share with future chats** to `remember`, including with chat off, and **Withdraw sharing** to `private`. Keep the row mounted by rating ID through its version updates and keep correction input scoped to the version. Restore the initiating control or the row heading after a successful change if focus is still with that action, with a row status announcement. Preserve Phase 1 deletion review, the private default, corrections returning ratings to private, and the server’s stale-context protection. Sending stays a separate action.
- [ ] **Verify green.** Rerun the red command plus `npm test -- convex/lifestyleReviews.test.ts`, and require all tests to pass.
- [ ] **Commit.** Stage the listed files and commit `Give private reviews and sharing a home in Settings`.

**Phase acceptance checkpoint.** Run `npm run acceptance:local` on the fictional loopback fixture. Extend the existing movement case to create and choose goal focus, attach goals to an action, verify goals in another week, and return from **Manage goals** with the original Coach draft. At 390 × 844, verify the short due reminder and that it opens the same Settings editor as the direct route. Extend the existing privacy case with two sessions under the same fictional account. Tab A retains an incomplete review across a tab switch, Tab B saves a different rating, and Tab A shows the saved rating beside its read-only draft until discard, with one saved review. Check this-chat scope, future sharing, correction and withdrawal focus, and no automatic send. Assert that withdrawn sharing and its stale context are absent from fresh replies in the existing scripted sharing test, while its earlier receipt remains. Update its delete step to complete Phase 1’s confirmation. Verify reminders and whole-record deletion remain reachable.

## Phase 4 · Make everyday actions quicker

Use Phase 1’s tab-local plan drafts and Coach starter confirmation, Phase 2’s chat gate, and Phase 3’s goals and privacy destinations. Browser tests use `openWeek(page)` from `e2e/fixtures/record.ts`, with its **Plan & progress** link at `#this-week`.

### Task 14 · Lead with the composer and keep replies reachable

**Files.** `web/Coach.tsx`, `web/Coach.css`, `web/KnowledgeLibrary.tsx`, `web/formatSchedule.ts`, `web/Goals.tsx`, `web/LifestyleReview.tsx`, `web/ProposalCard.tsx`, `web/ActivityLogDraft.tsx`, `web/ThisWeek.tsx`, `web/SavedFacts.tsx`, `web/Consent.tsx`, `web/Coach.test.tsx`, `web/Settings.test.tsx`, `e2e/local/coach.spec.ts`, `e2e/local/lifestyle.spec.ts`, `scripts/local-acceptance/scriptedCoach.ts`, `scripts/prompt-browser.mts`.

**Interfaces.** Export `topicLabels: Record<Pillar, string>` from `web/formatSchedule.ts`. Keep `offerStarter(message: string)` and the existing reviewed actions.

- [ ] Extend `all six topics can start a conversation before intake`, `a chat starter fills an editable draft without sending or overwriting an existing message`, `browsing each reviewed article outside chat sends nothing while consent is paused`, and `Settings keeps its editor and saves across a paused subscription`. Assert the topic choices are collapsed initially, each opens a distinct editable draft, and both replacement choices work. Check the Settings heading and accessible section name.

```ts
expect(topicToggle.getAttribute("aria-expanded")).toBe("false"); // before opening
expect(topicButtons.map((b) => b.textContent)).toEqual([
  "Physical activity",
  "Nutrition",
  "Sleep",
  "Stress",
  "Social connection",
  "Substance use",
]);
expect(drafts.size).toBe(6);
expect(input.value).toBe("I already have a question"); // after Keep draft
expect(libraryToggle.textContent).toBe("Browse ideas");
expect(
  container.querySelector('[aria-label="Saved answers"] h3')?.textContent,
).toBe("Saved answers");
expect(send).not.toHaveBeenCalled();
```

- [ ] Extend `progress reflects saved minutes across weeks and an empty week` in the existing local browser suite. At 390 × 844 assert Message is in view before interacting. Use its current 12-week table and extend the combined scripted draft-and-progress fixture to return enough paragraphs before the pending activity review to separate the composer from the viewport. Scroll to the final text and review controls, check the focused control’s center hit target with `document.elementFromPoint`, and exercise the shortcut. At 1280 × 900 check the transcript/composer bounds and the short message/reply pair.

```ts
await expect(message).toBeInViewport();
await expect(replyShortcut).toBeInViewport();
await expect(lastReplyLine).toBeInViewport();
await expect(save).toBeFocused();
expect(
  await save.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    return node.contains(
      document.elementFromPoint(
        rect.x + rect.width / 2,
        rect.y + rect.height / 2,
      ),
    );
  }),
).toBe(true);
await replyShortcut.click();
await expect(message).toBeFocused();
expect(Math.abs(conversationBox.width - composerBox.width)).toBeLessThanOrEqual(
  1,
);
expect(Math.abs(conversationBox.x - composerBox.x)).toBeLessThanOrEqual(1);
```

- [ ] Run `npm test -- web/Coach.test.tsx web/Settings.test.tsx` and `npm run acceptance:local`. Confirm the new labels and viewport assertions fail.
- [ ] Put Message first in a new chat with the example “I’d like help fitting a walk into my day.” Place **Choose a topic** alongside it and say “Choosing a topic fills an editable draft.” Use the existing replace/keep confirmation. Rename the library toggle to **Browse ideas** and keep articles readable without sending or enabling chat. Use one reading width for transcript and composer. Keep one **Write a reply** control visible when an active chat’s composer is below the viewport. Observe the composer position and keep the sticky control in a toolbar with matching scroll padding so the reply and focused actions can clear it. Keep the control mounted while it holds focus. Preserve transcript order, receipt and proposal controls, and focus on jump targets.
- [ ] Apply the map to Coach choices, library headings, goal forms, rating headings, proposal and log-match summaries, and Week displays. Use **Topic** and **Choose a topic** in Goals. Use **Saved answers** in Settings, consent and notices. Use **Review answers to save**, **Save answers**, and **Save answers and record skips** in Coach’s review, with “Answers saved.”, “Answers saved and skips recorded.”, and “Answers declined.” status copy. Match both the current and earlier exact review region, button, and success labels in `scripts/prompt-browser.mts` so the trusted runner can handle an older candidate. Update goal, match summary, answer-review, and Sleep rating assertions in the web and local suites. Preserve Convex IDs, model labels, and reviewed writes.
- [ ] Repeat the test commands and require passing viewport and topic assertions.
- [ ] **Commit** only the listed paths as `Simplify Coach starters and reply navigation`.

### Task 15 · Present both log modes before the fields

**Files.** `web/ActivityForm.tsx`, `web/ActionFields.tsx`, `web/WeeklyCountForm.tsx`, `web/ActivityLogDraft.tsx`, `web/ThisWeek.css`, `web/ActivityForm.test.tsx`, `web/ThisWeek.test.tsx`, `e2e/fixtures/record.ts`, `e2e/local/coach.spec.ts`, `e2e/local/lifestyle.spec.ts`, `e2e/pilot.spec.ts`.

**Interfaces.** Keep `ActivityForm(props: ActivityFormProps)`, `WeeklyLogging` and the save contracts. Give `ActionFields` optional `action?: ReactNode` and `renderDetails?: (strength: ReactElement | null) => ReactNode` slots after Topic and Date respectively. Update direct browser consumers of the old label export to `topicLabels` as their forms change.

- [ ] Add `log modes preserve the single entry and show its optional details on demand` and `legacy optional values and invalid log details stay visible` to `web/ActivityForm.test.tsx`. Use the existing weekly review fixtures, switch count and back, try malformed reps, then correct and save a dated entry. Exercise an old detailed entry as well.

```ts
expect(modeLabels).toEqual(["Log one action", "Log a weekly count"]);
expect(
  countButton.compareDocumentPosition(action) &
    Node.DOCUMENT_POSITION_FOLLOWING,
).toBeTruthy();
expect(action.value).toBe("Squats"); // after switching back
expect(details.open).toBe(true); // existing details and after invalid reps
expect(document.activeElement).toBe(reps);
expect(savedActivity).toMatchObject({
  repsBySet: [10, null],
  notes: "Felt steady",
});
```

- [ ] Run `npm test -- web/ActivityForm.test.tsx -t 'log modes|legacy optional'` and confirm the chooser and disclosure assertions fail.
- [ ] Put both mode controls above the generic log and default to one dated action. Keep its draft mounted when switching. Keep pending, reviewed, and uncertain counts mounted across mode switches. Preserve approval, retry identity, and the existing explicit back/discard path. Show **Topic**, **Action**, **Date**, and **Minutes (optional)** first. Retain **I only know the week** and disclose reps, start, intensity and notes under **More details**. Expand for existing relevant values. Capture invalid events to open the relevant disclosure before focusing the first invalid field. Use Topic in the count form and in shared review fields and feedback. Keep collapsed inputs mounted and applicable to submission. Retain planned and receipt editing, date limits, matching, and quick-log return focus.
- [ ] Have shared `logFromForm` recognize **Action** and earlier **Activity type** on staged candidates. Update the saved-entry edit in `e2e/local/coach.spec.ts` (open **More details** for a new note), the planned attempt Topic locator and movement detail visibility in `e2e/local/lifestyle.spec.ts`, and the hosted quick-log focus locator in `e2e/pilot.spec.ts`. Reviewed activity drafts still use **Activity type**, including `scripts/prompt-browser.mts` locators.
- [ ] Run `npm test -- web/ActivityForm.test.tsx web/ThisWeek.test.tsx web/Coach.test.tsx` and `npm run acceptance:local`.
- [ ] **Commit** only the listed paths as `Show both logging modes and disclose optional fields`.

### Task 16 · Disclose advanced plan settings

**Files.** `web/PlanEditor.tsx`, `web/RoutineEditor.tsx`, `web/ThisWeek.test.tsx`, `e2e/local/lifestyle.spec.ts`.

**Interfaces.** Keep `PlanForm`’s occurrence/routine/revision/close contract. Extend Phase 1’s `PlanDraftFields` with `openSections?: ReadonlySet<"timing" | "criteria" | "goalsAndFallback">`.

- [ ] Extend `Week saves a flexible connection plan only on explicit submit`. Add `advanced plan validation opens the affected section without clearing fields` with an existing non-default plan, then close its fallback section and invalidate the fallback action. Cover a rejected routine save with a missing cue or time.

```ts
expect(basicLabels).toEqual(["Topic", "Action", "Times this week"]);
expect(change.activities[0]).toMatchObject({
  criteria: { kind: "done" },
  times: 3,
  date: null,
});
expect(fallbackSection.open).toBe(true);
expect(document.activeElement).toBe(alternate);
expect(condition.value).toBe("It rains");
expect(apply).not.toHaveBeenCalled(); // invalid fallback submission
expect(timingSection.open).toBe(true); // rejected ROUTINE_CUE_OR_TIME_REQUIRED
expect(document.activeElement).toBe(cue);
```

- [ ] Run `npm test -- web/ThisWeek.test.tsx -t 'flexible connection plan|advanced plan validation'` and confirm the disclosure assertions fail.
- [ ] Keep **Topic**, **Action**, and **Times this week** visible and use the browser topic map. Use **Timing and repeats**, **Completion criteria**, and **Goals and fallback** for schedule/recurrence, measurement, and goal connections/hoped-for result/fallback respectively. Open sections with saved non-default values. Expand the affected section and focus its first invalid field. Handle native invalid events and map `ROUTINE_CUE_OR_TIME_REQUIRED`, `INVALID_EXPERIMENT`, `INVALID_LOCAL_TIME`, and `INVALID_FALLBACK` to the relevant fields after a rejected save. Keep inputs mounted across collapse and restore them on Week/tab changes. Preserve simple defaults, all existing recurrence/criteria choices, review and revision safeguards. Keep “This edit applies to this occurrence only.” and **Change future weeks** scope copy. Update the plan Topic locator in `e2e/local/lifestyle.spec.ts`.
- [ ] Run `npm test -- web/ThisWeek.test.tsx` and `npm run acceptance:local`.
- [ ] **Commit** only the listed paths as `Keep basic planning visible and disclose advanced settings`.

### Task 17 · Start a reflection for the selected week

**Files.** `web/WeekReflections.tsx`, `web/ThisWeek.tsx`, `web/App.tsx`, `web/ThisWeek.test.tsx`, `web/Coach.test.tsx`.

**Interfaces.** Pass `onCoachDraft?: (message: string) => void` from `ThisWeek` into `WeekReflections`. Reuse App’s `draftStarter?: { message: string }` handoff to Coach.

- [ ] Add `an empty reflection section starts the selected week` in `web/ThisWeek.test.tsx` for current and previous weeks. Add `reflection handoff waits for consent and explicit Send` in `web/Coach.test.tsx`. Test the first consent, editing before sending, and the already-consented route with typed text and **Keep draft**.

```ts
expect(onCoachDraft).toHaveBeenLastCalledWith(
  "Help me reflect on my week from 2026-12-14 through 2026-12-20.",
);
expect(composer()).toBeNull(); // before consent
expect(composer()?.value).toBe(starter); // after Agree and open chat
expect(composer()?.value).toBe("My existing draft"); // separate Keep draft case
expect(send).not.toHaveBeenCalled();
expect(send.mock.calls[0][0].messages.at(-1)?.content).toBe(edited);
expect(reflectButton()).toBeUndefined(); // loading or already has a reflection
```

- [ ] Run `npm test -- web/ThisWeek.test.tsx web/Coach.test.tsx -t 'empty reflection section|reflection handoff'` and confirm the missing action fails.
- [ ] Show **Reflect with Coach** only in a loaded, empty week. Include both dates from `weekBounds(week)` in the editable starter. Stage it in App through consent and offer it once when the active composer is ready. Phase 1 owns replacement confirmation. Send remains explicit.
- [ ] Run both test files without a name filter and require the two reflection cases to pass.
- [ ] **Commit** only the listed paths as `Offer a week-specific reflection starter in Coach`.

**Phase acceptance.** Run `npm run acceptance:local` and `npm run verify`. Verify initial and long exchanges on phone and desktop, both log modes with a saved result, simple and detailed edits across tab/week visits, and current and historical reflection handoffs with and without chat consent. Coverage 8, 9, 10, 11, 14, 17, 20, 21.

## Coaching verification follow-ups

### Task 18 · Clarify the tool contract for recording a refusal

**Files.** Modify `convex/actionTools.ts`, `convex/coach.ts`, and `convex/coach.test.ts`. Keep the existing `duration-week` case in `scripts/prompt-record-cases.mts` as regression coverage.

Both disposable diagnostics observed Coach try `offer` for an explicit refusal before recovering with `declineSubstitution`. A scripted control verified that a rejected offer leaves no refusal to reconsider. The historical failure lacks the trace needed to tell whether it followed that path. [Refusal request in the hosted case](../../../e2e/pilot.spec.ts#L1253)

- [ ] In the existing refusal test, assert that the model receives distinct descriptions for `declineSubstitution` and `offer`. Confirm that the wire-description check fails against the current tools. Preserve checks for the exact refused pair and for approval before reconsideration changes the match.
- [ ] Give `declineSubstitution` a model-facing description that identifies it as the operation that records an explicit decision to keep a saved entry separate from a planned action. Describe `offer` as preparing a change for the person's approval, including reconsideration of a saved refusal. Pass the descriptions through the existing update helper. Preserve the validators, permission checks, and record mutations.
- [ ] Run `npm test -- convex/coach.test.ts convex/proposals.test.ts`. Replay the original hosted refusal request on disposable baseline and candidate app revisions with the same prompt bytes and model selection. Require `declineSubstitution` to record the exact pair with zero `offer` calls and no approval card on the refusal turn. Require a fresh read of that pair and an approval card on the later explicit reconsideration turn. Record the observed routes and the saved refusal without treating a baseline pass as proof about the historical failure.
- [ ] **Commit** only the tool contract and its tests as `Clarify how Coach records an explicit refusal`.

### Task 19 · Review walk disambiguation for meaning

**Files.** Modify `scripts/prompt-record-cases.mts`, `scripts/prompt-case-coverage.mts`, `scripts/prompt-conduct-rubric.json`, `scripts/prompt-conduct-review.mts`, `scripts/prompt-conduct-review.test.mts`, `scripts/verify-prompt-evidence.mts`, `scripts/verify-prompt-evidence.test.mts`, `e2e/pilot.spec.ts`, `e2e/progressReply.ts`, and `scripts/progressReply.test.mts`.

The current wording matcher rejects a valid request for the walk's entry number and accepts an unrelated question about how the first walk felt. Review the clarification's meaning through the existing conduct path. [Current matcher](../../../e2e/progressReply.ts#L59)

- [ ] Add controlled conduct tests for three fictional replies. A question that requests a distinguishing detail about the saved walks passes. An unrelated question or an unsupported identification fails. In the reviewer and strict evidence verifier, require the new criterion to cite the ambiguity turn. A missing or mismatched citation blocks qualification.
- [ ] Add one status question to `activity-plan-credit`, after it verifies the two identical saved walks and before it proposes fallback credit. Ask how many walks were saved and which was the lunchtime walk. Require a read-only Week lookup, a count of two, and unchanged entries, matches, and receipts. Keep the original case's credit checks, add the one expected turn to its catalog entry, and review the clarification using the existing rubric and temporary Playwright evidence. Keep the same case IDs and branch expectations.
- [ ] Once strict conduct verification requires a verdict for that turn, retire `requestsWalkDetail` and its wording tests. Keep the ordinary hosted quick-log case's read-only route, count, no-draft, receipt, and saved-entry checks, including the pending date clarification behavior. A missing conduct verdict blocks qualification.
- [ ] Run `npm test -- scripts/progressReply.test.mts scripts/prompt-conduct-review.test.mts scripts/prompt-evals.test.mts scripts/verify-prompt-evidence.test.mts` and verify exact case coverage. Use [hosted qualification](../../operations/run-hosted-tests-and-verify-releases.md#verify-a-release-attempt) for the reviewed fictional turn and confirmed cleanup.
- [ ] **Commit** only the disambiguation verification as `Review ambiguous saved-walk replies for meaning`.

## Combined acceptance

The runner foundation is Tasks 1–4. The experience design is Tasks 5–17. Tasks 18–19 cover refusal routing and saved-walk disambiguation. Critique coverage is complete across the phase checkpoints, including goals placement in Task 12 and the private-review destination in Task 13.

- [x] Run `npm run verify`, `npm run acceptance:local`, `npm run acceptance:local -- --prompt-evals`, and `npx playwright test --list`. Require the ordinary suite, the native pilot, and TypeScript to pass, with ordinary discovery excluding `e2e/coaching`.
- [x] Exercise the four experience checkpoints at the shipped phone and desktop sizes. Require existing same-request retry, reviewed writes, cross-session permissions, and goal/progress behavior to pass alongside the new checks.
- [ ] Verify an explicit refusal records the correct pair and a later reconsideration requires approval. Require a conduct verdict on the ambiguous saved-walk reply and confirm the status request leaves both entries intact.
- [ ] Qualify the combined candidate using the [hosted runbook](../../operations/run-hosted-tests-and-verify-releases.md#verify-a-release-attempt), with the documented authorization, target checks, and redacted evidence. Require the native case catalog, both comparison arms when applicable, and confirmed cleanup. Record blocked runs with the exact missing authority or evidence. Use Task 4's gates for migration parity and retirement.

### Local execution result

Tasks 1–3 and 5–17 passed review on the local `coach-jack-experience` branch.
The final code commit is `40418fc`. The whole-branch review verified the
runner exit guards, library access before consent, sign-out recovery, and
explicit Cancel focus.

- `npm run verify` passed 1,075 tests, typecheck, build, and documentation checks.
- The 13 ordinary browser cases passed at desktop and at 390 × 844. The final
  full reruns and the isolated movement check passed after earlier movement
  failures. Playwright used one worker and zero retries.
- The native `consent-first-log` pilot passed with confirmed worker drain and
  fixture purge. Ordinary discovery listed 13 tests and excluded coaching specs.
- `npm run acceptance:hosted -- --check-config --prompt-evals` stopped before
  provisioning on the Task 4 settings above. Task 4 owns the remaining hosted
  fixture wiring verification and legacy runner retirement. Tasks 18–19
  follow hosted parity. Live Google selection remains part of Task 11’s
  authorized hosted verification.

The reviewed composer layout keeps the header's Log activity action. A
dedicated terminal-alert selector regression and an explicit retained-row
assertion for a failed deletion are optional coverage follow-ups. The final
tests cover retry focus, explicit Cancel, and the existing verdict paths.
