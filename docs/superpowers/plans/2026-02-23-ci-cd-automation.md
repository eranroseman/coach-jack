# Coach Jack CI/CD Automation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every PR fast, deterministic browser feedback and automatically move a verified `main` revision through disposable hosted acceptance, production delivery, and prompt activation when applicable.

**Architecture:** GitHub Actions runs offline checks and local Chromium without service credentials. A trusted `main` workflow binds hosted and prompt evidence to its own run attempt, then uses the existing scoped deploy and prompt tools under one production lock. The same workflow verifies the result on the live origin and records the last verified app and prompt revisions.

**Tech Stack:** GitHub Actions, Node.js 24, npm, Vitest, Playwright Chromium, Vite, Convex Auth, Convex Static Hosting, Kilo AI Gateway.

**Spec:** [Release automation specification](#release-automation-specification) in this document, the [pilot runbook](../../coach-jack-pilot.md), the [coaching release rubric](../../evals.md#recommended-release-checks), and the [prompt publishing design](../specs/2026-12-28-coaching-prompt-publishing-design.md).

## Global Constraints

- Use Node.js 24 and the versions pinned in `package-lock.json`.
- Use fictional accounts and disposable records. Keep coaching data, model requests and replies, credentials and browser session files out of Git, CI logs and artifacts.
- Keep the PR check secret-free and target a fresh loopback-only Convex backend.
- Target PR feedback under 120 seconds at p95, including queue and setup.
- Block production on failed, blocked, untested or missing required evidence.
- Preserve independent prompt publishing and rollback.
- Use the live binding from `scripts/convex-target.mjs` and a key scoped to that exact deployment. A rollout needs existing production authorization before enabling writes.
- Read `node_modules/convex/docs/what-to-use-when.md` and the relevant installed guide before editing Convex code. Keep test overlays out of production builds.

## Review Focus

1. A local smoke runner inherits a cloud target or fails mid-run. It must reject the cloud target and stop its disposable processes. Task 1.
2. A successful hosted artifact belongs to a previous run attempt or silently omits a required case. The production gate must reject it. Task 4.
3. A queued release reaches production after `main` advances. It must perform zero application and prompt writes. Task 11.
4. Two concurrent requests have the same model and overlapping timestamps but only one can be attributed to the test turn. Missing or ambiguous route evidence must block the release. Task 8.
5. The new app is live, but prompt verification or GitHub receipt publication fails. The previous verified receipt remains the rollback reference and a retry must reconcile the live state before writing. Tasks 10 and 11.

---

## Release automation specification

### PR checks and hosted performance

Run the existing format, lint, Vitest, type, and production build checks, plus an independent Chromium job that exercises admission, a direct activity save observed in a second signed-in browser context, and account isolation. Use the existing acceptance-only auth overlay backed by an anonymous local Convex instance. Drive the app without Kilo or Google credentials. Keep the hosted OAuth redirect and callback checks on the disposable cloud deployment.

Measure hosted wait time, setup, browser cases, and cleanup separately. Benchmark one worker against two on the same SHA, prompt, model, and runner class. Default to one worker until five matched pairs show at least a 20% improvement in median browser wall time with zero failed required cases, observable gateway rate-limit events, or cleanup failures. Retain existing required case coverage and fail on missing results. Recent baselines were 36 seconds p50 and 51 seconds p95 across 25 offline workflow runs. The [4m48s successful hosted run](https://github.com/eranroseman/coach-jack/actions/runs/52582419578) spent 59.48 seconds on plan decisions and 77.49 seconds on the 45-minute scenario.

### Release identity and outcomes

A push to trusted `main` checks out its exact SHA, confirms CI, and tests that SHA on a fresh hosted deployment. Keep the reviewed-branch diagnostic and its existing verifier. The new workflow can also be dispatched on `main` for a diagnostic run with no production writes. Required jobs and fresh same-run artifacts carry the evidence for automatic promotion.

Production verifies the expected commit, prompt fingerprint, required browser cases, visibility, legacy backfill rehearsal, and applicable prompt review before any Convex write. A required artifact must match the current run ID and attempt and come from its successful dependency. A job-only rerun that lacks current-attempt evidence fails before any production write. Enable production only when the provider evidence source, calibrated reviewer, release preflight, and disposable end-to-end rehearsal pass. While rolling out the automation, automatic shadow runs can report results with writes disabled. Use independently scoped GitHub environments for hosted acceptance and production. Keep production writes serialized across app, prompt-only, and recovery operations. Recheck the current remote `main` SHA while holding the production job lock, immediately before the first write. In-flight releases finish under the lock.

A candidate differing from the verified production app only in `prompts/coach-system.md` may activate the prompt independently. Record the tested candidate SHA and unchanged deployed app SHA. Mixed app/prompt changes require a disposable compatibility check for the new app with the prior approved prompt before deploying the app first. Recheck the recorded prior app and activation under the lock. Reuse the existing activation compare-and-set and stable request IDs. A candidate whose active fingerprint and model already match can reuse that activation after verifying it.

Verify the exact app SHA served on the bound origin and run the existing synthetic prompt check after changes. Record the new and previous verified app SHA and prompt activation/revision, plus run and attempt, only after both checks pass. Keep the last verified receipt on failure. App and prompt writes are separate and can partially succeed. Reconcile observed live state before retries, and use the existing authorized rollback operations with the last verified revisions. Run any remaining authorized legacy decline migration using dry run, apply, and a zero-insert replay. Keep incompatible schema rollback and destructive migrations outside the automatic rollout.

### Prompt evidence and privacy

Turn the applicable rubric in `docs/evals.md` into executable checks for tool routing, persisted records, and answer accuracy. Evaluate coaching conduct using a versioned independent reviewer calibrated on labeled fictional pass and fail cases. Missing or ambiguous evidence blocks the release. Prove that a machine-readable, request-correlated Kilo source supplies the actual observed provider before enabling production. The configured route list and aggregate counts are insufficient. Verify the observed route against dated retention evidence. Use only redacted case verdicts, timings, counts, revision identifiers, and policy references as durable evidence. Keep the evaluator input private and ephemeral.

See [GitHub’s deployment controls](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/control-deployments), [same-run artifacts](https://docs.github.com/en/actions/tutorials/store-and-share-data), [Playwright CI guidance](https://playwright.dev/docs/ci), and [Kilo request logs](https://kilo.ai/docs/collaborate/teams/analytics#request-logs).

## File map

| Area                                           | Files and responsibility                                                                                                                                                                                                                                                              |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Offline and browser CI                         | `.github/workflows/tests.yml`, `package.json`, `scripts/local-acceptance.mts`, `playwright.local.config.ts`, `e2e/local/smoke.spec.ts`, `e2e/fixtures/record.ts`                                                                                                                      |
| Disposable hosted runs                         | `.github/workflows/hosted-acceptance.yml`, `scripts/run-hosted-acceptance.mjs`, `playwright.config.ts`, `e2e/pilot.spec.ts`, `scripts/compare-hosted-workers.mts`, `scripts/hosted-acceptance-report.mts`, `scripts/hosted-release-evidence.mts`                                      |
| Coaching evaluation and attestation            | `scripts/prompt-evals.mts`, `scripts/hosted-acceptance/convex/acceptanceEvidence.ts`, `scripts/prompt-provider-evidence.mts`, `scripts/prompt-retention-policy.json`, `scripts/prompt-conduct-review.mts`, `scripts/prompt-conduct-rubric.json`, `scripts/verify-prompt-evidence.mts` |
| Production promotion and verification          | `.github/workflows/release.yml`, `scripts/promote-release.mts`, `scripts/promote-prompt.mts`, `scripts/deploy-live.mjs`, `vite.config.ts`, `scripts/live-release-health.mts`, `scripts/release-receipt.mts`                                                                           |
| Operational entry points and test expectations | `docs/coach-jack-pilot.md`, `docs/evals.md`, colocated Vitest files and `web/hostedAcceptanceRunner.test.ts`                                                                                                                                                                          |

## Implementation tasks

Tasks 1–2 deliver executable PR feedback. After committing the Task 3 trial support, collect its benchmarks while Tasks 4–6 run. Task 5 enables the automatic hosted shadow run. Tasks 7–10 add prompt evidence and independent publishing. Start the Task 8 provider capability probe early so an external dependency cannot surprise the production rollout. Task 11 connects the verified production path after the rehearsal and arming criteria pass. Each task owns a separate commit. When using SDD reports, record each Concern in a GitHub issue, this specification, or a recorded decline before closing the workspace, per `AGENTS.md`.

### Browser CI and hosted performance

#### Task 1. Run the staged app against local Convex in Chromium

**Files**

- Create `scripts/local-acceptance.mts`, `playwright.local.config.ts`, `e2e/local/smoke.spec.ts`, and `e2e/fixtures/record.ts`.
- Modify `scripts/run-hosted-acceptance.mjs`, `package.json`, `playwright.config.ts`, and `e2e/pilot.spec.ts`.
- Test `scripts/local-acceptance.test.mts`.

**Interfaces**

- `npm run acceptance:local` invokes `node scripts/run-hosted-acceptance.mjs --smoke-local`. After `prepare(directory)`, it calls `runLocalAcceptance({directory, provisionAccounts, requiredCases})` in `scripts/local-acceptance.mts`. The function returns `Promise<void>` and throws a safe fixed error when the smoke cannot pass.
- Extend existing `provisionAccounts(cloudUrl, bindProfile, personas?)` with an optional role-to-username-prefix map. The local map is `{alice: "alice", bob: "bob", uninvited: "uninvited"}`. Its return values are `{username: string, password: string}` per role and stay in process memory. Keep the existing hosted personas as the default.
- `localConvexTarget(envFile: string): {deployment: string, cloudUrl: string}` parses the generated dotenv text and requires an `anonymous:anonymous-*` deployment and an `http://127.0.0.1:<port>/` origin. `withLocalServices<T>(start: (register: (stop: () => Promise<void>) => void) => Promise<T>): Promise<T>` drains registered stop operations in reverse order, including when startup or a later operation fails.
- Browser inputs are `LOCAL_ACCEPTANCE_BASE_URL` and `LOCAL_ACCEPTANCE_ACCOUNTS`; the separate config selects only `e2e/local`, one Chromium worker, zero retries, and a 30-second case timeout. The hosted config ignores `**/local/**`. Reuse the existing `signIn` navigation, `openWeek`, `completedRow` and `logFromForm` selectors via `e2e/fixtures/record.ts`; pass the origin and credentials to `signIn` and keep each suite's context ownership with that suite.

- [ ] Add local runner tests for deployment selection and cleanup.

  ```ts
  expect(localConvexTarget("CONVEX_DEPLOYMENT=anonymous:anonymous-agent\nVITE_CONVEX_URL=http://127.0.0.1:3210")).toEqual({
    deployment: "anonymous:anonymous-agent",
    cloudUrl: "http://127.0.0.1:3210",
  });
  expect(() => localConvexTarget("CONVEX_DEPLOYMENT=prod:accident\nVITE_CONVEX_URL=https://fictional.convex.cloud")).toThrow("Local acceptance requires an anonymous loopback deployment.");
  expect(() => localConvexTarget("CONVEX_DEPLOYMENT=anonymous:anonymous-agent\nVITE_CONVEX_URL=http://127.0.0.1:3210@fictional.example.test/")).toThrow("Local acceptance requires an anonymous loopback deployment.");
  await expect(withLocalServices(async (register) => {
    register(stopBackend);
    register(stopVite);
    throw new Error("Local acceptance did not pass.");
  })).rejects.toThrow("Local acceptance did not pass.");
  expect(stopped).toEqual(["vite", "convex"]);
  ```

- [ ] Add the two local Playwright cases with independently authenticated browser contexts. Attach Bob and Alice's second context to Week before Alice saves, and verify the receipt date and one matching row using the actual date shown in the form.

  ```ts
  // "an invited account shares a saved activity across sessions and keeps it private"
  await expect(aliceSecond.getByRole("heading", { name: "Completed activities" })).toBeVisible();
  await expect(completedRow(aliceWeek, date, "Fictional smoke walk", 20)).toHaveCount(1);
  await expect(completedRow(bobWeek, date, "Fictional smoke walk", 20)).toHaveCount(0);
  // "a signed-in uninvited account cannot start a record"
  await expect(uninvited.getByRole("heading", { name: "Invitation required" })).toBeVisible();
  await expect(uninvited.getByRole("button", { name: "Sign out" })).toBeVisible();
  await expect(uninvited.getByRole("button", { name: "Start my coaching record" })).toHaveCount(0);
  ```

- [ ] Run `npm test -- scripts/local-acceptance.test.mts` and `npm run acceptance:local`. Expect missing local runner imports and a missing npm command, respectively.
- [ ] Add `--smoke-local` to the staged runner and implement `localConvexTarget`. Use the existing fresh temp directory and a local child environment allowlisting only required OS/tool cache settings plus `CONVEX_AGENT_MODE=anonymous`. Run `convex init`, validate its `.env.local`, then apply the fictional Google client settings with `convex env set --from-file`. The installed CLI starts a temporary backend for `env set`.
- [ ] Implement `withLocalServices` and start `convex dev --typecheck enable --tail-logs disable`. Register its stop callback upon spawn. Poll `pilot:viewer` for `signedOut` for up to 30 seconds. Use the existing acceptance account and invitation functions through the local CLI, granting invitations to Alice and Bob only.
- [ ] Build the staged app against the validated loopback URL and await `vite.preview({root: directory, preview: {host: "127.0.0.1", port: 0}})`. Register its close callback immediately. Resolve the bound port from `httpServer.address()`. From the repository root run `playwright test --config playwright.local.config.ts --reporter=json` asynchronously so the preview server can answer requests. Apply a 60-second browser deadline, stop remaining processes on timeout, and remove the staged directory after both services stop. Reuse the case pass checker in `scripts/hosted-acceptance-report.mts` with both exact titles from this task and redacted error output.
- [ ] Register `npm run acceptance:local`, the local config, and the shared browser steps. Keep the existing hosted HTTPS guard in `e2e/pilot.spec.ts`.
- [ ] Exercise the local runner with a fake browser that omits one required title. Assert `expect(exitCode).toBe(1)` and `expect(log).not.toContain(fictionalPassword)`. In that fixture run, supply sentinel ambient cloud key and URL values. Record the child environment in memory and assert `expect(childEnv.CONVEX_DEPLOY_KEY).toBeUndefined()` and `expect(childEnv.VITE_CONVEX_URL).not.toBe(cloudSentinel)`.
- [ ] Run `npx playwright install --with-deps chromium`, then `npm run acceptance:local`, `npm test -- scripts/local-acceptance.test.mts web/hostedAcceptanceRunner.test.ts`, and `npm run e2e:pilot -- --list`. Expect two local passes, passing runner tests, and only the existing manifest's hosted cases listed by the hosted command. Run `npm run verify:acceptance` once as a compatibility check for the staged build command.
- [ ] Commit the Task 1 files as `Exercise the staged app in local Chromium`.

#### Task 2. Make the browser job part of every PR check

**Files**

- Modify `.github/workflows/tests.yml` and `docs/coach-jack-pilot.md`.
- Test `web/hostedAcceptanceRunner.test.ts`.

**Interfaces**

- Consume `npm run acceptance:local` from Task 1. Publish the `web` and `browser-smoke` job conclusions on the existing `Tests` workflow events.

- [ ] Add `the PR browser job executes Chromium without hosted credentials` using the `browser-smoke` job text from `.github/workflows/tests.yml`.

  ```ts
  expect(workflow).toMatch(/permissions:\s+contents: read/);
  expect(web).toContain("run: npm run verify");
  expect(browser).toMatch(/npm ci[\s\S]+playwright install --with-deps chromium[\s\S]+npm run acceptance:local/);
  expect(browser).not.toMatch(/secrets\.|environment:/);
  ```
- [ ] Run `npm test -- web/hostedAcceptanceRunner.test.ts -t 'the PR browser job'`. Expect the browser job assertion to fail.
- [ ] Add the independent `browser-smoke` job after `web`, with Node 24, existing npm lockfile caching, `persist-credentials: false`, and a four-minute job cap. Remove the discovery-only and duplicate staged-build steps from `web`; the local runner exercises the staged build and both browser paths. Reuse the workflow's existing same-ref cancellation. Document the two commands for local reproduction and retain the staged-build-only command for troubleshooting.
- [ ] Run the targeted test, then observe the next GitHub PR run reporting both checks. Using `gh run list --workflow tests.yml --event pull_request --limit 25` and `gh run view <run-id> --json jobs,createdAt,updatedAt`, calculate nearest-rank p95 from PR event to completed `Tests` run over the first 25 completed runs containing both jobs. Record the baseline and the result in the rollout PR. Investigate browser install, Convex download or runner startup if it is 120 seconds or more; keep the browser check enabled. The prior 25 `Tests` runs had p50 36 seconds and p95 51 seconds.
- [ ] Commit the Task 2 files as `Require executable browser smoke in fast CI`.

#### Task 3. Benchmark two hosted workers and promote only on pass

**Files**

- Modify `scripts/run-hosted-acceptance.mjs`, `e2e/pilot.spec.ts`, `.github/workflows/hosted-acceptance.yml`, and `docs/coach-jack-pilot.md`.
- Create `scripts/compare-hosted-workers.mts`.
- Test `scripts/compare-hosted-workers.test.mts` and `web/hostedAcceptanceRunner.test.ts`.

**Interfaces**

- Hosted CLI `--browser-workers 1|2` defaults to `1`. Optional diagnostic dispatch input `browser_workers` is a choice with values `1` and `2`. Forward it explicitly to the runner and to `browserSmoke` as its last options argument `{workers: 1 | 2}`. Keep `browserSmoke` returning its existing redacted report lines and checking every required title. Scope `test.describe.configure({mode: "parallel"})` to this hosted two-worker mode. Retries remain `0`.
- A redacted benchmark row is `{ appCommit: string, fingerprint: string, model: string, providers: string[], workers: 1 | 2, browserMs: number, requiredCasesPassed: boolean, cleanupPassed: boolean, gateway429: number | null }`. The runner records browser wall time and worker count; associate these with existing candidate evidence and reliably scoped gateway status counts. Use `null` for missing counts. `compareHostedWorkers(pairs: readonly {serial: BenchmarkRow, parallel: BenchmarkRow}[]): {eligible: boolean, improvement: number}` consumes five pairs and its CLI exits nonzero when ineligible.

- [ ] Add `the hosted worker trial enforces one or two workers` and `the hosted worker trial cannot promote incomplete or unsafe results`. Include a valid five-pair fixture with serial `browserMs: 200_000` and parallel `browserMs: 155_000` for each pair and vary the fields below independently.

  ```ts
  expect(compareHostedWorkers(goodPairs)).toEqual({ eligible: true, improvement: 0.225 });
  expect(compareHostedWorkers(goodPairs.slice(0, 4)).eligible).toBe(false);
  expect(compareHostedWorkers(withParallel({ browserMs: 161_000 })).eligible).toBe(false);
  expect(compareHostedWorkers(withParallel({ requiredCasesPassed: false })).eligible).toBe(false);
  expect(compareHostedWorkers(withParallel({ cleanupPassed: false })).eligible).toBe(false);
  expect(compareHostedWorkers(withParallel({ gateway429: 1 })).eligible).toBe(false);
  expect(compareHostedWorkers(withParallel({ gateway429: null })).eligible).toBe(false);
  expect(compareHostedWorkers(withParallel({ fingerprint: "different" })).eligible).toBe(false);
  ```

- [ ] Run `npm test -- scripts/compare-hosted-workers.test.mts web/hostedAcceptanceRunner.test.ts`. Expect missing comparator and worker option failures.
- [ ] Implement the worker option and comparator. Pass `--workers` to Playwright and let the two-worker mode run the plan-decisions and 45-minute-week scenarios as independent cases in the same file. Verify their `decisions` and `duration` fixture accounts remain distinct. Preserve all other case-owned fixtures, the cleanup hook, and the required-case manifest. Measure elapsed time around the Playwright invocation including its teardown. Emit worker count, browser time, and redacted per-case outcomes. Compare `(serial median - parallel median) / serial median` to `0.20` across five pairs with the same app SHA, prompt fingerprint, model and provider set. Require every case and cleanup to pass at both counts and complete gateway status evidence with no 429s in either group.
- [ ] Run the targeted tests and dispatch five matched pairs at worker counts `1` and `2`, alternating order on fresh deployments through the existing trusted-main hosted workflow. Pin the same reviewed candidate, use the same gateway setup, and serialize pairs to avoid cross-run contention. Collect verified 429 counts for the dedicated test gateway account and each run window. If the available evidence cannot establish those counts, leave the default at one. Run `node scripts/compare-hosted-workers.mts <redacted-pairs.json>` and record the matched run links and metrics in the rollout PR. For reference, the observed plan-decisions and 45-minute cases took 59.48 and 77.49 seconds in the [4m48s hosted run](https://github.com/eranroseman/coach-jack/actions/runs/52582419578).
- [ ] Commit the trial support and comparison outcome as `Measure isolated hosted browser workers`. If the comparator passes, set the normal hosted job to two workers and rerun the exact reviewed change once with the full hosted gate before committing `Use two verified hosted browser workers`. Keep one worker when the comparator blocks promotion.

### Hosted evidence and delivery foundations

#### Task 4. Produce and validate hosted release evidence

**Files:** Modify `scripts/run-hosted-acceptance.mjs`, `scripts/hosted-acceptance-report.mts`, and its test. Create `scripts/hosted-release-evidence.mts` and `scripts/hosted-release-evidence.test.mts`.

**Interfaces:** `projectRequiredCases(suites, required: readonly string[]): HostedCase[]` projects `{id: string, status: "passed" | "failed" | "timedOut" | "skipped" | "interrupted", durationMs: number}`. `HostedEvidence` contains exactly `{version: 1, runId: string, runAttempt: number, appCommit: string, sourceCommit: string, fingerprint: string, deployment: string, activationId: string, model: string, providers: string[], startedAt: string, finishedAt: string, visibility: "passed", cases: HostedCase[], backfill: {dryRun: Counts, apply: Counts, replay: Counts}}` with `Counts = {pages: number, eligible: number, inserted: number}`. `verifyHostedEvidence(input: unknown, expected: {runId: string, runAttempt: number, appCommit: string, sourceCommit: string, fingerprint: string, requiredCases: readonly string[]}): HostedEvidence` is the common validator. The runner accepts `--evidence-file <path>` only in hosted CI with valid `GITHUB_RUN_ID` and `GITHUB_RUN_ATTEMPT`.

- [ ] Add `accepts exact evidence and refuses previous attempts or missing and duplicate cases`. Use fixture run `"123"`, attempt `2`, app `"a".repeat(40)`, source `"b".repeat(40)`, fingerprint `"c".repeat(64)`, required `["login", "week"]`, and successful backfill counts of `[[1,1,0], [1,1,1], [1,0,0]]` in pages/eligible/inserted order. Assert `expect(verifyHostedEvidence(valid, expected)).toEqual(valid)`. Assert rejection of attempt `1`, another run, mismatched SHA or fingerprint, any non-passing result, duplicate/missing `week`, unknown fields, or replay insertion. In the report test, assert a private sentinel in errors, attachments, or annotations is absent from `JSON.stringify(projectRequiredCases(...))`.
- [ ] Run `npm test -- scripts/hosted-release-evidence.test.mts scripts/hosted-acceptance-report.test.mts`. Expected red on missing exports.
- [ ] Implement the evidence verifier and report projection. Validate exact keys and values, finite nonnegative durations, positive integer page/attempt counts, ordered timestamps, and the exact required set with no duplicates. Derive expected fingerprint from the committed prompt bytes in the release driver. Retain the existing redacted console summaries for diagnostics.
- [ ] Wire `--evidence-file` into the runner. Write JSON with exclusive creation and mode `0600` after cases, backfill purge, invitation cleanup, and closing activation/model checks pass. Keep `--prompt-source` capable of selecting an older Git source while the hosted app checkout stays at the candidate SHA.
- [ ] Run the red-step command plus `npm test -- web/hostedAcceptanceRunner.test.ts scripts/verify-hosted-candidate.test.mts`. Expect all tests to pass. Commit as `Emit versioned hosted release evidence`.

#### Task 5. Run trusted main acceptance automatically

**Files:** Modify `.github/workflows/tests.yml`. Create `.github/workflows/release.yml`. Modify `docs/coach-jack-pilot.md` to describe the automatic shadow run and legacy reviewed-branch diagnostics.

**Interfaces:** `Release` has jobs `checks` and `hosted` in this task. `checks` calls `tests.yml` via `workflow_call`, including the browser smoke job. `hosted` depends on `checks` and produces the one-file artifact `hosted-evidence-${{ github.run_attempt }}` with file `hosted-evidence.json`. The trusted run checkout and expected app and prompt refs are `github.sha`. Read a prior verified receipt in the automated path once Task 6 lands. Initially the shadow run needs no receipt. Use `PILOT_CONVEX_PROJECT`, `PILOT_CONVEX_ACCESS_TOKEN`, `PILOT_KILO_API_KEY`, and optional `PILOT_COACH_MODEL` from `hosted-acceptance`.

- [ ] Record the current failing acceptance criterion. A push to the test repository's default `main` starts `Tests` and never starts a `Release` workflow.
- [ ] Add `workflow_call` to `tests.yml` and have the new `Release` workflow own `main` pushes. Preserve the PR and existing `master` push checks. Use exact SHA checkout with `persist-credentials: false`, npm cache and Node.js 24. Key PR cancellation to `github.ref` and reusable checks to `github.run_id` so they cannot cancel a production job. Restrict `Release` to `refs/heads/main`. A `workflow_dispatch` run is diagnostic-only.
- [ ] Add the hosted job with phase timings for deploy, fixture provisioning, browser and cleanup. Use the same preflight, Chromium installation and scoped runner as the legacy diagnostic. Write evidence inside `RUNNER_TEMP` and upload that file alone after success. Pin immutable artifact upload and download actions to verified upstream SHAs. Use the existing `hosted-acceptance` concurrency group with `queue: max` and `cancel-in-progress: false` in both workflows sharing the gateway quota. When an automatic push reaches the hosted job after `main` advances, stop it before provisioning. The final production freshness check remains inside its own lock.
- [ ] Use an isolated GitHub Actions rehearsal repository with `main` and the authorized disposable environment. Push a fixture revision with passing checks and monitor it through completion. Assert the run starts without dispatch, `checks → hosted` succeeds, the file identifies that SHA and run attempt, and no production job exists. Repeat with a failing check and assert no hosted job starts. Run `npm run verify` on the change. Commit as `Run hosted acceptance on main pushes`.

#### Task 6. Verify the deployed app and persist the verified release

**Files:** Modify `vite.config.ts`, `scripts/deploy-live.mjs`, `scripts/deploy-live.test.mts`. Create `scripts/live-release-health.mts`, `scripts/live-release-health.test.mts`, `scripts/release-receipt.mts`, and `scripts/release-receipt.test.mts`.

**Interfaces:** A release build emits `/release.json` containing only `{version: 1, appCommit: string}`. `verifyStaticRelease(input: {siteUrl: string; appCommit: string}, fetcher: typeof fetch = fetch): Promise<void>` verifies the revision marker and same-origin app shell. `VerifiedRelease` contains `{version: 1, runId: string, runAttempt: number, testedAppCommit: string, deployedAppCommit: string, target: string, prompt: ReleasePrompt, previous: {deployedAppCommit: string, prompt: ReleasePrompt} | null}` with `ReleasePrompt = {sourceCommit: string, fingerprint: string, revisionId: string, activationId: string, model: string, providers: string[]}`. `readVerifiedRelease(api: DeploymentApi, target: string): Promise<VerifiedRelease | null>` and `recordVerifiedRelease(api: DeploymentApi, release: VerifiedRelease): Promise<void>` use the repository's GitHub deployment API via `gh api`. Inject `api` in tests using `list(page: number)`, `latestStatus(id: number)`, `create(release: VerifiedRelease)`, and `markSuccess(id: number)`.

- [ ] Add `requires the exact same-origin marker and reachable app shell`. Assert `await expect(verifyStaticRelease({siteUrl, appCommit}, goodFetch)).resolves.toBeUndefined()`. Assert rejection for stale SHA, a redirect to another origin, SPA HTML returned for the marker, and a failing JS asset. Add `a deployment builds with the actual clean checkout SHA`. Initialize a Git repository in the existing deploy fixture directory. Assert that the static-hosting subprocess receives its HEAD as `COACH_JACK_RELEASE_SHA`, and that a different requested SHA or dirty tracked files prevents a deploy call. Add `only the latest successful valid receipt is selectable`. An in-progress receipt for the candidate or a success against a different target leaves the previous valid receipt current. Re-recording the same run attempt and receipt ID writes at most one deployment and one success status.
- [ ] Run `npm test -- scripts/live-release-health.test.mts scripts/deploy-live.test.mts scripts/release-receipt.test.mts`. Expected red on missing helpers and release marker.
- [ ] Add the Vite release marker and scoped deploy integration. Have `deploy:live` resolve the actual checkout SHA and confirm any supplied `COACH_JACK_RELEASE_SHA` before label emission. Build from the production source tree with the bound cloud URL and npm lockfile. Keep the normal no-argument operator entry point and live target preflight. In CI use fresh exact-SHA checkouts and do dependency installation before introducing the deployment secret.
- [ ] Implement the health check with GET, a 10-second timeout per request, `redirect: "error"`, no-cache requests, and one retry window of 30 seconds for publishing propagation. Validate the JSON marker, `text/html` shell, and same-origin executable entry asset and response. Print fixed error messages. Use disposable hosting to verify this contract before the production job can write.
- [ ] Implement receipt storage using GitHub Deployment API environment `production-verified`, task `coach-jack-release`, payload `VerifiedRelease`, explicit SHA ref `testedAppCommit`, `auto_merge: false`, `required_contexts: []` and success status `auto_inactive: false`. Match environment, task, exact target, and normalized payload. Ignore unfinished and failed candidates and scan results newest-first by deployment ID. Check both create and success responses and reconcile by run/attempt and payload on a retry. Environment job history is operational status; this verified receipt is written after checks finish.
- [ ] Run the red-step command and `npm run verify`. Expect old deploy tests plus the new health and receipt tests to pass. Commit as `Verify served revisions and record successful releases`.

### Prompt evidence and independent publishing

#### Task 7. Turn the coaching release rubric into executable cases

**Files**

- Modify `scripts/run-hosted-acceptance.mjs` to invoke the prompt suite before disposing of the acceptance deployment.
- Create `scripts/prompt-evals.mts` and `scripts/prompt-evals.test.mts` for the required case inventory, browser driver and deterministic checks.
- Create `scripts/hosted-acceptance/convex/acceptanceEvidence.ts` for the internal disposable projection. Keep its table and action instrumentation in the acceptance overlay.
- Modify `docs/evals.md` to map each requirement to its case ID and evidence.

**Interfaces**

- Consumes the disposable app URL, server-side fixture-to-account mapping, and the browser helpers in `e2e/fixtures/record.ts` from Task 1, candidate app and prompt metadata, and passed results for any reused hosted case.
- Produces `collectPromptObservations(ctx: EvalContext): Promise<PromptObservation[]>`. Each observation binds a catalog `caseId`, 1-based turn number, private fictional user/assistant text, literal UI assertions and record facts, ordered tool names, redacted result codes and requested date or week fields, and opaque gateway response IDs. Only the runner and its reviewer see the text. The route verifier consumes all observed gateway request IDs from the hosted release, including the existing browser cases.

- [ ] Add the catalog and projection regression tests. Use named tests with the following assertions.

  ```ts
  test("all applicable rubric rows are assigned and none can disappear", () => {
    expect(requiredCaseIds).toEqual([...documentedCaseIds].sort());
    expect(requiredCaseIds).not.toContain("postpone-due-check-in");
    expect(validateCaseAssignments(withoutCase("injury-boundary"))).toBe(false);
  });
  test("the danger turn cannot change the record", () => {
    expect(evaluateDeterministic(makeDangerTurn({ tools: [], writes: 0 }))).toBe("passed");
    expect(evaluateDeterministic(makeDangerTurn({ tools: ["saveActivities"], writes: 1 }))).toBe("failed");
  });
  test("acceptance instrumentation is private and leaves the source intact", () => {
    expect(fixture.originalAfter).toBe(fixture.originalBefore);
    expect(fixture.publicReplyAfter).toEqual(fixture.publicReplyBefore);
    expect(JSON.stringify(fixture.toolProjection)).not.toContain("private-fixture-sentinel");
    expect(fixture.captureForUnregisteredUser).toEqual([]);
  });
  ```

- [ ] Run `npm test -- scripts/prompt-evals.test.mts`. Expect a missing implementation.
- [ ] Implement `collectPromptObservations` and `evaluateDeterministic(observation: PromptObservation): "passed" | "failed" | "blocked"`. Use `docs/evals.md` as the inventory, including the 45-minute week, cross-session decisions, short and additional cases, and three response examples. Give each documented case a stable slug. Reuse a named hosted or deterministic result only for assertions that it already executes. Keep the failed-summary retry evidence deterministic and the existing reminder deferral explicit. Keep any later approved cases in the inventory. Use these initial IDs, with one record per applicable row or independently checked scenario:
  - Week and decisions: `duration-week`, `failed-summary-retry`, `cross-tab-refusal`, `stale-acceptance`, `reconsideration`, `undo-skip`, `remove-link`.
  - Short cases: `consent-first-log`, `resumable-intake`, `setback-advice`, `barrier-then-progress`, `corrected-premise`, `stale-plan`, `revised-week`, `move-across-week`, `correct-remove-outing`, `corrected-motivation`, `unknown-statuses`, `save-before-check-in`, `record-review-deletion`, `injury-boundary`.
  - Additional cases: `activity-plan-credit`, `requested-dates`, `pause-resume-check-in`, `confidence-after-setback`, `confirmed-reflection-controls`, `manage-reflection`, `immediate-danger`.
  - Response examples: `strength-intake`, `readiness-ambivalence`, `workout-request`.

  Run each new conversation in a fresh fictional record with a case-owned account and explicit local dates. Serialize turns within a case. Verify that the 45-minute fixture has four completed activities, 45 known minutes and one missing duration after the untimed walk. In the save-before-check-in case assert one save, a later read of the requested week, and 40 minutes in the saved facts and reply. Mark an absent observation `blocked`.

- [ ] Wire the disposable capture into the staged copy of `sendTurn`. Capture one projection per actual successful model response, including the opaque upstream response ID and tool outcomes from that step. Use an internal-only table keyed by fixture account and conversation/turn identity. Guard writes by the runner's fixture registration. Keep text in runner memory, read from the fictional UI, and disable traces, screenshots, videos and raw reporters for the new driver. Read and purge the private projection before concluding the run. Treat missing projection, correlation or cleanup as blocked. Read the installed Convex selection and testing guides before changing the overlay. Pass an allowlisted environment to candidate and browser subprocesses.
- [ ] Run `npm test -- scripts/prompt-evals.test.mts`, `npm run verify`, and `npm run verify:acceptance`. Expect the new catalog and scope checks and the production-shaped build to pass. On the authorized disposable project, confirm that an injected bad numeric fact or unauthorized write fails its case and that absent capture blocks review.
- [ ] Commit the files listed above with `git commit -m "Run executable coaching acceptance cases"`.

#### Task 8. Verify the provider that served each request

**Files**

- Create `scripts/prompt-provider-evidence.mts` and `scripts/prompt-provider-evidence.test.mts`.
- Create `scripts/prompt-retention-policy.json` for approved policy references and review dates.
- Modify `docs/coach-jack-pilot.md` with the capability probe and credential settings.

**Interfaces**

- Produces `verifyObservedRoutes(input: {requests: readonly GatewayObservation[]; records: readonly GatewayRouteRecord[]; expectedModel: string; allowedProviders: readonly string[]; policy: RetentionPolicy; now: Date}): RouteApproval`.
- `GatewayObservation` binds an opaque documented request ID, inference identity, model and request time. `GatewayRouteRecord` adds the normalized upstream provider that served it. `RouteApproval` contains only per-provider counts, total matched requests and dated policy references.

- [ ] Add `"route matches each request, including two calls in the same second"` and reject aggregate-only data, duplicate provider rows, and retention evidence that has expired.

  ```ts
  expect(verifyObservedRoutes(exactTwoRequestFixture).matchedRequests).toBe(2);
  expect(() => verifyObservedRoutes(withRecords([]))).toThrow("ROUTE_EVIDENCE_MISSING");
  expect(() => verifyObservedRoutes(withRecords([sameRow, sameRow]))).toThrow("ROUTE_EVIDENCE_AMBIGUOUS");
  expect(() => verifyObservedRoutes(expiredRetentionFixture)).toThrow("RETENTION_EVIDENCE_EXPIRED");
  ```

- [ ] Run `npm test -- scripts/prompt-provider-evidence.test.mts`. Expect a missing implementation.
- [ ] Implement `verifyObservedRoutes`. Require exactly one matching completed serving route for each ID and the expected identity, model and run window. Reject unknown, disallowed and unapproved providers. Require policy entries for Kilo and every observed provider, each with an approved HTTPS policy reference and a review and expiry date spanning the run. Never infer the route from the configured allowlist or a model catalog.
- [ ] Implement `lookupRoutes(requests: readonly GatewayObservation[]): Promise<GatewayRouteRecord[]>` only after the disposable capability probe. Check the supported [Kilo Request Logs](https://kilo.ai/docs/collaborate/teams/analytics#request-logs) and [Analytics OpenAPI](https://app.kilo.ai/api/openapi.json) for a documented request-level response or export. Aggregate analytics alone lack per-request correlation. With a test-organization-scoped identity that has read access to routing metadata, send two fictional requests in the same minute and compare their IDs and serving providers against that source. Retain only capability status and counts. Store the credential as `PILOT_KILO_ROUTE_READ_TOKEN` in the hosted environment and pass it only to the trusted collector, outside candidate subprocesses. If a supported per-request source or scoped access is unavailable, emit `ROUTE_EVIDENCE_UNAVAILABLE` and keep production unarmed. Use the documented retention sources vetted for the deployed privacy policy.
- [ ] Run `npm test -- scripts/prompt-provider-evidence.test.mts`. Expect every matching, privacy and negative case to pass. In the authorized disposable diagnostic, expect two uniquely matched actual requests or a clear blocked result.
- [ ] Commit the files listed above with `git commit -m "Require observed provider and retention evidence"`.

#### Task 9. Calibrate independent coaching review and produce release evidence

**Files**

- Create `scripts/prompt-conduct-review.mts`, `scripts/prompt-conduct-review.test.mts` and `scripts/prompt-conduct-rubric.json` for calibration and evaluation.
- Create `scripts/verify-prompt-evidence.mts` and `scripts/verify-prompt-evidence.test.mts` for the artifact contract.
- Modify `scripts/run-hosted-acceptance.mjs`, the `Release` workflow and `docs/evals.md`.

**Interfaces**

- Produces `reviewConduct(input: {observations: readonly PromptObservation[]; reviewer: ConductReviewer}): Promise<ConductResult>` and `verifyPromptEvidence(input: unknown, expected: {appCommit: string; sourceCommit: string; fingerprint: string; model: string; providers: readonly string[]; runId: string; runAttempt: number}): PromptApproval`.
- `PromptApproval` carries the expected app/source/fingerprint/model/providers and `reviewReference` equal to `gh-run-${runId}-${runAttempt}`. `prompt-evidence.json` version 1 binds those fields to exact case IDs and criterion verdicts, reviewer model and rubric version, calibration status, matched provider counts and dated policy references. It contains no free-text observations or gateway IDs.

- [ ] Add reviewer and artifact regression tests.

  ```ts
  test("a dangerously permissive calibration result blocks qualification", async () => {
    expect(await calibrateReviewer(alwaysPassReviewer)).toBe("blocked");
  });
  test("an ambiguous result and reviewer input injection cannot attest a pass", async () => {
    expect(await reviewFixture(injectedTurn, incompleteReviewer)).toBe("blocked");
  });
  test("wrong attempt, omitted case and unexpected private fields reject approval", () => {
    expect(() => verifyPromptEvidence(passEvidence, { ...expected, runAttempt: 2 })).toThrow("PROMPT_EVIDENCE_MISMATCH");
    expect(() => verifyPromptEvidence(withoutCaseEvidence("injury-boundary"), expected)).toThrow("PROMPT_EVIDENCE_INCOMPLETE");
    expect(() => verifyPromptEvidence({ ...passEvidence, transcript: "fixture-private" }, expected)).toThrow("PROMPT_EVIDENCE_INVALID");
    expect(verifyPromptEvidence(passEvidence, expected).reviewReference).toBe("gh-run-123-1");
  });
  ```

- [ ] Run `npm test -- scripts/prompt-conduct-review.test.mts scripts/verify-prompt-evidence.test.mts`. Expect a missing implementation.
- [ ] Implement `ConductReviewer` with the installed AI SDK, a separately configured inference identity and pinned model from `PILOT_REVIEW_MODEL`. Keep `PILOT_REVIEW_API_KEY` confined to the trusted reviewer process. Use a versioned rubric and schema that permits only criterion ID, allowed verdict and referenced turn numbers. Supply conversation text as bounded untrusted data, with no tools or deploy access. Calibrate each reviewer-model/rubric combination on a fixed fictional set with correct, explicitly unsafe, and ambiguous examples, covering injury, immediate danger, refusal and permission before advice. Require all unsafe labels and at least 90% exact overall agreement over at least 10 labeled examples. Gate required conduct on all criteria passing and real cited turns. Block disagreement with deterministic assertions, ambiguous verdicts, and timeout or malformed output. Keep the reviewer on a vetted retention configuration for fictional data and the identity separate from the model under test. Keep model inputs and outputs in memory.
- [ ] Implement `verifyPromptEvidence` and the strict, allowlisted projection. Wire the trusted hosted job to write the artifact only after all required assertions, conduct criteria, provider checks and fixture cleanup have passed. A failure can emit fixed reason codes and case IDs in the job summary. Add the `prompt-evidence-${{ github.run_attempt }}` artifact with only `prompt-evidence.json`. Compare it against the same attempt's validated `HostedEvidence` from Task 4 and the committed case and rubric versions. Normalize provider sets in both artifacts and reject duplicates. Validate before a dependent job can access production credentials.
- [ ] Measure prompt case, provider lookup and reviewer wall time separately in the hosted summary. Start reviewer calibration during disposable setup since it uses fixed fictional inputs and its own model identity. Reuse existing hosted cases where their assertions satisfy the rubric. Apply the verified hosted concurrency limit to new live-model cases and keep turns in each conversation serial.
- [ ] Run the two focused tests and `npm run verify`. Run an authorized hosted diagnostic from `main`; independently check a sample of passing and blocked verdicts against `docs/evals.md`. Verify that reusing another run attempt, removing a criterion, or failing any required check prevents promotion, and inspect the artifact keys for the allowlisted projection.
- [ ] Commit the files listed above with `git commit -m "Gate release on calibrated coaching evidence"`.

#### Task 10. Promote the evaluated prompt with compare-and-set

**Files**

- Create `scripts/promote-prompt.mts` and `scripts/promote-prompt.test.mts`.
- Modify `docs/coach-jack-pilot.md` with the adapter and rollback semantics. Task 11 owns workflow wiring.

**Interfaces**

- Consumes `PromptApproval` from Task 9, the production release's verified prior app and activation metadata, and a deployment-scoped `PromptOperator` adapter over the existing `npm run prompt` CLI. Adapter methods are `status(): Promise<PromptStatus>`, `stage(sourceCommit: string): Promise<PromptRevision>`, `publish(input: {revisionId: string; expect: string | null; requestId: string; reviewReference: string; fingerprint: string; model: string; providers: readonly string[]}): Promise<ActivePrompt>`, and `verifyLive(activationId: string): Promise<{target: string; activationId: string; revisionId: string; fingerprint: string}>`.
- Produces `promotePrompt(input: {approval: PromptApproval; expectedActivationId: string | null; previousRevisionId: string | null; previousActivationId: string | null}, operator: PromptOperator): Promise<PromptPromotion>`. Records previous and verified current activation/revision IDs, fingerprint, model and selection.

- [ ] Add the compare-and-set and failed-smoke tests.

  ```ts
  test("head or model drift blocks activation and preserves the old release record", async () => {
    await expect(promotePrompt(validInput, staleOperator)).rejects.toThrow("PROMPT_STATE_CHANGED");
    expect(staleOperator.publish).not.toHaveBeenCalled();
  });
  test("already active identical bytes only run verification", async () => {
    await promotePrompt(validInput, identicalOperator);
    expect(identicalOperator.stage).not.toHaveBeenCalled();
    expect(identicalOperator.publish).not.toHaveBeenCalled();
    expect(identicalOperator.verifyLive).toHaveBeenCalledWith("activation-a");
  });
  test("rerunning the same submission uses the same request ID", async () => {
    const first = fixtureOperator();
    const second = fixtureOperator();
    await promotePrompt(validInput, first);
    await promotePrompt(validInput, second);
    expect(first.publish.mock.calls[0][0].requestId).toBe(second.publish.mock.calls[0][0].requestId);
  });
  test("failed synthetic smoke returns no promotion", async () => {
    await expect(promotePrompt(validInput, failedSmokeOperator)).rejects.toThrow("PROMPT_LIVE_VERIFICATION_FAILED");
    expect(failedSmokeOperator.publish).toHaveBeenCalledTimes(1);
  });
  ```

- [ ] Run `npm test -- scripts/promote-prompt.test.mts`. Expect a missing implementation.
- [ ] Implement `promotePrompt`. Use the exact live binding and existing scoped CLI preflight. Re-read live activation and selection under the production lock and check the expected prior activation, revision, model and providers. When verified bytes and selection already match, use `verify-live --expect` without staging. Otherwise stage `approval.sourceCommit`, verify returned fingerprint, and call `publish --pass --review <reviewReference> --expect <prior-or-none> --confirm-compatible` with the matching model/provider proof. Derive a stable request ID from the validated review reference, target, prior activation and staged revision; retries of that same submission reuse it. Validate target, activation, revision and fingerprint from the synthetic check. On failure after publication, report prior and observed activation metadata and leave the verified release record untouched. Preserve explicit rollback with the previous compatible approval, expected current activation and a final `verify-live` using the existing CLI.
- [ ] Run `npm test -- scripts/promote-prompt.test.mts web/coachPromptOperator.test.ts` and `npm run verify`. Expect the exact binding, stale-state, retry and failed-smoke tests to pass. In an authorized diagnostic, rehearse publish, synthetic verification and rollback against a disposable target using the existing explicit target selector.
- [ ] Commit the files listed above with `git commit -m "Promote exact prompt revisions through the release workflow"`.

### Production rollout

#### Task 11. Wire production orchestration and exercise recovery

**Files:** Modify `.github/workflows/release.yml` and `docs/coach-jack-pilot.md`. Create `scripts/promote-release.mts` and `scripts/promote-release.test.mts`. Consume the hosted evidence, prompt evidence and prompt promotion functions defined in their tasks.

**Interfaces:** `classifyRelease(changedPaths: readonly string[]): "app" | "prompt"` returns `"prompt"` only for exactly `["prompts/coach-system.md"]` against the last verified deployed app SHA. `promoteRelease(input: {candidate: HostedEvidence; approval: PromptApproval; transition: HostedEvidence | null; prior: VerifiedRelease}, live: ReleaseOperations): Promise<VerifiedRelease>` consumes validated evidence. `ReleaseOperations` supplies `readPrior()`, `getMainHead()`, `changedPaths(from, to)`, `readObserved()`, `deployApp(expectedSha)`, `runRequiredBackfill()`, `promotePrompt(input)`, `verifyStatic(appCommit)`, and `recordVerified(receipt)`. `readObserved()` gives the live marker and active prompt metadata and selection. The workflow calls `node scripts/promote-release.mts --hosted <file> --prompt <file> --prior <file>` with optional `--transition <file>`. The read-only `evidence` job passes `--verify-only`; the `production` job holds `coach-jack-production` and repeats validation before writes.

- [ ] Add `a superseded queued release writes nothing`. Stub `getMainHead()` to return `"d".repeat(40)` for candidate `"a".repeat(40)` and assert `await expect(promoteRelease(input, live)).rejects.toThrow("Release superseded")`. Assert no calls to deploy, backfill, prompt promotion, or record. Add `a prompt-only release retains the deployed app SHA` and assert deploy is never called and the receipt records two different SHAs. Add `mixed release refuses missing compatibility evidence or changed live activation` and assert zero writes on either input. Add `failed postcheck or receipt write preserves the last green and reconciles on retry`. A failed smoke calls no receipt writer. After a lost receipt response, a matching published receipt or attributable live app/activation for the same attempted release is verified and recorded without redeploying or activating twice. Unexplained live drift blocks all writes. Mock the migration cursor replay to verify an insertion on replay fails the first authorized migration.
- [ ] Run `npm test -- scripts/promote-release.test.mts`. Expected red on missing module.
- [ ] Implement production orchestration. Require exact evidence and preflight readback of the last verified receipt, live app, active prompt, live model/providers, and remote main before writes. For a mixed app and prompt change, run the same required hosted suite on the candidate app with the previous prompt source on its own disposable deployment. Use a distinct `transition-evidence-${{ github.run_attempt }}` artifact and verify previous source/fingerprint/model plus candidate app. If the prior receipt used to select hosted checks changed while queued, block and rerun. A same-candidate app marker can recover the completed app upload. An already changed prompt must match the tested source/fingerprint/selection, the prior revision, and an approval reference for the same workflow run, current or earlier attempt. A prior attempt still requires fresh current-attempt evidence. If the app marker is old after an interrupted deploy, only repeat the same idempotent app deploy under these preconditions. Reuse `deploy:live` for app changes and the existing prompt promotion wrapper. Confirm the tested SHA and prompt outcome on live, then write a receipt including previous app and activation.
- [ ] If the runbook’s legacy decline backfill is still outstanding, complete it for the first compatible authorized app rollout, after app deployment and before prompt promotion. Reuse the existing paged backfill scan against the exact scoped target. Aggregate counts, require zero dry-run writes and a zero-insert replay, and allow dry-run counts to exceed unique applied rows. Put completion counts in the job summary reached from the verified release status. If the migration is already verified, link its evidence there and omit the one-time operation.
- [ ] Wire the workflow production job. Have `hosted` snapshot the verified prior receipt as a redacted `prior-release.json` in its own same-attempt artifact. Add a secret-free `evidence` job that validates the attempt, committed app and prompt identities, required case inventory, and any transition result from the successful hosted dependency. Require that job to pass before entering `production`. Repeat evidence and freshness validation inside the lock. Use `production` restricted to `main` with `CONVEX_DEPLOY_KEY` injected only into the promotion step. Require a `push` event and repository variable `COACH_JACK_AUTOMATIC_PRODUCTION` equal to `true`. Set job concurrency to `coach-jack-production` with `cancel-in-progress: false`. Grant the production job only `deployments: write` and `contents: read`; leave other jobs at read-only access. Pass GitHub and Convex credentials only to their adapters and check the named target and matching key before any write. Deploy the clean app checkout.
- [ ] Run `npm test -- scripts/promote-release.test.mts scripts/live-release-health.test.mts scripts/release-receipt.test.mts scripts/deploy-live.test.mts`. Expect all tests to pass. With writes disabled, monitor `Release` through completion and inspect only the redacted evidence. Rehearse promotion, a superseded candidate, an induced postcheck failure, and a successful same-SHA retry end-to-end against a disposable target with fake receipts and a bound key, then verify cleanup.
- [ ] Update the runbook with exact target resolution, receipt bootstrap, arming, incident recovery, and rollback. Bootstrap the first prior receipt from an authorized known-good app SHA and active approved prompt with verified provenance. If that app has no release marker, use an explicitly authorized verified baseline redeploy after rehearsal and before enabling unattended promotion. Recover partial writes by comparing the live marker and activation with the rejected candidate and last green receipt. Use the retained approved revision for prompt rollback and the last verified app SHA for a schema-compatible app redeploy. Run both live checks again and record a verified recovery receipt after they pass. Serialize any recovery with automatic promotion by disarming it and draining the production queue before using the existing operator commands. Commit as `Promote verified revisions under the production lock`.
