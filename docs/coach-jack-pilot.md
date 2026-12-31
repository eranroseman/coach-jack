# Coach Jack pilot runbook

Run hosted acceptance on a dedicated Convex cloud development deployment with fictional accounts and disposable records. An agent can provision sessions, run the checks, and record a result without a Google login or a human reviewer. Keep production deployment pending until the required checks pass.

## Verify locally

Follow the [contributor checks](../CONTRIBUTING.md), then install Chromium and run local browser acceptance:

```sh
npx playwright install --with-deps chromium
npm run acceptance:local
```

`acceptance:local` starts a fresh loopback-only Convex backend. Its first run may download the local Convex binary. Chromium checks account isolation, invitations, draft editing and confirmation, consent across two sessions, and a twelve-week comparison before and after saving. Each coaching case has its own fictional account.

The disposable copy uses a scripted gateway and a fixture prompt. The SDK, browser, database operations, draft review and continuation use the application code. To reproduce a consent mismatch, the local fixture changes one account’s agreement to reference an earlier fictional model. The second tab renews it through the normal UI. The separate hosted consent check actually switches models. Hosted qualification still needs all browser cases, coaching cases, cleanup and provider evidence.

For a faster check of model and tool interactions alone, run `npm test -- scripts/scripted-coach.test.mts`. To check hosted instrumentation on a local Convex backend, run `npm run verify:acceptance`. You can run it alongside `npm run acceptance:local`. Each command uses its own anonymous deployment and loopback ports.

Run `acceptance:local` on Linux or macOS; the disposable backend uses loopback ports. The PR workflow runs it on Ubuntu.

Collect the PR timing baseline with the authenticated, read-only GitHub CLI. The collector uses the first 25 distinct completed `Tests` PR runs in creation order, with run ID breaking ties. It reads attempt 1 for each run and measures from run creation through the later completion of `web` and `browser-smoke`. Both jobs must finish with success or failure and have valid completion times.

```sh
node scripts/pr-check-timing.mts --repo eranroseman/coach-jack
```

Record the first qualifying PR run's attempt-specific link, head SHA and elapsed time in [#11](https://github.com/eranroseman/coach-jack/issues/11) when it appears. With zero qualifying runs the baseline is collecting, the reported status is blocked and both `firstRunId` and `p95Ms` are null. Continue collecting until 25 samples are available, then record the JSON report with its run links, p95 and disposition in the same issue.

The nearest-rank p95 is the 24th value in the 25 sorted durations. A p95 below 120 seconds passes. At or above 120 seconds, record the failed timing result and investigate Chromium installation, Convex download or runner startup. Keep the browser check enabled during the investigation.

