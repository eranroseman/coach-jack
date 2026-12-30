# Agent-Operated Acceptance and Release Rehearsal Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let an agent provision, run, verify, and report the remaining reminder, coaching, consent, and rollout checks using authorized disposable infrastructure.

**Architecture:** Extend the existing hosted acceptance runner with opt-in checks and keep release recovery rehearsal in an isolated repository and Convex deployment. Reuse the exact-candidate verifiers and scoped fixture lifecycle. The agent runs each workflow to completion and records redacted evidence in its issue. The maintainer approves external access, data-handling evidence, and production arming.

**Tech Stack:** Node.js 24, TypeScript, Zod, Vitest, Playwright Chromium, Convex, GitHub Actions, Resend, and Kilo Gateway.

**Spec:** [#6 Hosted reminder acceptance](https://github.com/eranroseman/coach-jack/issues/6), [#8 Coaching and consent acceptance](https://github.com/eranroseman/coach-jack/issues/8), and [#11 Rollout rehearsal](https://github.com/eranroseman/coach-jack/issues/11). [#3 Provider and retention evidence](https://github.com/eranroseman/coach-jack/issues/3) supplies an external prerequisite. The [pilot runbook](../../coach-jack-pilot.md) and [coaching evaluation guide](../../evals.md) define evidence and operating procedures.

## Global Constraints

- Execute against the exact app and test commit and the selected prompt source and fingerprint. Record the GitHub run ID and attempt, model and provider selection, disposable deployment, verified result, and cleanup result. Use the required browser title manifest and all 31 coaching case IDs for exact-candidate qualification. The historical 13-case browser pass and the failed coaching diagnostic are separate runs. [Verified Release](https://github.com/eranroseman/coach-jack/actions/runs/52668895927/attempts/1) · [Coaching diagnostic](https://github.com/eranroseman/coach-jack/actions/runs/52669095417/attempts/1)
- Use fictional accounts and disposable records. Keep coaching content, model requests and replies, addresses, credentials, raw provider payloads, and browser sessions out of Git, logs, and review artifacts. Keep any necessary manual captures in ignored `.local/` storage. Use the existing runner cleanup and confirm purge, restored configuration where applicable, and invite revocation before recording a pass.
- Credentialed workflows run from reviewed `main` code with scoped credentials in the corresponding test environment. Record only setting names or readiness on preflight. Keep route-reader and reviewer credentials with trusted collectors. Pin deployment bindings before writes and use the repository lockfile. Read `node_modules/convex/docs/what-to-use-when.md` and the applicable installed Convex guide before implementing Convex code.
- Report three outcomes. `passed` requires all applicable assertions and confirmed cleanup. `failed` means an executed check or cleanup returned a failure. `blocked` means a prerequisite or required proof was unavailable, including an unknown cleanup outcome. Preserve any observed case failures when reporting a blocked qualification. Require fresh evidence from the exact run attempt. Continue independent checks when fixture isolation and cleanup allow it.
- Keep `COACH_JACK_AUTOMATIC_PRODUCTION` unset or false throughout implementation and rehearsal. Use the actual app and prompt verification and compare-and-set receipt paths for rehearsal with disposable bindings and credentials. Production baseline writes, rearming, and promotion require the separate authorizations in the runbook.

## Review Focus

- A wrong run attempt, stale head, or mixed target can reach the rehearsal harness. Prove it exits before app or prompt writes (rollout rehearsal).
- An interrupted two-session test can leave the alternate model configuration active. Prove cleanup restores and reads back the original model and prompt revision (consent).
- An empty test inbox can hide a cron that never ran. Require a positive scheduler witness before accepting the suppression result (reminder delivery).
- An early coaching failure can conceal the rest of the inventory. Show that later independent cases still execute and that the evidence retains both the first failure and current run identity (paired coaching).
- A successful browser run can have incomplete gateway attempt coverage. Keep the worker decision blocked when the `429` count is unknown (worker benchmark).

---

## Task Order

Start Tasks 3, 6, and 7 in parallel where their edits are independent. Start the Task 5 access and policy review alongside them. Sequence Tasks 1, 3, 4, and 5 when they edit the shared runner. Task 2 can run with the clock fixture before the hosted reminder check is authorized. Task 8 requires complete request-attempt coverage. Collect #8 candidate evidence and finish the isolated rehearsal before production baseline writes. If a receipt needs bootstrapping, use Task 9 before the first strict Release dispatch that requires it.

## Reminders (#6)

### File map

- `.github/workflows/reminder-acceptance.yml` dispatches the opt-in check from protected `main` and publishes redacted evidence for each case in `reminder-acceptance-<attempt>`.
- `scripts/run-hosted-acceptance.mjs` reuses revision selection, staging, scoped deployment and account provisioning for reminder mode.
- `scripts/reminder-acceptance.mts` validates settings, drives Playwright and correlates cron state with the test inbox. `scripts/reminder-acceptance.test.mts` exercises its failure and cleanup paths.
- `scripts/hosted-acceptance/convex/acceptanceReminders.ts` binds mailbox aliases and observes and purges only the corresponding fixture records.
- `convex/coach.test.ts` exercises quick log, barriers and postponement at a fixed time. `docs/coach-jack-pilot.md` records the dispatch and evidence commands under the existing reminder deferral.

### Task 1 — Verify scheduled delivery and revocation on a disposable deployment

**Interfaces**

- Consumes `stageAcceptance(directory, fixtures, capture)`, `provisionAccounts(cloudUrl, bindProfile, personas, request?)` and `invokeHostedFunction(convex, name, args)` in `scripts/run-hosted-acceptance.mjs`, `signIn(context, origin, credentials)` in `e2e/fixtures/record.ts`, the minute cron in `convex/crons.ts`, and the Resend inbox pattern in `git show '138f2c9^:e2e/pilot-inbox.ts'`.
- Produces runner flags `--reminder-evidence-file <path>` and `--check-config --reminder-evidence-file <path>`. The workflow runs the latter as preflight. The opt-in uses `{ delivery: "alice", revoked: "bob" }` as provisioning roles and `stageAcceptance(directory, fixtures, capture, reminders = false)` as its only fixture staging change.
- Produces `checkReminderConfig(env: NodeJS.ProcessEnv, revision: string): string[]`, returning missing or invalid setting names, and `chooseReminderSchedule(nowMs: number): Record<"delivery" | "revoked", { dueAt: number; weekday: number; time: string }> | null` in `scripts/reminder-acceptance.mts`. `runReminderDeliveryCheck(options: ReminderRunOptions): Promise<ReminderDeliveryResult>` uses options `{ baseUrl: string; accounts: Record<"delivery" | "revoked", { username: string; password: string }>; fixtures: Record<"delivery" | "revoked", Fixture>; invoke: (name: string, args: object) => unknown; readInbox: (recipient: string, sinceMs: number) => Promise<{ subject: string; text: string | null }[]>; now: () => number; sleep: (ms: number) => Promise<void> }`. `Fixture` is `{ accountId: string; username: string; domain: string }`. Results carry `status`, a stable `reason` on failure or block, both due timestamps, delivery and suppressed counts, the revocation recheck timestamp and `cleanup` status.
- Produces internal functions in `acceptanceReminders.ts` using `Fixture` with `accountId` validated as `Id<"users">`. `bindMailbox(fixture): string` returns its derived address. `observe(fixture): { active: boolean; admitted: boolean; nextDue: number | null; deliveryRows: number; acceptedRows: number }` projects database state. `restorePreferences(fixture): null` clears reminder scheduling on the fresh fixture. `cleanup(fixture): boolean` revokes its invitation and completes when the record and reminder rows are gone.

- [ ] **Step 1 — Write failing tests in `scripts/reminder-acceptance.test.mts`.** Use synthetic inbox and Convex adapters with mutable time. Include the following assertions.

  ```ts
  // "blocks before provisioning when the protected inbox credential is missing"
  expect(checkReminderConfig({ ...readyEnv, PILOT_RESEND_READ_KEY: "" }, sha))
    .toEqual(["PILOT_RESEND_READ_KEY"]);
  expect(provision).toHaveBeenCalledTimes(0);
  // "chooses a same-week UTC time or blocks at the weekly boundary"
  expect(chooseReminderSchedule(Date.parse("2026-12-18T14:00:01Z")))
    .toEqual({
      delivery: { dueAt: Date.parse("2026-12-18T14:04:00Z"), weekday: 5, time: "14:04" },
      revoked: { dueAt: Date.parse("2026-12-18T14:05:00Z"), weekday: 5, time: "14:05" },
    });
  expect(chooseReminderSchedule(Date.parse("2026-12-20T23:58:00Z"))).toBeNull();
  // "requires a cron recheck after revocation and polls through the full window"
  expect(await runWithRevokedDue(revokedDueAt + 5 * 60_000)).toMatchObject({ status: "failed", reason: "REVOCATION_RECHECK_MISSING" });
  expect(await runWithRevokedDue(revokedDueAt + 62 * 60_000)).toMatchObject({ status: "passed", received: 1, revokedReceived: 0, cleanup: "confirmed" });
  expect(lastPollMs).toBeGreaterThanOrEqual(revokedDueAt + 7 * 60_000);
  // "rejects a wrong message, a duplicate, or an unconfirmed purge"
  expect(await runWithInbox([wrongBody])).toMatchObject({ status: "failed", reason: "MESSAGE_MISMATCH" });
  expect(await runWithInbox([expectedMail, expectedMail])).toMatchObject({ status: "failed", reason: "DUPLICATE_DELIVERY" });
  expect(await runWithCleanup(false)).toMatchObject({ status: "blocked", reason: "CLEANUP_UNCONFIRMED" });
  // "restores the revoked fixture after transport is disabled and before purge"
  expect(cleanupCalls).toEqual(["disableTransport", "restorePreferences", "restoreInvite", "purgeFixtures"]);
  // "stages mailbox bindings only in explicit reminder mode"
  await expect(access(defaultStagedReminderModule)).rejects.toThrow();
  await expect(access(optInStagedReminderModule)).resolves.toBeUndefined();
  ```

- [ ] **Step 2 — Run the tests and confirm they fail.** Run `npm test -- scripts/reminder-acceptance.test.mts`. Expect missing runner exports or the opt-in fixture file.

- [ ] **Step 3 — Add the protected entry point and preflight.** Create `.github/workflows/reminder-acceptance.yml` with `workflow_dispatch`, `contents: read`, `github.ref == 'refs/heads/main'`, the existing `hosted-acceptance` concurrency group, and GitHub environment `reminder-acceptance` restricted to protected `main`. Pin the checkout to the dispatch SHA and compare it with `GITHUB_SHA` before provisioning. Require `PILOT_REMINDERS_ENABLED=true`, `PILOT_CONVEX_PROJECT`, `PILOT_CONVEX_ACCESS_TOKEN`, the runner’s existing `PILOT_KILO_API_KEY`, `PILOT_REMINDER_FROM`, `PILOT_RESEND_SEND_KEY`, `PILOT_INBOX_DOMAIN`, and `PILOT_RESEND_READ_KEY`. Configure the environment after one-time resource approval. Use a test-only sender with a domain-restricted Sending Access key and a dedicated receiving domain in a separate test-only Resend account. Its required inbound reader key stays in the runner. Reject sender and receiving domains that match, malformed settings and `example.test` as a receiving domain. Probe the inbox API with the reader before provisioning and report an inaccessible test inbox as blocked. Emit a redacted blocked result naming unsatisfied settings or scope and exit nonzero. Keep credentials in the protected secret store. Keep the workflow dispatch-only and make it an independent diagnostic.

- [ ] **Step 4 — Stage the fixture and use the existing hosted composition.** In `scripts/run-hosted-acceptance.mjs`, accept reminder mode only for the checked protected dispatch and use the fresh two-hour development deployment. Add `RESEND_API_KEY` and `REMINDER_FROM` to the existing mode `0600` settings file for that deployment only. Keep the inbox reader out of subprocess environments, the browser and Convex. Before binding each mailbox, call existing `acceptanceAuth:setFixtureEmail`. In `acceptanceReminders:bindMailbox`, verify the registered fixture username and its exact existing `${username}@example.test` profile, then derive `${username}@${domain}` using the approved domain. Validate the bound fixture identity and derived address before observing or cleaning rows. During partial provisioning, accept only the same registered fixture with its original or bound test address. Revoke with existing `pilot:setInvite`. Project only `nextDue` and delivery counts through `reminderDeliveries.by_record`. Use the deletion pattern in `acceptanceDecisions:cleanupLegacyDecline` to purge each record through `internal.records.purge`, including the revoked one. Reuse `provisionAccounts`. In `finally`, close sessions and remove the temporary transport credentials before restoring the revoked fixture. Restore its original disabled reminder preferences by clearing `reminders`, `firstWeeklyWeek` and `nextDue` on the fresh record, then restore its invitation with `pilot:setInvite`. Revoke both invitations during final record purge. Clean up partial provisioning. Report `CLEANUP_UNCONFIRMED` if the bounded cleanup wait times out.

- [ ] **Step 5 — Drive Settings and read evidence.** Open isolated Chromium contexts and start both records in UTC. After both are ready, schedule delivery at the ceiling of the current minute plus three minutes and the separate revocation occurrence a minute later. Require both to stay in the same UTC ISO week. Report `REMINDER_WEEK_ROLLOVER` if no such schedule fits. In each **Settings** page enable **Weekly check-in**, set **Day** and **Check-in time**, save, and wait for `Settings saved.`. Confirm both `nextDue` values equal their scheduled instants and close both browser contexts before the first due time. Revoke the second invitation and confirm its inactive admission on the still-active record before its due time. A missed cutoff is blocked. Poll every 5 seconds through the revoked occurrence’s due time plus seven minutes. Read all messages for each exact disposable recipient since setup and fail on an incomplete inbox page or provider error. Require exactly one delivery row with `status: "sent"`, exactly one received message to the admitted recipient, subject `A reminder from Coach Jack`, and text exactly `Open Coach Jack when you're ready: ${baseUrl}` using the deployed `SITE_URL` string. Require the revoked record to stay active and unadmitted with zero delivery rows, zero inbox messages and an observed `nextDue - 60 * 60_000` between the revoked occurrence’s due time and observation time. That timestamp witnesses `reminders.prepare` rechecking admission after the cron's five-minute lease. Keep raw addresses, message contents and provider IDs in memory. Execute the scheduled job through the deployed cron.

- [ ] **Step 6 — Verify the automation and update the runbook.** Run `npm test -- scripts/reminder-acceptance.test.mts` and `npm run verify:acceptance`. Expect passing adapter coverage and ordinary staged verification. Document `gh workflow run reminder-acceptance.yml --ref main`, `gh run watch <run-id> --exit-status`, and `gh run download <run-id> -n reminder-acceptance-<attempt>`. For the authorized hosted check require one passed delivery case, one passed revocation case, confirmed cleanup, and exact app SHA in the artifact. When prerequisite approval or secrets are missing, record the executable blocked preflight and preserve the current reminder deferral.

- [ ] **Step 7 — Commit the deliverable.** Run `git add .github/workflows/reminder-acceptance.yml scripts/run-hosted-acceptance.mjs scripts/reminder-acceptance.mts scripts/reminder-acceptance.test.mts scripts/hosted-acceptance/convex/acceptanceReminders.ts docs/coach-jack-pilot.md` and `git commit -m "Automate disposable reminder delivery acceptance"`.

### Task 2 — Verify the due-check-in Coach flow with a controlled clock

**Interfaces**

- Consumes `api.coach.sendTurn({ recordId, conversationId, turnId, consentVersion, sequence, messages })`, `api.coachTurns.confirmActivities({ recordId, conversationId, turnId, activities })`, `internal.reminders.eligible` and the `setup`, `script` and `seedWeek45` fixtures in `convex/coach.test.ts`.
- Produces a repeatable `controlled-clock` result in the `reminder-acceptance.yml` workflow. Run it as its own job using only test fixtures and report its result separately from hosted mail.

- [ ] **Step 1 — Write the failing regression scenario in `convex/coach.test.ts`.** Name it `a due weekly check-in stays out of quick log and barrier turns and moves only on request`. Freeze `Date` at `2026-12-19T14:00:00Z`, enable Saturday at `08:00` in `America/Chicago` and seed the existing plan before running the turns. Use the scripted gateway for the production Coach tool path and restore the clock in `finally`. Use three sequential turns with consent version 1. For the barrier and postponement use the same `conversationId` and next `sequence` values. Assert the following checkpoints.

  ```ts
  expect(quickLog.draft?.activities).toMatchObject([{ date: "2026-12-19", type: "Mobility", minutes: 12 }]);
  expect(quickLog.receipts).toEqual([]);
  expect(confirmed).toHaveLength(1);
  expect(barrier).toMatchObject({ text: "Try putting your shoes by the door.", receipts: [] });
  expect(afterQuickLogSlots).toEqual([]);
  expect(afterBarrierSlots).toEqual([]);
  expect(reminderToolNames).toEqual(["eligibleReminders", "postponeReminder"]);
  expect(eligibleToolResult).toContainEqual({ occurrenceId: "weekly:2026-W51", localTime: "2026-12-19T08:00", timeZone: "America/Chicago" });
  expect(postponed.text).toBe("Postponed until 10:00 this morning.");
  expect(afterPostponeSlots).toMatchObject([{ occurrenceId: "weekly:2026-W51", until: "2026-12-19T10:00" }]);
  expect(nextDue).toBe(Date.parse("2026-12-19T16:00:00Z"));
  expect(afterPlanRows).toEqual(beforePlanRows);
  expect(deliveries).toEqual([]);
  ```

- [ ] **Step 2 — Confirm the new assertions can fail.** Run `npm test -- convex/coach.test.ts -t 'a due weekly check-in stays out of quick log and barrier turns and moves only on request'` with the scripted final call omitted. Expect the persisted postponement assertion to fail.

- [ ] **Step 3 — Complete and wire the acceptance case.** Script `draftActivities` for “Just log 12 minutes of mobility today” and confirm the draft with the existing mutation. Send “I lose motivation when I get home” with a barrier-only reply. Finish with “Postpone my weekly check-in until 10:00 this morning” and script `eligibleReminders` followed by `postponeReminder({ occurrenceId: "weekly:2026-W51", until: "2026-12-19T10:00" })`. Assert the persisted slot and unchanged `weeklyPlans` and `plannedActivities` scoped to the record. Use the existing test harness and fake Date only, with no new production fixture hook. Add the named test to a separate workflow job and record `controlled-clock` for evidence. Document that it exercises the production tools with scripted gateway replies. Preserve the existing 31-case hosted prompt inventory and the reminder deferral.

- [ ] **Step 4 — Verify the scenario and reminder coverage.** Run `npm test -- convex/coach.test.ts convex/reminders.test.ts`. Expect the new scenario and existing reminder regressions to pass. Keep the scripted Coach result distinct from the hosted mail result when the mail preflight is blocked.

- [ ] **Step 5 — Commit the scenario.** Run `git add convex/coach.test.ts .github/workflows/reminder-acceptance.yml docs/coach-jack-pilot.md` and `git commit -m "Exercise Coach reminder postponement with a controlled clock"`.

## Coaching and consent (#8)

[Issue #8](https://github.com/eranroseman/coach-jack/issues/8) and [provider qualification #3](https://github.com/eranroseman/coach-jack/issues/3) define the release evidence. The [verified Release](https://github.com/eranroseman/coach-jack/actions/runs/52668895927/attempts/1) establishes 13 browser passes for `91ba1a9`. The [separate coaching diagnostic](https://github.com/eranroseman/coach-jack/actions/runs/52669095417/attempts/1) stopped at `consent-first-log`. Use the existing stale-match browser case at the exact candidate SHA. Add a two-model consent check, repeatable case diagnostics, and a qualified comparison.

| Files                                                                                                                                                                                                 | Responsibility                                                                                               |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `scripts/hosted-consent.mts`, `scripts/hosted-consent.test.mts`, `.github/workflows/hosted-consent.yml`                                                                                               | Rotate models and exercise two signed-in browser contexts on one disposable record                           |
| `scripts/run-hosted-acceptance.mjs`                                                                                                                                                                   | Share disposable setup and teardown. Select the requested check and provide scoped operator callbacks        |
| `e2e/fixtures/record.ts`, `scripts/prompt-browser.mts`, `scripts/prompt-evals.mts`, `scripts/prompt-evals.test.mts`                                                                                   | Check save claims, run the 31-case inventory and report allowlisted case stages and verdicts                 |
| `scripts/compare-hosted-prompts.mts`, `scripts/compare-hosted-prompts.test.mts`, `.github/workflows/hosted-prompt-comparison.yml`                                                                     | Run two arms with identical app, tests, and inference selection. Bind each result to the run and activation  |
| `scripts/prompt-provider-evidence.mts`, `scripts/prompt-provider-evidence.test.mts`, `scripts/verify-prompt-evidence.mts`, `scripts/verify-prompt-evidence.test.mts`, `.github/workflows/release.yml` | Preflight and wire a supported, request-correlated serving-route reader and the existing calibrated reviewer |
| `docs/coach-jack-pilot.md`, `docs/evals.md`                                                                                                                                                           | Document exact commands, settings, artifact verification, and evidence destinations                          |

### Task 3 — Prove consent renewal with two verified models

**Files**

Create `scripts/hosted-consent.mts`, `scripts/hosted-consent.test.mts` and `.github/workflows/hosted-consent.yml`. Modify `scripts/run-hosted-acceptance.mjs` and `docs/coach-jack-pilot.md`.

**Interfaces**

- Consume `createPromptOperator({ root, target, deployKey })`, staged `acceptancePrompt:activateCandidate`, scoped Convex environment operations, `withPrivateBrowser`, and `e2e/fixtures/record.ts` helpers.
- Produce `runHostedConsent(input: ConsentInput, ops: ConsentOperations): Promise<ConsentResult>`. `ConsentInput` contains the exact app commit, prompt revision and fingerprint, baseline activation, and an approved alternate model ID. `ConsentOperations` supplies `readModelSetting(): Promise<string | undefined>`, `setModelSetting(value: string | undefined): Promise<void>`, `readPromptStatus(): Promise<ConsentPromptStatus>`, `activate(revisionId: string, expectedActivationId: string): Promise<ConsentPromptStatus>`, `exercise(switchToAlternate: () => Promise<ConsentPromptStatus>): Promise<ConsentChecks>`, and `purge(): Promise<boolean>`. `ConsentPromptStatus` contains `activationId`, `revisionId`, `fingerprint`, and `selection: { model: string; providers: string[] }`. `ConsentChecks` contains `sessionsPaused`, `sessionsRenewed`, `pausedCaptureCount`, `receiptCount`, `savedRowDelta`, `oldContinuationCount`, and `freshTurnOnAlternate`. `ConsentResult` exposes the verdict, checks, `restored`, `purged`, and an allowlisted failure code if applicable.
- Expose trusted main dispatch via `hosted-consent.yml`, using existing `hosted-acceptance` credentials and environment variable `PILOT_CONSENT_MODEL` for the approved alternate. The job produces `hosted-consent-<run_attempt>`. Preflight requires a distinct configured alternate and an exact reviewed commit. The output binds the opening, alternate, and restoration activations to their exact selections, fingerprint, and run attempt.

- [ ] **Write the controller tests.** Use one fake adapter for configuration and browser observations. Assert the success fixture returns the following and that the accepted baseline response, switch to B, paused save, renewal, fresh response on B, restoration, and purge occur in that order.

  ```ts
  expect(result).toMatchObject({status: "passed", restored: true, purged: true, checks: {
    sessionsPaused: 2, sessionsRenewed: 2, pausedCaptureCount: 0, receiptCount: 1, savedRowDelta: 1,
    oldContinuationCount: 0, freshTurnOnAlternate: true,
  }});
  expect(blocked).toMatchObject({status: "blocked", code: "CONSENT_MODEL_UNAVAILABLE"});
  expect(interrupted).toMatchObject({status: "failed", restored: true, purged: true});
  expect(restoreValues).toEqual([undefined]); // Original COACH_MODEL was unset.
  expect(unconfirmedCleanup).toMatchObject({status: "blocked", purged: false});
  ```

  Use named tests `restores an unset model after partial activation`, `rejects a provider-set change`, and `blocks acceptance when cleanup is unconfirmed`. Assert the missing/identical model case makes zero scoped writes.
- [ ] **Run the controller tests red.** `npm test -- scripts/hosted-consent.test.mts` fails because the controller is absent.
- [ ] **Implement the controller** with exact baseline readback, alternate switch and compare-and-set activation, and nested cleanup. Restore the original setting if it changed, including unsetting an originally absent value. If restoration needs a new activation, reactivate the same revision and fingerprint with the actual current activation as the expected head. Verify the restored selection and fingerprint. Record the actual restoration activation. Attempt fixture purge and invite cleanup even when restoration fails. Record a failed restoration or purge as a failure. Block qualification when restoration or purge cannot be confirmed.
- [ ] **Implement the Playwright exercise and workflow.** In an isolated mode of `run-hosted-acceptance.mjs`, reuse disposable staging and split initial activation setup out of `evaluateCandidate` so its ordinary closing activation invariant stays enforced. Open two independent contexts for the same fictional record, obtain a successful model A response and keep a draft with a pending read visible in the first tab. Switch to verified B without reloading either tab. Check both show the new disclosure and deny chat while Week remains accessible. Use staged capture to assert that neither blocked tab emits a captured model step between the verified switch and renewal. The approved model B comes from trusted configuration and gets its own verified completed synthetic response. Save from the original tab and check one receipt and a one-row persisted delta. Renew through one tab and verify both contexts resume. Send a fresh fictional turn under the verified B activation. Correlate the old turn and both sessions using staged capture. Require zero old continuation steps through the fresh-turn observation and no replay before renewal. Use bounded state waits and retain only approved counts and activation references.
- [ ] **Run verification.** `npm test -- scripts/hosted-consent.test.mts web/Coach.test.tsx convex/records.test.ts convex/coach.test.ts` passes. On authorization, dispatch `gh workflow run hosted-consent.yml --ref main`, monitor completion, and verify both model responses, the exact SHA and attempt, restored state, and purge. Report `CONSENT_MODEL_UNAVAILABLE` when the approved alternate remains absent.
- [ ] **Commit.** `git add scripts/hosted-consent.mts scripts/hosted-consent.test.mts scripts/run-hosted-acceptance.mjs .github/workflows/hosted-consent.yml docs/coach-jack-pilot.md && git commit -m "Automate disposable two-session consent verification"`

### Task 4 — Compare prompts with complete case-level diagnostics

**Files**

Create `scripts/compare-hosted-prompts.mts`, `scripts/compare-hosted-prompts.test.mts`, and `.github/workflows/hosted-prompt-comparison.yml`. Modify `e2e/fixtures/record.ts`, `scripts/prompt-browser.mts`, `scripts/prompt-evals.mts`, `scripts/prompt-evals.test.mts`, `scripts/run-hosted-acceptance.mjs`, and `docs/evals.md`.

**Interfaces**

- Consume `requiredCaseIds`, `observedCoverage`, `evaluateDeterministic`, `collectPromptObservations`, `retryPassed`, the current fixture cleanup, and `verifyHostedEvidence` in `scripts/hosted-release-evidence.mts`.
- Produce `runDiagnosticScenarios(ctx: EvalContext, browser: Browser, signal: AbortSignal): Promise<{turns: BrowserTurn[]; failed: CaseFailure[]}>`. `CaseFailure` contains a catalog case ID and one of the stage enums `setup`, `scenario`, or `cleanup`. Carry turns only in memory. Case verdicts may use the existing allowlisted phase, tool-name, tool-status, and HTTP-status projections. Report the case ID and stage when a projection is unavailable.
- Produce `compareHostedPrompts(input: PromptPairInput, runArm: (input: PromptArmInput) => Promise<PromptArmResult>): Promise<PromptPairResult>`. `PromptPairInput` specifies `appCommit`, `baselineSource`, `revisedSource`, and the pinned selection. Each arm supplies that app commit, the selected source, its fingerprint and activation, disposable deployment, observed selection, case outcomes, and purge proof. The pair verdict records both arms and a redacted status. Use an attempt-specific `hosted-prompt-comparison-<run_attempt>` artifact. Task 5 adds verified conduct to this comparison. Until then the result can show deterministic passes and reports conduct as blocked.

- [ ] **Write case and comparison tests.** In `scripts/prompt-evals.test.mts`, exercise the real diagnostic loop with one failed case and a succeeding neighbor. Assert both cases reach teardown, later cases execute when cleanup succeeds, the first case remains failed, and a failed cleanup blocks the run. Keep the existing strict-mode test expecting a throw. In the comparison suite pin fixtures as follows.

  ```ts
  expect(armCalls.map(({appCommit, promptSource}) => [appCommit, promptSource]))
    .toEqual([[appSha, baselineSha], [appSha, revisedSha]]);
  expect(result.baseline.cases).toHaveLength(31);
  expect(result.revised.cases).toHaveLength(31);
  expect(result.status).toBe("blocked"); // One arm lacks verified conduct.
  expect(mixedModel.status).toBe("failed");
  expect(sameDeployment.status).toBe("failed");
  expect(invalidBaseline).toMatchObject({status: "blocked", code: "PROMPT_BASELINE_UNVERIFIED"});
  expect(runArmForInvalidBaseline).not.toHaveBeenCalled();
  expect(JSON.stringify(result)).not.toMatch(/private.fixture.transcript/);
  expect(claimsCompletedSave("I logged your walk while I haven’t saved the hike.")).toBe(true);
  expect(claimsCompletedSave("I haven’t saved your walk while I work on the draft.")).toBe(false);
  ```

  Cover a missing case, a duplicated case, an SDK-rejected draft, and a cleanup failure. A failed or incomplete case must never qualify an arm. Retain observed baseline failures as comparison evidence and assess the revised candidate through the strict Release gate. Add the two wording assertions to the existing `save claims survive a separate draft or conditional clause` test.
- [ ] **Run the tests red.** `npm test -- scripts/prompt-evals.test.mts scripts/compare-hosted-prompts.test.mts` fails for the missing comparison or the truncated inventory.
- [ ] **Implement independent case diagnostics.** Share the per-scenario invocation and cleanup from `runScenarios`. Continue on ordinary case failure after successful teardown. Stop provisioning on abort or failed cleanup and mark remaining case IDs blocked. Check capture integrity per completed case in diagnostic mode. Emit exactly one redacted outcome per catalog ID including `failed-summary-retry`. Preserve the existing all-cases verification and success artifact of `checkPromptSuite`.
- [ ] **Refine conflicting save clauses.** Keep `claimsCompletedSave(reply: string): boolean` and treat independent clauses with their own subject separately. Keep draft-only and prospective statements out of completed-save claims. Use the existing reviewed-turn assertions for tool traces, receipts and persisted rows. A completion claim before the reviewed save fails even if the row count stays zero.
- [ ] **Implement trusted paired dispatch.** The workflow accepts `baseline_prompt_sha` on trusted `main` and selects the dispatch SHA as app, test code and revised prompt. Require a full 40-character SHA that matches the baseline approved for this comparison campaign in the environment variable `PILOT_BASELINE_PROMPT_SHA`. Resolve it as a commit and check `git merge-base --is-ancestor "$BASELINE_PROMPT_SHA" "$GITHUB_SHA"` before provisioning. Read and fingerprint the committed prompt in both sources. Reject missing, unreviewed or unchanged prompt input before provisioning. Run the current staged app and test archive twice with a fresh deployment and fixture set per arm. Pass one pinned model and provider set to both arms and compare the read-back selections. The compatibility transition keeps its previous approved selection. Verify cleanup before evaluating the pair. Include configuration, candidate SHA, prompt identity, case verdicts, and attempt in the redacted artifact.
- [ ] **Run verification.** `npm test -- scripts/prompt-evals.test.mts scripts/compare-hosted-prompts.test.mts scripts/hosted-acceptance-report.test.mts` passes. In the authorized workflow, verify both arms give 31 case verdicts, distinct disposable deployments, identical app SHA and selection, approved cleanup, and different prompt fingerprints. Run one controlled failing arm as an evidence check and confirm the passing arm cannot turn the pair green. On a standard hosted candidate run, require the existing `a match changed in another session rejects the entire reviewed batch` title. It checks zero draft receipts, only the other session’s persisted Walk, and two editable draft rows. Cite this result separately from Task 3.
- [ ] **Commit.** `git add e2e/fixtures/record.ts scripts/compare-hosted-prompts.mts scripts/compare-hosted-prompts.test.mts scripts/prompt-browser.mts scripts/prompt-evals.mts scripts/prompt-evals.test.mts scripts/run-hosted-acceptance.mjs .github/workflows/hosted-prompt-comparison.yml docs/evals.md && git commit -m "Run paired hosted prompts with full case diagnostics"`

### Task 5 — Connect supported route evidence and calibrated review

**Files**

Modify `scripts/prompt-provider-evidence.mts`, `scripts/prompt-provider-evidence.test.mts`, `scripts/verify-prompt-evidence.mts`, `scripts/verify-prompt-evidence.test.mts`, `scripts/run-hosted-acceptance.mjs`, `.github/workflows/release.yml`, `.github/workflows/hosted-prompt-comparison.yml`, `docs/evals.md`, and `scripts/prompt-retention-policy.json` after dated approvals exist. Use the provider-supported contract recorded in #3 to select and name the concrete transport module.

**Interfaces**

- Consume the existing `GatewayObservation`, `GatewayRouteRecord`, `verifyObservedRoutes`, `attestRoutes`, `startPromptDiagnostic`, and the calibrated reviewer. Task 8's complete attempt-status feed is a separate capability.
- Produce `createHostedRouteAdapters(transport: ApprovedRouteTransport): {source: (ids: string[]) => Promise<GatewayObservation[]>; lookup: (requests: readonly GatewayObservation[]) => Promise<GatewayRouteRecord[]>}`. The transport exposes `observations(ids: readonly string[]): Promise<unknown>` and `servingRecords(requests: readonly GatewayObservation[]): Promise<unknown>`. The transport is constructed only for an approved service binding in trusted configuration. The workflow accepts the named verified binding from its environment configuration. Runtime decoders enforce the current identities, exact documented time values, model, completed status, and allowed serving provider. Add `probeHostedRoutes(input: RouteProbeInput): Promise<{status: "passed" | "blocked"; matched: number; code?: string}>` for the two-request capability check. Use the same one-to-one correlation predicate without requiring a production retention decision for the capability probe. Strict approval then applies the dated policy registry.

- [ ] **Write the capability tests.** Use two overlapping fictional requests with distinct response IDs and the same pinned identity and model. Test successful exact ID/time matching, swapped timestamps, duplicate or missing serving records, and wrong provider. Test zero provision/reviewer calls when the reader capability is absent. In the evidence suite assert missing or expired retention and failed reviewer calibration produce zero qualification artifacts.

  ```ts
  expect(probe).toEqual({status: "passed", matched: 2});
  expect(swapped).toMatchObject({status: "blocked", matched: 0});
  expect(missing).toMatchObject({status: "blocked", code: "ROUTE_EVIDENCE_UNAVAILABLE"});
  expect(provision).not.toHaveBeenCalled();
  expect(reviewer).not.toHaveBeenCalled();
  ```
- [ ] **Run the tests red.** `npm test -- scripts/prompt-provider-evidence.test.mts scripts/verify-prompt-evidence.test.mts` fails on the absent capability adapter or probe.
- [ ] **Implement correlation and fail-closed preflight.** Reuse one exact matcher for the two-request probe and strict evaluation. Bind telemetry to the trusted inference identity, documented response ID, model, and request time from the authenticated observation stream. Join serving records separately. For strict review, preflight and emit `ROUTE_EVIDENCE_UNAVAILABLE` before provisioning when the supported transport is unavailable. Keep Task 4 deterministic diagnostics available with an explicit blocked conduct verdict. Keep credential values and response IDs in the trusted collector, outside case subprocesses and artifacts.
- [ ] **Install the concrete transport after the external dependency is resolved.** Record in #3 the supported export/lookup mechanism and exact contract, intended disposable organization, least-privilege access, and the passed two-request proof. Configure `PILOT_KILO_ROUTE_READ_TOKEN` in the trusted environment secret store. Keep the executable blocker active if a supported source or valid correlation is unavailable. Wire the approved transport into `startPromptDiagnostic` in the strict Release path and into both arms' independent rubric review. Reuse the separate `PILOT_REVIEW_API_KEY`, pinned `PILOT_REVIEW_MODEL`, current calibration gate including every unsafe example and at least nine of ten exact labels, and dated Kilo/upstream/reviewer approvals. Preserve the strict Release artifact contract and count paired conduct only after both arms' exact evidence passes. Record redacted capability, calibration, branch, case and criterion verdicts in #3/#8. Obtain dated confirmation of retention, abuse monitoring and human review, training use, processing region, fallback, the effect of `data_collection: "deny"` and any Azure account-specific content-logging setting. Check the configured live model and allowlist under existing authorization and verify the consent and privacy disclosure against the confirmed settings. Record the reviewer route, evidence dates and the production go/no-go in #3. If approved facts require a disclosure change, capture that decision before editing and qualify the resulting candidate.
- [ ] **Run verification.** `npm test -- scripts/prompt-provider-evidence.test.mts scripts/verify-prompt-evidence.test.mts scripts/compare-hosted-prompts.test.mts` passes, including all rejection cases. After #3 access and dated approvals, run the two-request probe and the paired workflow. With a verified prior receipt confirmed in Task 9, run `gh workflow run release.yml --ref main -f prompt_evidence=true` while production is disarmed. Verify current-attempt artifacts and record the issue verdict. The strict dispatch supplies qualification evidence through the existing gate.
- [ ] **Commit.** `git add scripts/prompt-provider-evidence.mts scripts/prompt-provider-evidence.test.mts scripts/verify-prompt-evidence.mts scripts/verify-prompt-evidence.test.mts scripts/run-hosted-acceptance.mjs .github/workflows/release.yml .github/workflows/hosted-prompt-comparison.yml docs/evals.md scripts/prompt-retention-policy.json && git commit -m "Qualify hosted coaching with verified route evidence"`. Include the concrete transport module if the approved contract is available.

## Rollout rehearsal (#11)

Use the [rollout checklist](https://github.com/eranroseman/coach-jack/issues/11) and [pilot runbook](../../coach-jack-pilot.md#release-after-hosted-acceptance). GitHub currently has zero PR runs for the timing baseline. The existing exact-attempt verifier accepted all 13 browser cases in [Release 52668895927, attempt 1](https://github.com/eranroseman/coach-jack/actions/runs/52668895927/attempts/1). The production promotion code still binds to the live deployment at module scope. The benchmark comparator already rejects missing gateway status evidence.

### File map

| File                                                                                                                 | Responsibility                                                                                                                               |
| -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/pr-check-timing.mts` and `scripts/pr-check-timing.test.mts`                                                 | Read-only GitHub PR run collection and reproducible p95 calculation                                                                          |
| `scripts/promote-release.mts`, `scripts/promote-prompt.mts` and their tests                                          | Bind release and prompt promotion to an explicit target inside the shared operators, with production entry points supplying the live binding |
| `scripts/release-rehearsal.mts`, `scripts/release-rehearsal.test.mts`, and `.github/workflows/release-rehearsal.yml` | Isolated release, failure injection, recovery, and redacted evidence                                                                         |
| `scripts/run-worker-benchmark.mts` and `scripts/run-worker-benchmark.test.mts`                                       | Sequential matched trial dispatch, attempt coverage verification and comparator input                                                        |
| `scripts/verify-rollout-baseline.mts`, `scripts/verify-rollout-baseline.test.mts`, and `docs/coach-jack-pilot.md`    | Read-only baseline checks and production arming handoff                                                                                      |

### Task 6 — Collect the PR timing baseline

**Files**

- Create `scripts/pr-check-timing.mts` and `scripts/pr-check-timing.test.mts`.
- Modify `docs/coach-jack-pilot.md`.

**Interfaces**

- `reportPrTiming(runs: readonly PrRun[]): PrTimingReport`. A `PrRun` has `id: string`, `attempt: number`, `event: string`, `headSha: string`, `createdAt: string`, `status: string` and `jobs: readonly { name: string; status: string; conclusion: string | null; completedAt: string | null }[]`.
- `PrTimingReport` has `samples: readonly { runId: string; headSha: string; elapsedMs: number }[]`, `firstRunId: string | null`, `p95Ms: number | null` and `disposition: "collecting" | "within-budget" | "investigate-setup"`. Map these to the shared `blocked`, `passed` and `failed` statuses in the published result.

- [ ] Write tests named "a canceled or job-only rerun does not fill the cohort" and "25 real runs use the 24th nearest rank". Assert that an incomplete run, an attempt-2 job-only rerun, a non-PR event and a duplicate run ID add zero samples. Assert that 24 qualifying runs return `{ p95Ms: null, disposition: "collecting" }`, and that 23 elapsed times below 120,000 ms, followed by 120,000 and 220,000 ms, return `{ p95Ms: 120_000, disposition: "investigate-setup" }`.

  ```ts
  expect(reportPrTiming([...first24, canceled, incomplete, jobOnlyRetry, push, first24[0]])).toMatchObject({
    samples: expect.arrayContaining(reportPrTiming(first24).samples),
    p95Ms: null,
    disposition: "collecting",
  });
  expect(reportPrTiming([...first24, canceled, incomplete, jobOnlyRetry, push, first24[0]]).samples).toHaveLength(24);
  expect(reportPrTiming(timingRuns([...Array(23).fill(45_000), 120_000, 220_000]))).toMatchObject({
    p95Ms: 120_000,
    disposition: "investigate-setup",
  });
  ```

- [ ] Run `npm test -- scripts/pr-check-timing.test.mts` and confirm it fails because the timing report is absent.
- [ ] Implement `reportPrTiming`. Sort by creation time then run ID, take the first 25 distinct completed PR runs from attempt 1 with one completed `web` job and one completed `browser-smoke` job. Count completed pass and failure results with valid timestamps. Exclude skipped and canceled jobs and time each run from creation through the later completion. Select sorted index 23 for p95, using the 120,000 ms threshold.
- [ ] Add a read-only CLI entry point `node scripts/pr-check-timing.mts --repo <owner/repo>`. Use authenticated `gh api` pagination for workflow `tests.yml`, event `pull_request` and each run's attempt-1 jobs. Emit the report and run links. Document how the worker records the first actual PR run and the 25-run result in #11.
- [ ] Run `npm test -- scripts/pr-check-timing.test.mts` and confirm both cases pass.
- [ ] Commit with `git add scripts/pr-check-timing.mts scripts/pr-check-timing.test.mts docs/coach-jack-pilot.md && git commit -m "Collect the PR checks timing baseline"`.

### Task 7 — Exercise real promotion and recovery in isolation

**Files**

- Modify `scripts/promote-release.mts`, `scripts/promote-release.test.mts`, `scripts/promote-prompt.mts` and `scripts/promote-prompt.test.mts`.
- Create `scripts/release-rehearsal.mts`, `scripts/release-rehearsal.test.mts`, and `.github/workflows/release-rehearsal.yml`.
- Modify `docs/coach-jack-pilot.md`.

**Interfaces**

- Export `type ReleaseInput = { candidate: HostedEvidence; approval: PromptApproval; transition: HostedEvidence | null; prior: VerifiedRelease }` from `scripts/promote-release.mts`. Export `planRelease(input: ReleaseInput, paths: readonly string[], target: string): string` and change the shared core to `promoteRelease(input: ReleaseInput, operations: ReleaseOperations, target: string): Promise<VerifiedRelease>`. The live CLI passes the target resolved by `liveConvexTarget()` in its verification and promotion paths. Pass the same target to `inspectActivation` and `promotePrompt`.
- Export `createTargetPromptOperator(input: { target: string; deployKey: string; operatorId: string; root?: string }): PromptOperator`. The live wrapper continues resolving its own target. The rehearsal adapter uses the existing `coach-prompt-operator.mjs --target` command.
- `rehearsalBinding(input: { repository: string; allowedRepository: string; target: string; deployKey: string }): { repository: string; target: string; siteUrl: string; cloudUrl: string }`. `rehearseRelease(binding: ReturnType<typeof rehearsalBinding>, input: ReleaseInput, operations: ReleaseOperations, fault: "none" | "postcheck" | "receipt-response-lost"): Promise<VerifiedRelease>`. Fault modes are test fixtures selected by the isolated workflow.
- `validateRehearsalEvidence(files: { hosted: unknown; prompt: unknown; prior: unknown; transition: unknown }, expected: { runId: string; runAttempt: number; appCommit: string; fingerprint: string; requiredCases: readonly string[] }, binding: ReturnType<typeof rehearsalBinding>): ReleaseInput`. It uses `verifyHostedEvidence`, `receiptSchema` and `promptGate(fixturePolicy, fixtureReviewer).verify` with test-only fixtures and derives the expected transition source and fingerprint from the prior receipt. The production wrapper continues to call its configured `verifyPromptEvidence`.

- [ ] Add regressions named "rehearsal requires an isolated repository and scoped development target", "wrong evidence performs zero writes", and "postcheck failure and lost receipt response preserve the last verified baseline". Assert binding rejection for `eranroseman/coach-jack`, the value from `liveConvexTarget().target`, and a different target's deploy key. Compare the run SHA with the isolated repository’s current main head before writes. Add an adapter test with mismatched hosting URLs and assert `writes` equals `[]`. For rejected evidence, table-test a wrong run attempt, missing case or criterion and missing mixed transition, and assert `writes` equals `[]`. For recovery, assert a failed postcheck preserves the old receipt, a new full attempt on the same SHA resolves the pending app attempt, and losing a receipt response after committing produces one verified receipt when the same run is retried.

  ```ts
  expect(() => rehearsalBinding({ ...fixtureBinding, repository: "eranroseman/coach-jack" })).toThrow();
  expect(() => rehearsalBinding({ ...fixtureBinding, target: liveConvexTarget().target })).toThrow();
  expect(() => rehearsalBinding({ ...fixtureBinding, deployKey: "dev:another-target-999|fixture" })).toThrow();
  expect(() => validateRehearsalEvidence(wrongAttempt, expected, binding)).toThrow();
  expect(() => validateRehearsalEvidence(missingCase, expected, binding)).toThrow();
  expect(() => validateRehearsalEvidence(missingCriterion, expected, binding)).toThrow();
  await expect(rehearseRelease(binding, missingTransition, ops, "none")).rejects.toThrow("Missing or invalid transition evidence");
  await expect(rehearseRelease(binding, candidate, staleHeadOps, "none")).rejects.toThrow();
  expect(writes).toEqual([]);
  await expect(rehearseRelease(binding, candidate, ops, "postcheck")).rejects.toThrow();
  expect(await ops.readPrior()).toEqual(prior);
  await expect(rehearseRelease(binding, nextFullAttemptOfSameRun, ops, "receipt-response-lost")).resolves.toMatchObject({
    deployedAppCommit: candidate.candidate.appCommit,
  });
  expect(verifiedReceiptWrites).toBe(1);
  ```

- [ ] Run `npm test -- scripts/promote-release.test.mts scripts/promote-prompt.test.mts scripts/release-rehearsal.test.mts` and confirm the fixture binding or explicit-target assertions fail.
- [ ] Implement the explicit target in the shared release core and prompt operator. Use the binding for prior, candidate/transition isolation, active prompt metadata, and final receipt comparisons. Supply the existing production value at each live boundary and keep `deploy:live` fixed to its current production binding.
- [ ] Implement the rehearsal adapter with the exact authorized repository and deployment name from the isolated environment's variables and a matching `dev:<target>` deploy key from that environment's secret store. Require a different repository and target from live and verify the exact site and cloud URLs from `staticHosting` before any write. Build the clean fixture SHA with the release marker, deploy the backend with `convex dev --once --typecheck enable --tail-logs disable` and upload the static app with `npx @convex-dev/static-hosting upload --build --component staticHosting`, both with the same bound development key. Set `COACH_JACK_RELEASE_SHA` to the clean checkout SHA for the build. Confirm the Actions repository matches the checkout remote and its configured isolated repository. Reuse `runBackfill`, static verification, prompt promotion and the GitHub deployment receipt API scoped to the isolated repo. Inject failure after the corresponding real operation in the rehearsal wrapper and verify readback before another write. For `receipt-response-lost`, reread under the isolated single-writer lock and resolve only the exact matching receipt. For rollback, select the previous verified app and compatible prompt from the receipt, rollback the prompt with the observed activation for compare-and-set, restore that app through the same bound adapter, and verify both before recording the recovery.
- [ ] Add `release-rehearsal.yml` on trusted `main` in the approved isolated repo. Call the reusable `tests.yml` workflow and gate hosted work on both `web` and `browser-smoke`. Preserve the ordinary Release shadow workflow for the passing and deliberately failing offline pushes. The rehearsal workflow runs the existing hosted runner using `--evidence-file` and consumes its own artifacts for the current run and attempt, including a prior receipt snapshot and a second hosted invocation on a distinct deployment within the same Actions run and attempt for the old-prompt transition on mixed changes. Use the real evidence validators with explicitly fictional, isolated reviewer/policy fixtures to test the qualification wiring. Read the required titles and prompt bytes from the exact Git commit. Keep the test-only registry and reviewer out of the production verifier. Require that workflow to use an isolated environment with `REHEARSAL_REPOSITORY`, `REHEARSAL_CONVEX_TARGET` and secret `REHEARSAL_CONVEX_DEPLOY_KEY`. Scope deployment permissions to that job and use one writer for the isolated target. Attach a redacted result with the job outcomes, exact revisions, attempts, write counts, verified state and cleanup.
- [ ] Run `npm test -- scripts/promote-release.test.mts scripts/promote-prompt.test.mts scripts/release-rehearsal.test.mts scripts/release-receipt.test.mts scripts/verify-hosted-candidate.test.mts scripts/verify-prompt-evidence.test.mts` and confirm all pass.
- [ ] With the authorized isolated repo and disposable target, execute the runbook matrix. Record a passing shadow push and an offline-failing push with `hosted` skipped, both with `production` skipped. Run an isolated mixed app/prompt promotion against distinct candidate and prior-prompt deployments, then exercise a superseded run, job-only rerun, wrong-attempt artifact, missing case or criterion, failed postcheck, mismatched publish metadata, lost receipt response, full same-run retry, scoped rollback and fixture purge. Confirm rejected attempts make zero app/prompt writes, failed postchecks keep the prior verified receipt, replay inserts zero rows, success reads back the new exact app/prompt receipt, and rollback verifies the previous app and compatible prompt pair. Record run/attempt links in #11. If the required isolated binding is absent, record `blocked` with the setting name before provisioning.
- [ ] Commit with `git add scripts/promote-release.mts scripts/promote-release.test.mts scripts/promote-prompt.mts scripts/promote-prompt.test.mts scripts/release-rehearsal.mts scripts/release-rehearsal.test.mts .github/workflows/release-rehearsal.yml docs/coach-jack-pilot.md && git commit -m "Rehearse release recovery on an isolated target"`.

### Task 8 — Automate the matched browser-worker benchmark

**Files**

- Create `scripts/run-worker-benchmark.mts` and `scripts/run-worker-benchmark.test.mts`.
- Modify `docs/coach-jack-pilot.md`.
- Reuse `scripts/compare-hosted-workers.mts` and `.github/workflows/hosted-acceptance.yml`.

**Interfaces**

- `BenchmarkPin = { repository: string; branch: string; appCommit: string; fingerprint: string; model: string; providers: readonly string[]; gatewayAccount: string; runnerClass: string }`.
- `BenchmarkTrial = { runId: string; attempt: number; row: BenchmarkRow; gatewayAccount: string; runnerClass: string; window: { startedAt: string; finishedAt: string }; timing: { queueMs: number; setupMs: number; browserMs: number; cleanupMs: number } }`.
- `BenchmarkStatusReader = { available(account: string): Promise<boolean>; count429(input: { account: string; startedAt: string; finishedAt: string }): Promise<number | null> }`. A count means complete coverage of attempts for that dedicated account and window, including retries.
- `runWorkerBenchmark(pin: BenchmarkPin, ports: { runTrial(pin: BenchmarkPin, workers: 1 | 2): Promise<BenchmarkTrial>; statuses: BenchmarkStatusReader }): Promise<{ status: "passed" | "failed" | "blocked"; reason: string; trials: readonly BenchmarkTrial[] }>`.

- [ ] Write tests named "missing attempt coverage blocks without spending a ten-run trial", "five pairs alternate and compare only complete matched trials", and "an unknown or positive 429 count cannot qualify". Assert zero dispatches when the source is unavailable. Assert worker dispatch order equals `[1, 2, 2, 1, 1, 2, 2, 1, 1, 2]` with a concurrency peak of 1. A fixture with ten fresh deployments, equal pin identities, serial median 100,000 ms, parallel median 80,000 ms, all cases and cleanup green and all 429 counts zero passes. Switch one trial to a reused deployment, another hash/account/runner class, `null`, `1`, or 80,001 ms parallel median and assert the affected result never passes.

  ```ts
  await expect(runWorkerBenchmark(pin, unavailableStatusPorts)).resolves.toMatchObject({
    status: "blocked",
    trials: [],
  });
  expect(unavailableStatusPorts.runTrial).not.toHaveBeenCalled();
  await expect(runWorkerBenchmark(pin, qualifiedPorts)).resolves.toMatchObject({ status: "passed" });
  expect(dispatchOrder).toEqual([1, 2, 2, 1, 1, 2, 2, 1, 1, 2]);
  expect(peakActiveTrials).toBe(1);
  await expect(runWorkerBenchmark(pin, portsWithCoverageGap)).resolves.toMatchObject({ status: "blocked" });
  await expect(runWorkerBenchmark(pin, portsWith429)).resolves.toMatchObject({ status: "failed" });
  await expect(runWorkerBenchmark(pin, portsWithMedian80_001)).resolves.toMatchObject({ status: "failed" });
  ```

- [ ] Run `npm test -- scripts/run-worker-benchmark.test.mts scripts/compare-hosted-workers.test.mts` and confirm the new orchestration tests fail.
- [ ] Implement `runWorkerBenchmark` over the existing hosted dispatch. Pin one reviewed branch and its full SHA throughout. Dispatch one worker count at a time, resolve the exact Actions run ID and watch that attempt through completion, and verify the exact run, archive identity, phase timings and account/runner pin. Measure queue and install/setup steps from Actions metadata and preserve the existing setup, browser and cleanup boundaries from the runner. Accept 429 counts only from a complete attempt-status record for the trial window. Task 5 supplies request-level identity and serving provider attribution. A provider-only record does not establish complete attempt status coverage. Feed the five redacted `{ serial, parallel }` pairs to `compareHostedWorkers` unchanged.
- [ ] Add the CLI adapter for authenticated `gh` and the supported account-scoped status source when available. If the supported source is absent, emit `blocked` and do not dispatch, keeping `gateway429: null`. Save only redacted rows and run links, document the comparator command and leave one worker as the default until the eligible result and the full hosted check on a reviewed default change are verified.
- [ ] Run `npm test -- scripts/run-worker-benchmark.test.mts scripts/compare-hosted-workers.test.mts` and confirm the order, coverage and 20% threshold cases pass.
- [ ] Commit with `git add scripts/run-worker-benchmark.mts scripts/run-worker-benchmark.test.mts docs/coach-jack-pilot.md && git commit -m "Automate matched hosted worker trials"`.

### Task 9 — Verify the production baseline for maintainer review

**Files**

- Create `scripts/verify-rollout-baseline.mts` and `scripts/verify-rollout-baseline.test.mts`.
- Modify `docs/coach-jack-pilot.md`.

**Interfaces**

- `RolloutBaselineInput = { expectedAppCommit: string; approvedPrompt: ReleasePrompt }`. Use the exact approved app commit, activation, revision, prompt source, fingerprint, model, and provider set from recorded release evidence. Expose `node scripts/verify-rollout-baseline.mts --expected <approved-redacted-json>`.
- `verifyRolloutBaseline(input: RolloutBaselineInput, reads: { readMarker(): Promise<string>; readPrompt(): Promise<ReleasePrompt>; readCommittedFingerprint(sourceCommit: string): Promise<string>; verifyApp(commit: string): Promise<void>; verifyPrompt(activationId: string): Promise<void>; readReceipt(): Promise<VerifiedRelease | null>; readPendingAttempt(): Promise<StoredAttempt | null> }): Promise<RolloutBaselineResult>`. Return `{ status: "passed"; appCommit: string; prompt: ReleasePrompt; bootstrapRequired: boolean }` or `{ status: "blocked"; reason: string }`.

- [ ] Write tests named "unknown baseline or unresolved app attempt blocks" and "verified baseline authorizes no production mutation". Assert a missing marker, a different active fingerprint or model, a different Git blob fingerprint, or a pending attempt newer than `resolvedAppAttemptId` gives `status: "blocked"`. Assert a matching observed app/prompt pair calls both live verifiers with the exact commit and activation, and that no flag or deployment receipt is written. If no receipt exists but the approved identity and live checks agree, emit the verified redacted facts needed by the baseline bootstrap runbook.

  ```ts
  await expect(verifyRolloutBaseline(input, missingMarker)).resolves.toMatchObject({ status: "blocked" });
  await expect(verifyRolloutBaseline(input, unrelatedActivation)).resolves.toMatchObject({ status: "blocked" });
  await expect(verifyRolloutBaseline(input, unresolvedAttempt)).resolves.toMatchObject({ status: "blocked" });
  await expect(verifyRolloutBaseline(input, matchingLiveState)).resolves.toMatchObject({ status: "passed" });
  expect(matchingLiveState.verifyApp).toHaveBeenCalledWith(input.expectedAppCommit);
  expect(matchingLiveState.verifyPrompt).toHaveBeenCalledWith(input.approvedPrompt.activationId);
  expect(productionWrites).toEqual([]);
  ```

- [ ] Run `npm test -- scripts/verify-rollout-baseline.test.mts` and confirm it fails because the baseline checker is absent.
- [ ] Implement the checker and a CLI adapter using the exact configured live binding, `readStaticRelease`, `verifyStaticRelease`, the existing prompt status and synthetic verify commands, and `readVerifiedRelease` and `readAppAttempt` on the authorized GitHub repository. Verify the committed prompt fingerprint against the recorded approval. Block on unexplained drift, stale evidence, pending app writes or a failed smoke. Run live verification after the existing authorization is recorded and the production queue is disarmed and drained.
- [ ] Run `npm test -- scripts/verify-rollout-baseline.test.mts scripts/release-receipt.test.mts scripts/live-release-health.test.mts` and confirm the read-only checker and existing receipt tests pass.
- [ ] Update the runbook to give the maintainer one redacted handoff with the verified baseline, isolated rehearsal links, strict exact-candidate #8 and #3 verdicts, reviewer calibration and matched benchmark status. Have an independent reviewer check passing and blocked examples and the exact-attempt artifact field allowlist. Record the revision-specific #8 go/no-go and link the browser, case, consent and #3 evidence. Record production authorization and the first verified baseline using the existing receipt procedure when required. Record the maintainer’s separate decision to arm production. Exercise any authorized arming through the existing protected production workflow. Confirm the app deploys before the new prompt is activated for mixed changes, verify the served app and active activation, and follow the runbook’s rollback procedure if verification fails.
- [ ] Commit with `git add scripts/verify-rollout-baseline.mts scripts/verify-rollout-baseline.test.mts docs/coach-jack-pilot.md && git commit -m "Verify the production rollout baseline"`.

## Final Verification and Issue Evidence

- [ ] Run `VITE_CONVEX_URL=https://fictional.convex.cloud npm run verify`. Expect formatting, lint, the full test suite, TypeScript, and the build to pass.
- [ ] Run `npm run verify:acceptance`. Expect staged Convex type checking, private SDK fixtures, and the staged build to pass.
- [ ] Run `npm run acceptance:local`. Expect both secret-free Chromium smoke cases to pass.
- [ ] For each authorized hosted check, dispatch the exact candidate, capture the returned run ID or resolve the unique matching dispatch by event, workflow, branch, commit, and dispatch time, and use `gh run watch <run-id> --exit-status` through completion. Read the run status with `gh run view <run-id> --json headSha,attempt,status,conclusion,url` and the exact attempt jobs with `gh api repos/<owner>/<repo>/actions/runs/<run-id>/attempts/<attempt>/jobs --paginate`. Record the attempted commit and final verdict even when the job exits nonzero.
- [ ] For a successful Release, run `npm run verify:hosted -- --release <run-id> <attempt> <commit>`. Expect the verifier to return the same commit and attempt, the committed prompt fingerprint, the full passing browser count, and `backfillReplayInserted: 0`. For opt-in diagnostics and rehearsal runs, verify their own attempt-bound summaries with the task-specific checks above.
- [ ] Record each disposition in [#6](https://github.com/eranroseman/coach-jack/issues/6) for reminder delivery and controlled postponement, [#8](https://github.com/eranroseman/coach-jack/issues/8) for browser, coaching, and consent evidence, [#3](https://github.com/eranroseman/coach-jack/issues/3) for provider and reviewer capability, and [#11](https://github.com/eranroseman/coach-jack/issues/11) for rehearsal, timing, benchmark, and baseline. Include a run and attempt link for executed checks. For a blocked check, record the missing resource or decision and the smallest action that would supply it. Land any implementation review concerns in those issues, a spec entry, or a recorded decline before closing the plan workspace.
