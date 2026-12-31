# Run hosted acceptance

Use fictional accounts and disposable records in an authorized Convex cloud development project. Run [local checks](../../CONTRIBUTING.md) first. Keep automatic production disabled during qualification and rehearsal. The [deployment guide](deployment-and-recovery.md) covers promotion and recovery.

| Goal                     | Workflow from reviewed `main`                                                                            | What the result establishes                                                                                                               |
| ------------------------ | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Check the app            | [Hosted acceptance](../../.github/workflows/hosted-acceptance.yml)                                       | The [13 required browser cases](../../e2e/required-cases.json), function visibility and decline migration                                 |
| Diagnose coaching        | [Hosted acceptance with `prompt_evals=true`](#run-the-coaching-cases)                                    | Adds deterministic checks for the [31 coaching cases](../evals.md)                                                                        |
| Compare prompt revisions | [Hosted prompt comparison](#compare-two-prompts)                                                         | Separate results for each prompt on the same app and model                                                                                |
| Qualify a release        | [Release with calibrated review](#verify-a-release-attempt)                                              | Requires [provider attribution](#verify-provider-routing-and-retention), dated approvals, independent conduct review and verified cleanup |
| Check other services     | [Hosted consent](#verify-consent-across-sessions) and [Reminder acceptance](#hosted-reminder-acceptance) | Model changes across two sessions and delivery or suppression of email                                                                    |

## Provision the acceptance runner

Restrict the GitHub [environment](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments#creating-an-environment) `hosted-acceptance` to the branch named `main` under **Selected branches and tags**. Save credentials in **Environment secrets**. Report only setting names and readiness.

| Setting                     | Where             | Value                                                                                                                                                                                |
| --------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `PILOT_CONVEX_PROJECT`      | Variable          | Authorized test project in `team-slug:project-slug` form                                                                                                                             |
| `PILOT_CONVEX_ACCESS_TOKEN` | Secret            | [Convex service account token](https://docs.convex.dev/dashboard/profile#personal-access-tokens) for creating development deployments and minting scoped deploy keys in that project |
| `PILOT_KILO_API_KEY`        | Secret            | [Kilo inference bot key](https://kilo.ai/docs/getting-started/setup-authentication#organization-bot-keys) for the disposable deployments                                             |
| `PILOT_COACH_MODEL`         | Optional variable | Override the default model for evaluation                                                                                                                                            |

Coach Jack defaults to `openai/gpt-6-luna` through Kilo AI Gateway and sends preferences allowing Amazon Bedrock, Azure, or Google Vertex, with `data_collection: "deny"` and fallbacks disabled. Inspect any `PILOT_COACH_MODEL` override when reviewing candidate routes against the hosted consent and privacy information. [Kilo API provider preferences](https://kilo.ai/docs/gateway/api-reference)

## Test the app on a disposable deployment

Dispatch `gh workflow run hosted-acceptance.yml --ref main` for the committed app and prompt. To run from a trusted checkout, expose the settings above to the process. The runner defaults to committed `HEAD`. Use `--prompt-source <git-ref>` for a prompt-only experiment.

```sh
npm ci
npx playwright install chromium
npm run acceptance:hosted
```

The runner creates a fresh development deployment that expires in two hours. It scopes subsequent deployment calls to that deployment and stages a Convex Auth username and password sign-in page for acceptance. It creates fictional accounts with reserved fixture addresses, including a separate account for each case that needs multiple independent sessions. It keeps one account uninvited for the invitation gate check. It uses an admitted session to verify that prompt operations and internal plan-decision functions remain private. Each Playwright test purges its fictional records through Settings before closing browser sessions. The runner revokes invitations and removes its local test artifacts. [Convex development deployment provisioning](https://docs.convex.dev/production/multiple-deployments) · [Convex Auth username and password](https://docs.convex.dev/auth/convex-auth/methods/username-password)

Treat the Google test as verification of the app's redirect and callback contract. It uses fictional client credentials and stops at the request the browser would send to Google. It also verifies the hosted callback's handling of missing parameters. A successful exchange with Google's identity service is a separate integration diagnostic when exercising that provider directly. [Google OpenID Connect flow](https://developers.google.com/identity/openid-connect/openid-connect)

### Reviewed-branch diagnostic

For a reviewed release candidate, push its branch to this repository and dispatch the workflow from `main` with the branch and full commit SHA.

```sh
candidate_branch=$(git branch --show-current)
candidate_sha=$(git rev-parse HEAD)
gh workflow run hosted-acceptance.yml --ref main \
  -f candidate_branch="$candidate_branch" -f candidate_sha="$candidate_sha"
```

The trusted workflow verifies the commit is the branch tip and contains `origin/main`. It runs the app, prompt, dependencies and tests from the pinned candidate. After success, set `run` to the dispatch run ID and verify the committed app, prompt, fingerprint, visibility and migration.

```sh
npm run verify:hosted -- "$run" "$candidate_sha"
```

Fast-forward `main` to the tested commit. If integration requires a new commit, review and test that commit before merging.

### Review on the disposable deployment

```sh
npm run acceptance:hosted -- --prompt-source HEAD --review-minutes 45
```

For local review choose 1–60 minutes. After the required browser cases pass, the runner keeps the invitations open and prints the path to a mode `0600` file in `.local/`. Open its `baseUrl` at `/acceptance-sign-in` in isolated browser contexts and use the fictional Alice and Bob credentials there. Follow the [evaluation cases](../evals.md) with fresh records, resetting each through Settings and waiting for deletion. Finish before the timer expires and close the sessions. The runner deletes the file, revokes invitations and checks the closing activation and model selection. If interrupted, treat the run as incomplete and check for a leftover private file.

### Run the coaching cases

Use `gh workflow run hosted-acceptance.yml --ref main -f prompt_evals=true` or `npm run acceptance:hosted -- --prompt-evals` from the authorized checkout. The diagnostic can still run coaching checks after a browser failure. Both suites must pass.

- Verify the [failed summary retry](../evals.md#the-45-minute-week) first, then the 30 browser conversations. A failed assertion survives later missing evidence. An unavailable observation blocks that case. The diagnostic and strict Release stop at the first negative coaching case. Each browser case must delete the record and close its context.
- Confirm both phases of a reviewed save use the original turn. In the required browser case for a match changed in another session, check for zero draft receipts, the other session’s one saved walk and two editable rows. Check receipts and persisted rows when the wording of a reply is ambiguous. Verify [consent](#verify-consent-across-sessions) separately.
- The diagnostic purges private projections and revokes invitations. Comparison and strict Release also read back fixture cleanup. For independent cleanup verification in a hosted diagnostic, use the workflow input `verify_fixture_cleanup=true`. It pairs `--verify-fixture-cleanup` with an Actions evidence file.

### Compare two prompts

Set `PILOT_BASELINE_PROMPT_SHA` to the full approved ancestor commit in the hosted environment. Supply that same SHA as `baseline` for [Hosted prompt comparison](../../.github/workflows/hosted-prompt-comparison.yml).

```sh
gh workflow run hosted-prompt-comparison.yml --ref main -f baseline_prompt_sha="$baseline"
```

The workflow checks approval, ancestry and distinct committed prompts before provisioning. Each run uses the dispatch commit for app and tests, one Chromium worker, the same model and providers, and a fresh disposable deployment.

Inspect `hosted-prompt-comparison-<attempt>` for each prompt’s source, fingerprint, deployment, opening and closing activation, revision, model and providers. Check all 31 verdicts, browser and backfill results, calibration, conduct and cleanup for each prompt. Later independent scenarios continue after a failure with confirmed teardown. Interruption or uncertain cleanup stops execution and leaves unrun cases blocked at setup.

Keep observed failures and their stages even when a missing closing check prevents attribution. Review needs all deterministic cases, browser shutdown and combined pilot and case evidence. Confirm purge and invitation revocation. Record redacted branch, turn count and criterion verdicts in [#8](https://github.com/eranroseman/coach-jack/issues/8). Only strict Release can qualify the revised candidate.

### Verify provider routing and retention

Strict review requires an approved [request-level reader](../../scripts/prompt-provider-evidence.mts). With no registered `PILOT_KILO_ROUTE_BINDING`, strict Release stops before provisioning with `ROUTE_EVIDENCE_UNAVAILABLE`. Comparison can run both deterministic suites with conduct blocked. [Request Logs](https://kilo.ai/docs/collaborate/teams/analytics#request-logs) can help diagnose a request by account, model and time. A dashboard match, [aggregate analytics](https://app.kilo.ai/api/openapi.json), response ID or configured allowlist alone cannot prove the serving provider.

1. In [provider evidence #3](https://github.com/eranroseman/coach-jack/issues/3), document the supported request and serving record interfaces, timestamp representation, disposable organization, pinned inference identity and least-privilege read scope. Once approved, store `PILOT_KILO_ROUTE_READ_TOKEN` in the trusted environment. Keep that credential and reviewer access outside candidate subprocesses.
2. Before registering the transport, exercise `probeHostedRoutes` with two distinct overlapping fictional requests in the same minute. Require both feeds to cover exactly the requested IDs with matching identity, model, request window and timestamps. Each request must match one completed serving record from an allowed provider. Keep IDs and raw records in collector memory. Record only probe status and matched count.
3. Bind `PILOT_KILO_ROUTE_BINDING` to the reviewed transport for strict and paired review. Obtain dated [policy approvals](../../scripts/prompt-retention-policy.json) for Kilo, actual serving providers and the fixed Azure reviewer route. Verify retention, abuse monitoring, human review, training use, region, fallbacks, the effect of `data_collection: "deny"` and account-specific Azure content logging. Under the applicable authorization, check live selection, consent and privacy disclosures. Record any disclosure decision and production go/no-go in #3.
4. Configure a distinct pinned `PILOT_REVIEW_MODEL` variable and independent inference-only `PILOT_REVIEW_API_KEY` secret. Rehearse on disposable deployments and sample passing and blocked outcomes against the [calibration and conduct criteria](../evals.md#automated-conduct-review).

Use the policies applicable to the observed route. [Kilo](https://kilo.ai/privacy) · [Amazon Bedrock](https://docs.aws.amazon.com/bedrock/latest/userguide/data-protection.html) · [Azure](https://learn.microsoft.com/en-us/azure/foundry/responsible-ai/openai/data-privacy) · [Google Vertex AI](https://docs.cloud.google.com/gemini/platform/resources/zero-data-retention)

## Verify a release attempt

[Release](../../.github/workflows/release.yml) classifies pushes to `main`. Documentation-only pushes stop after classification. App and prompt changes and manual runs execute offline verification and local Chromium smoke before hosted acceptance. A newer release change supersedes a queued push before provisioning. A descendant with only documentation changes leaves the tested candidate eligible.

While production is disarmed, ordinary pushes and default manual runs supply browser evidence only. After [baseline verification](deployment-and-recovery.md#verify-the-production-baseline) and receipt confirmation, dispatch with `prompt_evidence=true` for strict review on one worker. Armed pushes also require this review. Manual runs cannot promote.

For any workflow, capture the dispatch run ID or identify the unique matching workflow, branch, event, SHA and time. Set `run` and `attempt` to the exact run ID and attempt. Inspect the verdict even after a nonzero exit.

```sh
gh run watch "$run" --exit-status
gh run view "$run" --json headSha,attempt,status,conclusion,url
gh api "repos/eranroseman/coach-jack/actions/runs/$run/attempts/$attempt/jobs" --paginate
```

For a successful Release attempt, set `commit` to the exact tested commit and run the verifier.

```sh
npm run verify:hosted -- --release "$run" "$attempt" "$commit"
```

- Confirm `hosted-evidence-<attempt>` matches the commit, prompt source, fingerprint, activation, revision, deployment, selection, visibility and case list. Expect `backfillReplayInserted: 0`. Check `prior-release-<attempt>` against the verified baseline or JSON null before bootstrap.
- When both app and prompt change against a verified baseline, check `transition-evidence-<attempt>` for the candidate app with the previous approved prompt on a distinct deployment. Strict review also requires `prompt-evidence-<attempt>` and the downstream `evidence` job validating that attempt against the trusted reviewer model.
- Require one final pass with valid duration per browser title, a successful browser exit, stable identity and confirmed cleanup. Earlier attempts count as retries. Missing, duplicate, skipped or interrupted results, unknown statuses and invalid durations leave gaps. In comparison and rehearsal, preserve failures and timeouts alongside gaps. Identity mismatch fails the check. Missing opening or closing proof or uncertain cleanup blocks qualification.
- Record run and attempt links, revisions, timings, counts, redacted verdicts, and the reason and remedy for any blocker. The shared-week result includes visible confirmations and matching rows in both sessions before cleanup. Keep messages, addresses, session state, credentials and provider payloads out of logs and review artifacts. Follow the [maintainer handoff](deployment-and-recovery.md#maintainer-handoff) before promotion.

## Verify consent across sessions

Set `PILOT_CONSENT_MODEL` in the hosted environment to an approved model distinct from the opening model. Missing or identical selection blocks the test with `CONSENT_MODEL_UNAVAILABLE`. On authorization run `gh workflow run hosted-consent.yml --ref main` and match the [workflow](../../.github/workflows/hosted-consent.yml) to the reviewed SHA.

Inspect `hosted-consent-<attempt>` for the app and test commit, fingerprint, run and attempt. Confirm both sessions pause chat while Week remains accessible. Check successful turns on both verified models, one draft saved exactly once during the pause, and zero earlier continuation steps through the fresh response after renewal. Check the restored setting, activation, revision, fingerprint, model and providers against the opening state. Restoration can create a new activation. Confirm purge and invitation revocation. Record the redacted result in [#8](https://github.com/eranroseman/coach-jack/issues/8).

## Hosted reminder acceptance

The [reminder workflow](../../.github/workflows/reminder-acceptance.yml) runs the [controlled-clock check](../evals.md#check-in-timing-outside-the-prompt-suite) independently of hosted mail. Record `controlled-clock-<attempt>` by exact SHA, run and attempt in [#6](https://github.com/eranroseman/coach-jack/issues/6). Hosted delivery stays deferred until the test resources and credentials are authorized.

After resource approval and before adding credentials, configure **Deployment branches and tags** in the GitHub `reminder-acceptance` environment. Choose **Selected branches and tags** and allow only the branch named `main`. Set `PILOT_CONVEX_PROJECT` and `PILOT_INBOX_DOMAIN` as environment variables. Store `PILOT_CONVEX_ACCESS_TOKEN` and `PILOT_KILO_API_KEY` in the environment's secrets. Store the sender address in the secret `PILOT_REMINDER_FROM` and its domain-restricted Resend Sending Access key in `PILOT_RESEND_SEND_KEY`. Use a dedicated receiving domain in a separate test-only Resend account and store its inbox reader key as `PILOT_RESEND_READ_KEY`. Use distinct sending and receiving domains. Set `PILOT_REMINDERS_ENABLED=true` in this environment when the diagnostic is authorized.

```sh
gh workflow run reminder-acceptance.yml --ref main
gh run watch "$run" --exit-status
gh run download "$run" -n "reminder-acceptance-$attempt" -D ".local/reminder/$run/$attempt"
```

The runner checks the dispatch SHA and inbox access before provisioning. Verify one expected email for the admitted account and none for the revoked account through seven minutes after its due time. Require proof the deployed minute cron rechecked the revoked invitation on a still-active record. Confirm transport removal, record purge and invitation revocation. Record the separate mail result in #6. Preserve the deferral and missing setting names if preflight blocks.

## Measure pull request checks

Collect the PR timing baseline with the authenticated, read-only GitHub CLI. The collector uses the first 25 distinct completed `Tests` PR runs in creation order, with run ID breaking ties. It reads attempt 1 for each run and measures from run creation through the later completion of `web` and `browser-smoke`. Both jobs must finish with success or failure and have valid completion times.

```sh
node scripts/pr-check-timing.mts --repo eranroseman/coach-jack
```

Record the first qualifying PR run's attempt-specific link, head SHA and elapsed time in [#11](https://github.com/eranroseman/coach-jack/issues/11) when it appears. With zero qualifying runs the baseline is collecting, the reported status is blocked and both `firstRunId` and `p95Ms` are null. Continue collecting until 25 samples are available, then record the JSON report with its run links, p95 and disposition in the same issue.

The nearest-rank p95 is the 24th value in the 25 sorted durations. A p95 below 120 seconds passes. At or above 120 seconds, record the failed timing result and investigate Chromium installation, Convex download or runner startup. Keep the browser check enabled during the investigation.

## Benchmark hosted browser workers

Hosted acceptance defaults to one Chromium worker. The trusted `main` diagnostic accepts `-f browser_workers=1` or `-f browser_workers=2`. For a local invocation of the hosted runner, use `npm run acceptance:hosted -- --browser-workers 2`. The two-worker diagnostic schedules cases independently with the same required-case manifest and zero retries. Plan decisions and the 45-minute week use separate disposable accounts.

Run `node scripts/run-worker-benchmark.mts .local/hosted-worker-pin.json > .local/hosted-worker-result.json` with a redacted JSON object containing `repository` (owner/repo), `branch` (reviewed candidate), `appCommit` (full SHA), `fingerprint` (SHA-256 of the committed prompt), `model`, `providers` (array), `gatewayAccount` (dedicated test account identifier) and `runnerClass` (Actions job label). [The benchmark runner](../../scripts/run-worker-benchmark.mts) returns `blocked`, `gateway429: null` and zero trials until an account-level status reader is available. A supported status reader must attest that the hosted environment’s inference key belongs to the dedicated account and that finalized records cover every gateway attempt, including upstream retries, for the entire runner step. The serving-provider feed, aggregate analytics and client-visible statuses leave this coverage unknown. [Kilo request logs](https://kilo.ai/docs/collaborate/teams/analytics#request-logs) · [Benchmark follow-up](https://github.com/eranroseman/coach-jack/issues/11)

With that reader integrated, the benchmark dispatches five alternating pairs from the same trusted `main` commit, one trial at a time. Each dispatch pins the app, tests and prompt to the candidate tip. The collector uses the run ID in the dispatch response and the original attempt’s job and logs. The benchmark requests verified fixture cleanup and requires the same attempt’s purge confirmation in its worker summary. The report keeps links to confirmed attempts if a later check blocks verification. Missing receipts stop the benchmark. Check the workflow history before authorizing another dispatch. [GitHub workflow dispatch](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event)

The report measures queue wait from run creation to job start, checkout/Node/preflight time as `jobSetupMs`, and dependency and Chromium installation as `installMs`. The hosted runner measures `setupMs` through the visibility check, `browserMs` through Playwright teardown and `cleanupMs` for invite revocation, verified fixture and evidence purge (including retries), and staged-directory removal. The backfill rehearsal and its fixture purge are part of setup. The status window includes the closing second of the runner step to account for Actions timestamp precision.

For a complete trial set, extract the redacted pairs with `jq '.pairs' .local/hosted-worker-result.json > .local/hosted-worker-pairs.json` and run `node scripts/compare-hosted-workers.mts .local/hosted-worker-pairs.json`. Record the attempt links, runner class, phase timings, status counts and comparator result in the rollout PR. Eligibility requires ten distinct deployments, matching pins, every required case and cleanup green, zero 429s, and at least 20% lower median browser time. Keep one worker as the default until an eligible result and the full hosted gate on a reviewed default change are verified.

### Interpret case timings

Four long scenarios report per-case timings in the hosted job log. These cover the 45-minute week, plan decisions across sessions, matching an existing attempt and twelve-week progress. Read each `Case timing` line alongside the preceding case title.

- `setup` covers opening the sessions and preparing initial data. `reply_wait` starts at the Send interaction or reviewed save and ends when the reply or continuation appears. It includes the click, any save and the browser's wait for the update. Concurrent waits are counted once. `ui_other` covers the rest of the timed browser work. These three intervals exclude teardown.
- `observed_gateway_fetch_sum` adds the time until each staged gateway fetch returns or fails. Concurrent calls can overlap. This figure falls within reply handling and must be kept separate from the three wall times. Check `replies_with_timing` before interpreting it. Missing observations are unknown.
- The timers emit counts and durations only. They do not change the one-worker default, case verdicts or accepted release evidence.

Remove temporary files in `.local/` after verification or handoff.