The PR smoke job installs only the Chromium headless shell. Reusable release checks keep their regular Chromium installation. The previous 25-run offline baseline was 36 seconds at p50 and 51 seconds at p95. Both reusable checks finished 73 seconds after the first Release push run was created. [First Release run](https://github.com/eranroseman/coach-jack/actions/runs/52609392202)

For a local UI and callback routing check, use a fresh checkout and start `npx convex dev` in anonymous local mode. Select the local, account-free option if prompted. Set the local deployment's required `AUTH_GOOGLE_CLIENT_ID` and `AUTH_GOOGLE_CLIENT_SECRET` to fictional placeholders via `npx convex env set` and let the watcher push again. Run `npm run dev` in another terminal and open Vite's URL. The sign-in page should offer **Continue with Google**. A request to the local HTTP Actions URL (typically `http://127.0.0.1:3211`) at `/oauth/google/callback` with no parameters should return the callback error instead of the static page. Placeholders suffice for route checks.

## Provision the acceptance runner

Configure the runner once through the automation platform's secret store. Expose the following settings as environment variables to `npm run acceptance:hosted`.

- Set `PILOT_CONVEX_PROJECT` to the authorized test project's `team-slug:project-slug`. In the Convex service account's **Profile → Personal Access Tokens**, create a token and save it as `PILOT_CONVEX_ACCESS_TOKEN`. Give that account access to the test project to create development deployments and mint scoped deploy keys. [Convex personal access tokens](https://docs.convex.dev/dashboard/profile#personal-access-tokens)
- In Kilo **Service Accounts**, mint an inference bot key and save it as `PILOT_KILO_API_KEY`. Set `PILOT_COACH_MODEL` when evaluating a model other than the app default. The runner passes the key to each disposable Convex deployment. [Kilo Gateway credentials](https://kilo.ai/docs/getting-started/setup-authentication#organization-bot-keys)

In GitHub, open **Settings → Environments → hosted-acceptance** and create the environment if needed. Under **Deployment branches and tags**, choose **Selected branches and tags** and allow only the branch named `main`. Add the Convex and Kilo credentials under **Environment secrets**. Add `PILOT_CONVEX_PROJECT` and any `PILOT_COACH_MODEL` override under **Environment variables**. [GitHub environment setup](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments#creating-an-environment)

## Run hosted acceptance

Coach Jack defaults to `openai/gpt-6-luna` through Kilo AI Gateway and sends preferences allowing Amazon Bedrock, Azure, or Google Vertex, with `data_collection: "deny"` and fallbacks disabled. Inspect any `PILOT_COACH_MODEL` override when reviewing candidate routes against the hosted consent and privacy information. [Kilo API provider preferences](https://kilo.ai/docs/gateway/api-reference)

The provider capability probe is blocked. Kilo's team dashboard shows the serving provider in **Request Logs**. The published Analytics OpenAPI describes aggregate endpoints, and the documented chat response exposes a request ID without a serving-provider field or a supported join to request logs. A supported machine-readable source and a test-organization-scoped reader are unavailable, so the two-request check could not run. The collector returns `ROUTE_EVIDENCE_UNAVAILABLE` and production stays unarmed. [Request Logs](https://kilo.ai/docs/collaborate/teams/analytics#request-logs) · [Analytics OpenAPI](https://app.kilo.ai/api/openapi.json)

When Kilo provides supported request-level access, provision a read-only test-organization routing identity and store its credential as `PILOT_KILO_ROUTE_READ_TOKEN` in the `hosted-acceptance` environment secrets. Scope it to the trusted collector and keep it outside candidate subprocesses. Make two fictional inference requests in the same minute. Confirm each documented response ID joins to one completed serving record with the same inference identity, model, and request time. Keep only the capability result and matched count from this probe.

The release check requires dated approvals in `scripts/prompt-retention-policy.json` for Kilo and each observed upstream provider. The registry starts empty pending review against the deployed privacy policy. These references are inputs to that review. [Kilo privacy policy](https://kilo.ai/privacy) · [Amazon Bedrock data protection](https://docs.aws.amazon.com/bedrock/latest/userguide/data-protection.html) · [Azure OpenAI data privacy](https://learn.microsoft.com/en-us/azure/foundry/responsible-ai/openai/data-privacy) · [Google Vertex AI zero data retention](https://docs.cloud.google.com/gemini/platform/resources/zero-data-retention)

```sh
npm ci
npx playwright install chromium
npm run acceptance:hosted
```

### Automatic main shadow run

Four long scenarios report per-case timings in the hosted job log. These cover the 45-minute week, plan decisions across sessions, matching an existing attempt and twelve-week progress. Read each `Case timing` line alongside the preceding case title.

- `setup` covers opening the sessions and preparing initial data. `reply_wait` starts at the Send interaction or reviewed save and ends when the reply or continuation appears. It includes the click, any save and the browser's wait for the update. Concurrent waits are counted once. `ui_other` covers the rest of the timed browser work. These three intervals exclude teardown.
- `observed_gateway_fetch_sum` adds the time until each staged gateway fetch returns or fails. Concurrent calls can overlap. This figure falls within reply handling and must be kept separate from the three wall times. Check `replies_with_timing` before interpreting it. Missing observations are unknown.
- The timers emit counts and durations only. They do not change the one-worker default, case verdicts or accepted release evidence.

Each push to `main` starts **Release**. Its `checks` job calls **Tests** for the exact pushed SHA and runs both offline verification and the secret-free Chromium smoke check. After the checks pass, `hosted` uses the `hosted-acceptance` environment to test the app and prompt from that SHA. Automatic runs that reach hosted acceptance after a newer push fail before provisioning. The **Release** workflow also accepts a manual dispatch from `main` for diagnostics. With automatic production disabled and the manual `prompt_evidence` input left off, both triggers run disposable acceptance and skip the `evidence` and `production` jobs. The hosted jobs share the gateway queue with the reviewed-branch workflow.

After successful cleanup, the workflow uploads `hosted-evidence-<run-attempt>` with the redacted app and prompt evidence and `prior-release-<run-attempt>` with the verified baseline snapshot (or JSON `null` before bootstrap). A candidate that changes the deployed app and prompt fingerprint also tests the candidate app with the previous approved prompt and uploads `transition-evidence-<run-attempt>`. A manual run with `prompt_evidence` enabled or a push with automatic production enabled requests calibrated review and uploads `prompt-evidence-<run-attempt>` if that review succeeds. Those runs require the downstream `evidence` job to pass before an armed push can reach `production`. The job log reports deployment, fixture provisioning, browser and cleanup times separately.

Prompt evidence uses artifact version 1 and case contract version 2. The release verifier checks each redacted case’s branch and turn count against the required inventory and validates the cited turns. Private review establishes why the branch occurred. Regenerate older prompt evidence with a new diagnostic run before using it for release.

Verify the redacted hosted artifact from a specific successful Release attempt against the Git commit that triggered it.

```sh
npm run verify:hosted -- --release <run-id> <attempt> <commit-ref>
```

The verifier checks the workflow and hosted job, the exact app and prompt commits, the committed prompt fingerprint and case list, visibility, and the disposable decline migration. The first main push passed both reusable jobs and all 12 browser cases. Its migration replay inserted zero rows. Its baseline artifact contained JSON `null` and both calibrated review and production were skipped. [Release run](https://github.com/eranroseman/coach-jack/actions/runs/52609392202/attempts/1)

### Browser failures and gaps

Prompt comparison and release rehearsal record final failures and timeouts for required browser cases alongside gaps such as missing or duplicate results, skipped or interrupted cases, unknown statuses and invalid durations. Earlier attempts count as retries. With verified opening identity, closing readback and cleanup, an observed browser failure yields a failed result even when another result is missing. Unavailable opening or closing proof or unconfirmed cleanup blocks qualification and preserves the observed failures. An observed identity mismatch counts as a failed check.

Passing release evidence requires one final pass with a valid duration for each required case and successful independent checks. Local browser smoke can judge final statuses without timing. Diagnostics use required case names and fixed reasons.

### Shadow rollout rehearsal

[Rollout rehearsal #11](https://github.com/eranroseman/coach-jack/issues/11) is **blocked** pending an authorized isolated repository, disposable development deployment and scoped key. Keep `COACH_JACK_AUTOMATIC_PRODUCTION` unset or false in both repositories throughout. No production environment, credential, baseline write or arming is needed.

Use a separate GitHub repository with reviewed code on its default branch `main`. Restrict **both** environments to that single branch with the selected-branches policy.

- Configure `hosted-acceptance` as above with the disposable project's `PILOT_CONVEX_PROJECT`, `PILOT_CONVEX_ACCESS_TOKEN`, `PILOT_KILO_API_KEY` and any `PILOT_COACH_MODEL` override.
- In `release-rehearsal`, set the variables `REHEARSAL_REPOSITORY` (exact isolated owner/repo) and `REHEARSAL_CONVEX_TARGET` (exact managed development deployment name). Store its matching `dev:` key as the environment secret `REHEARSAL_CONVEX_DEPLOY_KEY`. Use a dedicated test deployment with `staticHosting` installed so both hosting URLs can be read before writes. Configure its own test `KILO_API_KEY`, matching `COACH_MODEL`, `SITE_URL` and fictional `AUTH_GOOGLE_CLIENT_ID` and `AUTH_GOOGLE_CLIENT_SECRET` through Convex. Start with no active prompt for a new baseline. Reserve this deployment for this workflow until cleanup.
- The ordinary **Release** push still uses its live binding for read-only snapshots. The separate **Release rehearsal** dispatch uses GitHub deployments in the isolated repository and the named development target. Its fictional 31-case review exercises the strict validator. It supplies no provider, retention or coaching approval for a real release.

From a checkout of the authorized isolated repository, set `repo` to its exact owner/repo and `sha` to the pushed fixture commit. Run the ordinary shadow push check twice, first with a passing fixture and then with an intentional offline test failure. Watch each run to completion before pushing the next revision.

```sh
gh run list -R "$repo" -w release.yml --event push --commit "$sha" --json databaseId,headSha,url
gh run watch -R "$repo" "$run"
gh run view -R "$repo" "$run" --attempt "$attempt" --json jobs,headSha,conclusion,url
npm run verify:hosted -- --release "$run" "$attempt" "$sha"  # passing push only
```

Use the listed `databaseId` for `run` and the actual attempt number for `attempt`. Confirm both reusable jobs pass before the passing push runs `hosted`. Download `prior-release-$attempt` and confirm the expected snapshot (normally JSON null). The failing push must skip `hosted` and upload no release artifacts. Both pushes must skip `evidence` and `production`. Restore a passing reviewed fixture before dispatching.

#### Isolated deployment and recovery

Dispatch each mode below from `main`, then watch and collect the exact run and attempt, including expected failures. Use the run ID from the dispatch or identify it by SHA, event and creation time. Keep the same SHA throughout each retry sequence.

```sh
gh workflow run release-rehearsal.yml -R "$repo" --ref main -f mode="$mode"
gh run list -R "$repo" -w release-rehearsal.yml --event workflow_dispatch --commit "$sha" --json databaseId,createdAt,headSha,url
gh run watch -R "$repo" "$run"
gh run view -R "$repo" "$run" --attempt "$attempt" --json jobs,headSha,conclusion,url
gh run download -R "$repo" "$run" -n "rehearsal-result-$attempt" -D ".local/rehearsal/$run/$attempt"
```

1. Dispatch `bootstrap` on the baseline fixture SHA in a separate run. Check the served marker, observed prompt and verified receipt with `previous` null. Repeating bootstrap on that baseline must verify it with zero writes.
2. Dispatch `promote` and advance main to the reviewed mixed app and prompt fixture while checks are running. Confirm supersession before writes. On the mixed SHA dispatch `wrong-attempt`, `missing-case`, `missing-criterion` and `missing-transition` separately. Confirm each rejection retains the old receipt with zero app and prompt operations.
3. Dispatch `postcheck`. Expect failure after app deployment and static verification. Confirm the old receipt and pending app attempt. Run `gh run rerun -R "$repo" "$run" --job "$writer_job_id"` with the numeric writer job ID from the run. Confirm the writer stops because both reusable checks must match the exact run, attempt and SHA. Also rerun the preflight job and its dependents using the preflight job ID. Verify that the same check stops this rerun before provisioning. Then run `gh run rerun -R "$repo" "$run"` for **all jobs**. This fresh attempt reuses the deployed app, resolves the pending attempt and simulates a lost response after the receipt commits. Check zero replay insertions and one exact verified receipt. A further full rerun must reverify without a second receipt. Recovery uses the original `rehearsal-details-1` fault record and matching deployment state. If the first attempt failed before the requested fault, start a new dispatch after reconciling state.
4. Dispatch `rollback` on that same main SHA. Confirm compare-and-set against the observed activation, reuse of the previous approval and the previous app restored from its lockfile. Verify the new activation and previous app marker in the recovery receipt. Dispatch `publish-mismatch` against the mixed fixture, check the incident summary and unchanged verified receipt, then rerun all jobs of that run to reconcile the observed publication. Roll back again. Exercise `receipt-response-lost` or normal `promote` on the mixed fixture and repeat rollback between independent promotions.
5. For each promotion inspect `rehearsal-evidence-$attempt` and `rehearsal-result-$attempt`. Check exact revisions, fingerprints, selection, distinct hosted deployments, successful browser inventory, fixture purge and invite revocation. The runner writes passing evidence only after cleanup readback. Inspect `rehearsal-diagnostics-$attempt` for observed case failures and cleanup even if hosted acceptance fails. The final report lists `web` and `browser-smoke` separately. Counts describe operation calls. Check verified receipt identity and migration counts separately. Record run/attempt links, job outcomes, writes, verified state and cleanup in #11. Missing prerequisites or unknown cleanup block a pass. Preserve executed failures. After final readback retire the disposable target and credentials under the isolated project authorization.

### Reviewed-branch diagnostic

For a reviewed release candidate, push its branch to this repository and dispatch the workflow from `main` with the branch and full commit SHA.

```sh
candidate_branch=$(git branch --show-current)
candidate_sha=$(git rev-parse HEAD)
gh workflow run hosted-acceptance.yml --ref main \
  -f candidate_branch="$candidate_branch" -f candidate_sha="$candidate_sha"
```

The trusted workflow checks that the SHA is the branch tip and contains `origin/main` before provisioning. It runs the app, prompt, dependencies and required browser cases from the pinned candidate. When GitHub finishes, verify the run ID against the exact candidate.

```sh
npm run verify:hosted -- <run-id> "$candidate_sha"
```

The check compares the reported app and prompt commits and the fingerprint of `prompts/coach-system.md` with the candidate. Fast-forward `main` to that commit after it passes. If a new commit is required to integrate changes to `main`, review and test that commit before merging. To test `main` directly, dispatch the workflow with both inputs empty. The local hosted runner defaults to the committed `HEAD`. Its `--prompt-source <git-ref>` option supports prompt-only experiments.

The runner creates a fresh development deployment that expires in two hours. It scopes subsequent deployment calls to that deployment and stages a Convex Auth username and password sign-in page for acceptance. It creates fictional accounts with reserved fixture addresses, including a separate account for each case that needs multiple independent sessions. It keeps one account uninvited for the invitation gate check. It uses an admitted session to verify that prompt operations and internal plan-decision functions remain private. The [required browser cases](../e2e/required-cases.json) list the scenarios the runner must discover and pass. Each Playwright test purges its fictional records through Settings before closing browser sessions. The runner revokes invitations and removes its local test artifacts. [Convex development deployment provisioning](https://docs.convex.dev/production/multiple-deployments) · [Convex Auth username and password](https://docs.convex.dev/auth/convex-auth/methods/username-password)

### Review on the disposable deployment

```sh
npm run acceptance:hosted -- --prompt-source HEAD --review-minutes 45
```

For local review choose 1–60 minutes. After the required browser cases pass, the runner keeps the invitations open and prints the path to a mode `0600` file in `.local/`. Open its `baseUrl` at `/acceptance-sign-in` in isolated browser contexts and use the fictional Alice and Bob credentials there. Follow the [evaluation cases](evals.md) with fresh records, resetting each through Settings and waiting for deletion. Finish before the timer expires and close the sessions. The runner deletes the file, revokes invitations and checks the closing activation and model selection. If interrupted, treat the run as incomplete and check for a leftover private file.

#### Reviewed activity logging

- On the exact committed candidate, run `npm run acceptance:hosted -- --prompt-evals` on an authorized disposable target. Verify one passing final attempt per required browser title, all 31 coaching cases, both phases under the original turn, cross-tab behavior, and fixture purge.
- From GitHub, run `gh workflow run hosted-acceptance.yml --ref main -f prompt_evals=true` to use the configured disposable runner. Check the run’s app and prompt revisions. The deterministic cases can run after a browser failure, and the workflow still requires both suites to pass.
- In a separate two-session check, change a matched plan while its activity draft is open. Verify **Save activity** rejects the entire batch and leaves every row editable. Then pause and renew chat consent in a separate scenario. Verify an active record can accept the reviewed save during the pause and renewal does not replay the earlier read. Use tool traces, receipts and persisted rows to resolve ambiguous claims about saving. Record only redacted outcomes.

Local verification passed on `5955bdc`. Hosted verification stopped before provisioning because the disposable runner settings were unavailable. [Coaching and consent acceptance](https://github.com/eranroseman/coach-jack/issues/8)

Use the final `Hosted evidence` JSON for the run window, deployment, app and prompt commits, staged fingerprint, revision and activation IDs, configured model and allowed providers, visibility result, backfill counts and case timings. A skipped or missing required case, nonzero Playwright exit, changed activation or changed selection leaves the evidence incomplete. A successful run still requires a [release review](evals.md#recommended-release-checks).

Treat the Google test as verification of the app's redirect and callback contract. It uses fictional client credentials and stops at the request the browser would send to Google. It also verifies the hosted callback's handling of missing parameters. A successful exchange with Google's identity service is a separate integration diagnostic when exercising that provider directly. [Google OpenID Connect flow](https://developers.google.com/identity/openid-connect/openid-connect)

Include the affected [short cases](evals.md#short-cases) when the coaching guidance, model, tool behavior, or consent changes. An agent can drive those Playwright sessions and apply the [release rubric](evals.md#recommended-release-checks). For the two-session consent check, set the approved alternate model ID in the `hosted-acceptance` environment variable `PILOT_CONSENT_MODEL`. It must differ from the opening model. Until an alternate is approved and configured, hosted consent evidence for [#8](https://github.com/eranroseman/coach-jack/issues/8) is blocked with `CONSENT_MODEL_UNAVAILABLE`.

On authorization, run `gh workflow run hosted-consent.yml --ref main` from the reviewed commit. Match the **Hosted consent** dispatch to that SHA, watch the run through completion, and download `hosted-consent-<run_attempt>`. Check the recorded app and test commit, prompt fingerprint, run ID and attempt. A pass requires completed captured turns on both read-back model selections, the pending draft saved exactly once while both sessions were paused, and zero old continuation steps through the fresh response after renewal. Confirm the restoration activation matches the opening revision, fingerprint, model and providers and that fixture purge and invite revocation succeeded. Record the redacted verdict in #8. An interrupted run without confirmed cleanup remains blocked.

Record each required check as passed, failed or blocked, with the tested revision and the cause of any blocker. Include route, timings, counts, and observed results. The shared-week report includes counts for the visible activity log confirmation and matching rows in both sessions, captured before record cleanup. Keep prompts, replies, addresses, session data, credentials and provider payloads out of review artifacts. Use the local checks above when hosted prerequisites are unavailable.

## Hosted reminder acceptance

The workflow's independent `controlled-clock` job uses a fixed clock and scripted gateway replies to exercise the production Coach tools in the local Convex test harness. It checks that a due weekly check-in stays put through quick log and a barrier-only turn, then moves when explicitly postponed. The job uses disposable in-memory fixtures and needs no hosted credentials. Record its verdict from `controlled-clock-<attempt>` by exact commit, run ID, and attempt, separately from the hosted mail result.

Hosted reminder delivery is deferred while reminders are out of use. The diagnostic remains blocked until the test resources and credentials are authorized and available. [Reminder acceptance issue](https://github.com/eranroseman/coach-jack/issues/6)

After resource approval and before adding credentials, configure **Deployment branches and tags** in the GitHub `reminder-acceptance` environment. Choose **Selected branches and tags** and allow only the branch named `main`. Set `PILOT_CONVEX_PROJECT` and `PILOT_INBOX_DOMAIN` as environment variables. Store `PILOT_CONVEX_ACCESS_TOKEN` and `PILOT_KILO_API_KEY` in the environment's secrets. Set the sender address with `PILOT_REMINDER_FROM` and store its domain-restricted Resend Sending Access key as `PILOT_RESEND_SEND_KEY`. Use a dedicated receiving domain in a separate test-only Resend account and store its inbox reader key as `PILOT_RESEND_READ_KEY`. Use distinct sending and receiving domains. Set `PILOT_REMINDERS_ENABLED=true` in this environment when the diagnostic is authorized.

The workflow compares the checked-out commit with the dispatch SHA and checks inbox access before provisioning the two-hour Convex deployment. Missing settings or unavailable inbox access produce a blocked artifact with setting names. The runner uses the deployed minute cron and watches the inbox through seven minutes after the revoked occurrence. It requires a scheduler recheck on the still-active revoked record as evidence of suppression.

```sh
gh workflow run reminder-acceptance.yml --ref main
gh run watch <run-id> --exit-status
gh run download <run-id> -n reminder-acceptance-<attempt>
```

Confirm the artifact matches the exact app commit and run attempt, both delivery and revocation passed, and transport removal, record purge and invitation revocation were confirmed. Record the redacted result in the reminder acceptance issue. When preflight blocks, preserve the deferral and record the blocked reason there.

## Benchmark hosted browser workers

Hosted acceptance defaults to one Chromium worker. The trusted `main` diagnostic accepts `-f browser_workers=1` or `-f browser_workers=2`. For a local invocation of the hosted runner, use `npm run acceptance:hosted -- --browser-workers 2`. The two-worker diagnostic schedules cases independently with the same required-case manifest and zero retries. Plan decisions and the 45-minute week use separate disposable accounts. Those cases took 59.48 seconds and 77.49 seconds respectively in the [4m48s hosted acceptance run](https://github.com/eranroseman/coach-jack/actions/runs/52582419578).

Run `node scripts/run-worker-benchmark.mts .local/hosted-worker-pin.json > .local/hosted-worker-result.json` with a redacted JSON object containing `repository` (owner/repo), `branch` (reviewed candidate), `appCommit` (full SHA), `fingerprint` (SHA-256 of the committed prompt), `model`, `providers` (array), `gatewayAccount` (dedicated test account identifier) and `runnerClass` (Actions job label). The executable currently returns `blocked`, `gateway429: null` and zero trials. A supported status reader must attest that the hosted environment’s inference key belongs to the dedicated account and that finalized records cover every gateway attempt, including upstream retries, for the entire runner step. The serving-provider feed, aggregate analytics and client-visible statuses leave this coverage unknown. [Kilo request logs](https://kilo.ai/docs/collaborate/teams/analytics#request-logs) · [Benchmark follow-up](https://github.com/eranroseman/coach-jack/issues/11)

With that reader integrated, the benchmark dispatches five alternating pairs from the same trusted main commit, one trial at a time. Each dispatch pins the app, tests and prompt to the candidate tip. The collector uses the run ID in the dispatch response and the original attempt’s job and logs. The benchmark requests verified fixture cleanup and requires the same attempt’s purge confirmation in its worker summary. The report keeps receipted attempt links when trial verification blocks. Missing receipts stop the benchmark. Check the workflow history before authorizing another dispatch. [GitHub workflow dispatch](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event)

The report measures queue wait from run creation to job start, checkout/Node/preflight time as `jobSetupMs`, and dependency and Chromium installation as `installMs`. The hosted runner measures `setupMs` through the visibility check, `browserMs` through Playwright teardown and `cleanupMs` for invite revocation, verified fixture and evidence purge (including retries), and staged-directory removal. The backfill rehearsal and its fixture purge are part of setup. The status window includes the closing second of the runner step to account for Actions timestamp precision.

For a complete trial set, extract the redacted pairs with `jq '.pairs' .local/hosted-worker-result.json > .local/hosted-worker-pairs.json` and run `node scripts/compare-hosted-workers.mts .local/hosted-worker-pairs.json`. Record the attempt links, runner class, phase timings, status counts and comparator result in the rollout PR. Eligibility requires ten distinct deployments, matching pins, every required case and cleanup green, zero 429s, and at least 20% lower median browser time. Keep one worker as the default until an eligible result and the full hosted gate on a reviewed default change are verified.

## Release after hosted acceptance

### Automatic rollout and baseline

Keep the repository variable `COACH_JACK_AUTOMATIC_PRODUCTION` unset or false. The ordinary `Release` push checks run in shadow mode for app and prompt changes. Documentation-only pushes stop after the release change check. A `main` dispatch with `prompt_evidence` enabled exercises the strict gate. Dispatches cannot promote. Track the rollout prerequisites with the existing issues. [Rollout rehearsal](https://github.com/eranroseman/coach-jack/issues/11) · [Coaching and consent acceptance](https://github.com/eranroseman/coach-jack/issues/8) · [Provider evidence](https://github.com/eranroseman/coach-jack/issues/3)

1. Prove request-correlated provider attribution, approve the dated retention registry and calibrate an independent reviewer. The provider source is still unavailable.
2. Complete the [isolated deployment and recovery matrix](#isolated-deployment-and-recovery) including actual GitHub deployment receipt readback in the isolated repository. The live command always resolves production.
3. Obtain existing release authorization covering both app and prompt and any outstanding legacy decline migration. Restrict the GitHub `production` environment to `main` and store only its matching deployment-scoped `CONVEX_DEPLOY_KEY` there. Keep hosted credentials in `hosted-acceptance`. Resolve the binding with `node --input-type=module -e 'import {liveConvexTarget} from "./scripts/convex-target.mjs"; console.log(liveConvexTarget())'`. Confirm the exact name against `npm run prompt -- status --live` and the site and cloud URLs in Convex. Never substitute the default project deployment.
4. Before any production baseline write, complete the isolated rehearsal in step 2 and collect the revision-specific candidate browser, paired coaching and two-session consent evidence in [#8](https://github.com/eranroseman/coach-jack/issues/8). This applies to both a marker-compatible baseline redeploy and the first verified receipt. With automation disarmed and drained, use the [production baseline verifier](#verify-the-production-baseline). If the app predates the marker, obtain explicit approval for a compatible, verified baseline redeploy and rerun baseline verification after deployment.
5. With the baseline provenance and receipt established, dispatch strict Release from `main` with `prompt_evidence` enabled and confirm the gate for the exact candidate. Record the maintainer’s separate decision to arm production before setting the repository variable to `true`. Exercise promotion through the protected `production` job. A release push must produce new hosted and prompt evidence. A change to `prompts/coach-system.md` keeps the deployed app SHA when the remaining diff is documentation. Mixed app and prompt changes also require a second hosted run of the candidate with the prior prompt and selection. If the prior prompt requests a removed write tool, keep release blocked until the candidate passes the transition check with that write restriction in place. The job repeats validation under `coach-jack-production` and checks remote main before writing. A descendant main revision with only documentation differences leaves the tested candidate eligible. For a mixed change, confirm deployment and static verification precede new prompt activation in the job. Verify the served app and active activation against the resulting receipt and use the rollback procedure below if either fails. Until the receipt contains migration proof, an app change runs the paged migration after deployment. The verified status links to the run summary with counts and the original proof run.

### Verify the production baseline

Run this command from reviewed `main` after recording production verification authorization and draining the production queue with `COACH_JACK_AUTOMATIC_PRODUCTION` unset or false. It uses authenticated GitHub CLI reads in `eranroseman/coach-jack` and the existing Convex login or an exact matching `CONVEX_DEPLOY_KEY` supplied through the authorized secret environment. The prompt smoke sends a synthetic inference request.

Create `.local/approved-rollout-baseline.json` from the recorded approval. Give it `expectedAppCommit` (the full approved deployed app SHA) and `approvedPrompt` with `activationId`, `revisionId`, `sourceCommit` (the full prompt source SHA), `fingerprint` (the SHA-256 of the committed template), `model` and `providers` (an array). Ensure the approved prompt source is available in the checkout. Use the approval record to populate the file before comparing it to live state.

```sh
node scripts/verify-rollout-baseline.mts --expected .local/approved-rollout-baseline.json > .local/rollout-baseline.json
```

A pass records the verified app commit and prompt, with `bootstrapRequired` indicating whether an initial receipt is needed. The command checks the served marker, HTML and script, requested and active model and provider selections, prompt activation and revision, committed fingerprint, synthetic smoke, verified receipt and latest app attempt. It performs reads and the synthetic smoke only. A blocked result exits with code 1 and gives a fixed reason with observed redacted metadata when available. Preserve a failed smoke or mismatch in the handoff. Reconcile a newer app attempt or an existing deployment without a verified receipt under the recovery procedure. For a verified baseline with `bootstrapRequired: true`, confirm the candidate evidence and isolated rehearsal required by [step 4](#automatic-rollout-and-baseline). Obtain separate receipt-write authorization, record the receipt using the procedure below and confirm it by readback before the strict dispatch in step 5.

### Maintainer handoff

Record one redacted handoff in [#11](https://github.com/eranroseman/coach-jack/issues/11). Include the baseline result and receipt reference, links and outcomes for the isolated recovery matrix, and the current matched worker benchmark verdict with its supporting coverage or blocker. Record production verification and any separate receipt-write authorization with their evidence references. Record the maintainer’s arming decision separately.

Record the revision-specific go/no-go in [#8](https://github.com/eranroseman/coach-jack/issues/8) and link it from the handoff. Include the exact app and test SHA, prompt source and fingerprint, read-back activation and revision, model and provider set, and each exact run ID and attempt. Link the required browser case manifest results, all 31 coaching case verdicts, two-session consent results and cleanup confirmation. Link the strict gate result, reviewer calibration and the dated provider attribution and retention verdict in [#3](https://github.com/eranroseman/coach-jack/issues/3). Record failed checks and missing proof separately so a partial pass cannot become a go decision.

Have an independent reviewer check a passing and a blocked example, including attempt matching and the [hosted](../scripts/hosted-release-evidence.mts) and [prompt](../scripts/verify-prompt-evidence.mts) artifact schemas. Limit the handoff to identity, attempt links, disposable deployment, timings, case and cited-turn verdicts, aggregate counts, policy references, cleanup and fixed failure reasons. Save any necessary manual captures in the ignored `.local/` directory.

### Recovery and verified receipts

Disarm and drain all queued and running production jobs before any manual operation, including independent prompt publication. Keep one authorized writer throughout recovery. GitHub and Convex cannot commit a deployment, activation and receipt atomically. Compare the latest successful `production-verified` deployment for task `coach-jack-release` with the live `/release.json`, shell, activation history and rejected candidate. A stale marker can coexist with a partially updated backend. Stop on unexplained drift or incompatible schema changes. If prompt publication returns mismatched metadata or live prompt verification fails, use the production job summary to find the fixed failure reason and the previous and observed activation and revision IDs.

Before app deployment the workflow writes the candidate SHA, run identity and exact prior receipt to a separate `production-app-attempt` deployment with task `coach-jack-app-attempt`. It confirms the entry by reading it back. Check `readAppAttempt(api, target)` against the last verified receipt’s `resolvedAppAttemptId`. A newer entry blocks every different SHA, including prompt-only changes, even when the old marker still serves. A successful migration creates a second entry with the dry run, apply and zero-insert replay counts. That checkpoint and the run summary preserve the original counts across failed postchecks. If the checkpoint write was uncertain, reconcile it with the original summary before retrying.

After reconciling the live state and pending entry, obtain fresh authorization before rearming for a retry. Confirm the original push SHA is still main, rearm only for the authorized retry and rerun **all jobs** of that push. A job-only rerun lacks current-attempt artifacts. An old marker permits retrying the same compatible app upload. A matching new marker skips upload. An advanced prompt must match the tested source, fingerprint, selection, prior revision and `gh-run-RUNID-ATTEMPT` from this run. A matching published success is reverified without replacing its rollback pointer. Investigate unresolved receipt writes before any manual POST.

For rollback keep automation disarmed. Select the last green receipt, or its `previous` pair if the rejected release was already recorded. Use the rollback command below with `--live`, the retained approved revision, its approval and the observed activation for `--expect`. Restore the app from a clean checkout of the recorded deployed SHA with `npm run deploy:live` only if schema and prompt compatibility allow it. For a mixed release restore the previous compatible prompt first. Escalate destructive or incompatible recovery for separate authorization.

For the first baseline receipt, satisfy the [baseline write prerequisites](#automatic-rollout-and-baseline) in step 4. For baseline or recovery, verify the bound app using `verifyStaticRelease({siteUrl, appCommit})` from `scripts/live-release-health.mts` and run `npm run prompt -- verify-live --live --expect "$activation"` for the actual activation. From the authorized operator run, use `readVerifiedRelease(githubDeploymentApi(repository), target)` in `scripts/release-receipt.mts` to recheck the prior success. Only after both checks pass, call `recordVerifiedRelease(api, receiptSchema.parse(receipt))` with version 1, run ID and attempt, target, tested and deployed commits, actual prompt identity and selection, and the prior verified deployed commit and prompt in `previous` (null only for bootstrap). Retain existing verified backfill proof. Carry forward `resolvedAppAttemptId` on prompt-only releases. Only an authorized recovery that confirms the backend and static app as well as the active prompt may resolve a different pending SHA. Include the latest reconciled app attempt ID as `resolvedAppAttemptId` and preserve its verified migration proof when recording that recovery. Read back the matching success before rearming.

### Authorized manual deployment

Confirm the live deployment’s Google callback, origin, provider settings and invitations before a release. Run `npm run deploy:live` from a clean checkout of the accepted commit. The command verifies the hosting site and backend URLs before deploying. It uses the existing Convex login or a matching deployment key supplied through the secret environment. Use `--live` for prompt status, staging, publishing, rollback and verification. All of these commands resolve the same live deployment.

### Carry forward historical substitution declines

Hosted acceptance seeds one fictional record with a historical decline. It checks that the dry run finds it, the migration inserts it once and the replay leaves it unchanged. The runner records aggregate counts and confirms the fixture was purged. Local proposal tests verify how the migration handles a wider range of historical records.

The record-correction release checks verified cross-session declines and reconsideration, unlinking without deleting an activity, undoing a skip, and versioned reflection editing and removal. They also verified migration replay and fictional-record cleanup. [Hosted evidence](https://github.com/eranroseman/coach-jack/actions/runs/52572515235/attempts/2) · [Record-correction verification](https://github.com/eranroseman/coach-jack/issues/8#issuecomment-8193853238)

Run a live pass only under the existing app and prompt release authorization. Deploy the compatible app commit first. Set `decision_deployment` to the `target` reported by `npm run prompt -- status --live`. Start with a dry pass.

```sh
npx convex run planDeclines:backfill '{"paginationOpts":{"numItems":25,"cursor":null},"dryRun":true}' --deployment "$decision_deployment"
```

While `isDone` is false, pass the returned `continueCursor` as
`paginationOpts.cursor` with the same `dryRun` setting. Review the eligible
counts before restarting at `cursor: null` with `dryRun: false` and paging until
`isDone` is true. Dry-run counts are per page, so the same pair can appear in
more than one dry-run count. Check the applied counts and replay from the
beginning to verify there are zero further insertions. Record the counts in the release evidence. Pin the staged prompt’s `--source` to the exact compatible app commit that passed hosted acceptance and publish using the matching review and attestation.

## Publish and roll back the coaching prompt

Use Node.js 24 and the installed Convex CLI. Sign in to Convex as an operator
with access to the deployment, or supply a scoped key in `CONVEX_DEPLOY_KEY`
through your secret environment. The examples use the fictional deployment `fictional-otter-123` and fixture IDs.

```sh
npm run prompt -- status --live
npm run prompt -- status --target fictional-otter-123
npm run prompt -- stage --target fictional-otter-123 --source HEAD
```

Stage reads `prompts/coach-system.md` from the selected commit. It defaults to
`HEAD`. The result gives the staged revision ID, source commit, SHA-256
fingerprint and byte length. Use `status --before-sequence <sequence>` to page
through activation history.

Publish after all required cases have passed for the staged fingerprint and
deployment model selection. Record an identifier such as `gh-run-12345` in the
review record and link that record to the acceptance evidence. Use the active
activation ID from `status` for `--expect`, or `none` if there is no activation.
Confirm compatibility with the existing tool contract and consent before
supplying `--confirm-compatible`.

```sh
set -e
published=$(npm run --silent prompt -- publish --target fictional-otter-123 \
  --revision fixture-revision-a --expect none --request-id fixture-publish-a \
  --operator fixture-operator --pass --review gh-run-12345 \
  --evaluated-fingerprint 2cbc3d42715d3a313e27f8bc71a7ded2917907b44d469462c23165e10bc6ce28 \
  --evaluated-model fixture/model --evaluated-providers fixture-provider \
  --confirm-compatible)
activation=$(printf '%s' "$published" | node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).activationId')
npm run prompt -- verify-live --target fictional-otter-123 --expect "$activation"
```

Run the same check after rollback using the activation ID returned by rollback.
The operator check requires the reviewed activation to remain current and the
configured model and providers to match. It checks the stored bytes against
the revision fingerprint, renders the template using the UTC date and sends
one synthetic request through Kilo. It requires a nonempty reply and reports
only the deployment, activation ID, revision ID and fingerprint.

Keep test accounts, Google redirect and callback checks, and signed-in Coach
turns on the disposable hosted suite. The live check creates no session or
record and sends no history or tool definitions. On a new live deployment, stage and activate the revision that passed hosted acceptance, then run live verification before serving Coach.

The release workflow uses the same prompt commands through the live operator
adapter. Under the production lock, it reads status and checks the verified
prior activation and revision against the live head. The configured model
and provider set must match the approved selection. When the active bytes and
selection already match, it verifies that activation directly. Otherwise it
stages the exact approved source commit, checks the fingerprint and publishes
with the prior activation as the compare-and-set expectation. The review,
target, expected activation and staged revision determine a stable request ID
for the same submission.

Live verification must return the exact deployment, activation, revision and
fingerprint before a release records the new activation. If verification
fails after publish, the prior verified receipt remains the rollback
reference. Recheck live status and reconcile the observed activation against
that receipt before taking another action. Use the prior compatible approval
for rollback, pass the observed current activation as `--expect`, and run
`verify-live` with the activation ID returned by rollback.

For a rollback, select an earlier activation with approval for the same revision
and current model selection. If fresh evidence is required, evaluate the
earlier source again and use `publish` against its staged revision with the
new pass proof.

```sh
npm run prompt -- rollback --target fictional-otter-123 \
  --revision fixture-revision-a --expect fixture-active-b \
  --request-id fixture-rollback-a --operator fixture-operator \
  --reuse-approval fixture-approved-a --confirm-compatible
```

If the response is lost, retry with the same request ID and exact arguments.
If the active prompt changed, refresh `status` and use a new request ID for
a changed submission. Keep templates, private upload URLs and credentials out
of release evidence.

### Initial publishing cutover

The inline baseline and the first independently staged prompt each passed hosted acceptance. The bridge at `6aaa3c4` used the committed template with SHA-256 `a83dc62d8006a787586f2df4fd97948dc30bdaa7fd508ff2fde77020be80dc11`. Review `gh-run-52504138778` covered fictional coaching cases and a controlled failed-read retry that preserved one save. [Inline baseline](https://github.com/eranroseman/coach-jack/actions/runs/52453180403) · [Bridge acceptance](https://github.com/eranroseman/coach-jack/actions/runs/52504138778)

The reviewed revision was activated on the app's live Convex deployment, and the operator's synthetic Kilo check passed before the inline fallback was removed. Exact cutover commit `518da50` passed CI, all six hosted browser cases and seven internal-function visibility checks. The deployment then passed `verify-live` again with the same activation and fingerprint. The operator uses the Convex dashboard to recover from a manually deleted revision row. [Live-check acceptance](https://github.com/eranroseman/coach-jack/actions/runs/52510545419) · [Cutover acceptance](https://github.com/eranroseman/coach-jack/actions/runs/52512346945) · [Cutover CI](https://github.com/eranroseman/coach-jack/actions/runs/52512348158) · [Completed publishing issue](https://github.com/eranroseman/coach-jack/issues/9)
