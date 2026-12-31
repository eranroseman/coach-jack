# Deploy and recover Coach Jack

Keep `COACH_JACK_AUTOMATIC_PRODUCTION` unset or false until the maintainer authorizes promotion. In shadow mode, app and prompt pushes to `main` run [hosted acceptance](hosted-acceptance.md). Documentation-only pushes stop after the change check. A manual [Release](../../.github/workflows/release.yml) dispatch can exercise the strict gate but cannot promote.

## Automatic rollout and baseline

1. Establish request-level provider attribution, dated retention approvals and independent reviewer calibration under [provider evidence #3](https://github.com/eranroseman/coach-jack/issues/3). Follow the [release checks](../evals.md#recommended-release-checks).
2. Complete the [shadow rollout rehearsal](#shadow-rollout-rehearsal) and verify the isolated GitHub deployment receipts. Collect candidate browser, [paired coaching](hosted-acceptance.md#compare-two-prompts) and [two-session consent](hosted-acceptance.md#verify-consent-across-sessions) evidence in [coaching acceptance #8](https://github.com/eranroseman/coach-jack/issues/8). Both are prerequisites for any production baseline write, including a marker-compatible redeploy or first receipt.
3. Confirm release authorization for the app, prompt and any outstanding [legacy decline migration](#carry-forward-historical-substitution-declines). Restrict the GitHub `production` environment to `main`. Store its matching deployment-scoped `CONVEX_DEPLOY_KEY` there. Keep hosted credentials in `hosted-acceptance`.
4. [Verify the production baseline](#verify-the-production-baseline) and confirm its receipt. Dispatch [strict Release](hosted-acceptance.md#verify-a-release-attempt) from reviewed `main` with `gh workflow run release.yml --ref main -f prompt_evidence=true`. Verify the gate for that candidate and [record the handoff](#maintainer-handoff).
5. Record the maintainer's separate decision to arm production before setting `COACH_JACK_AUTOMATIC_PRODUCTION` to `true`. A subsequent release push must produce fresh hosted and prompt evidence. Only the protected `production` job promotes.

### Check a promotion

The job repeats validation under the `coach-jack-production` lock and rechecks remote `main` before writing. A descendant containing only documentation changes leaves the candidate eligible.

- **Prompt and documentation changes only.** Keep the deployed app SHA and verify the [prompt activation](prompt-publishing.md).
- **App changes.** Verify the deployed app and static assets. Until the receipt includes migration proof, the job runs the paged migration after deployment. The verified status links to the run summary and original proof run.
- **Mixed app and prompt changes.** Require a second hosted run on a distinct deployment with the candidate app and prior prompt and selection. If that prompt requests a removed write tool, the transition check must pass with the restriction intact. Verify that deployment and static checks precede prompt activation.

Compare the served app and active prompt with the resulting receipt. On any mismatch, follow [recovery](#recovery-and-verified-receipts).

## Shadow rollout rehearsal

Use [rollout rehearsal #11](https://github.com/eranroseman/coach-jack/issues/11) to track access, results and blockers. Rehearsal needs an authorized **isolated repository**, a dedicated disposable Convex development deployment and its scoped key. Leave automation disarmed in both repositories. Keep production credentials, baseline writes and arming out of the rehearsal.

Use reviewed code on the isolated repository's default branch `main`. Restrict both GitHub environments to that branch with the selected-branches policy.

- Configure [hosted acceptance](hosted-acceptance.md) in `hosted-acceptance` using the disposable project's `PILOT_CONVEX_PROJECT`, `PILOT_CONVEX_ACCESS_TOKEN`, `PILOT_KILO_API_KEY` and optional `PILOT_COACH_MODEL`.
- In `release-rehearsal`, set `REHEARSAL_REPOSITORY` to the exact isolated owner/repo and `REHEARSAL_CONVEX_TARGET` to the managed development deployment name. Store the matching `dev:` key in `REHEARSAL_CONVEX_DEPLOY_KEY`.
- Reserve that deployment until cleanup. Install `staticHosting` so the workflow can confirm both hosting URLs before writes. In Convex configure a test `KILO_API_KEY`, matching `COACH_MODEL`, `SITE_URL` and fictional `AUTH_GOOGLE_CLIENT_ID` and `AUTH_GOOGLE_CLIENT_SECRET`. Start a new baseline without an active prompt.

Ordinary Release uses the live binding for read-only snapshots. [Release rehearsal](../../.github/workflows/release-rehearsal.yml) uses the isolated repository's GitHub deployments and the dedicated development target. Its fictional 31-case review exercises the validator and supplies no production approval.

From the isolated checkout, set `repo` to its owner/repo and `sha` to the full fixture commit. Push a passing fixture, then an intentional offline failure. Finish each check before the next push. Use the listed `databaseId` for `run` and the actual attempt number for `attempt`.

```sh
gh run list -R "$repo" -w release.yml --event push --commit "$sha" --json databaseId,headSha,url
gh run watch -R "$repo" "$run"
gh run view -R "$repo" "$run" --attempt "$attempt" --json jobs,headSha,conclusion,url
npm run verify:hosted -- --release "$run" "$attempt" "$sha"  # passing push only
```

For the passing push, confirm `web` and `browser-smoke` pass before `hosted` runs. Check `prior-release-$attempt` against the expected snapshot, normally JSON null. The failing push must skip `hosted` and upload no release artifacts. Both pushes must skip `evidence` and `production`. Restore a reviewed passing fixture before dispatching.

### Isolated deployment and recovery

Set `mode` for each dispatch below. Use the dispatch run ID or identify the unique run by SHA, event and creation time. Collect each attempt, including expected failures. Keep the same SHA for retries.

```sh
gh workflow run release-rehearsal.yml -R "$repo" --ref main -f mode="$mode"
gh run list -R "$repo" -w release-rehearsal.yml --event workflow_dispatch --commit "$sha" --json databaseId,createdAt,headSha,url
gh run watch -R "$repo" "$run"
gh run view -R "$repo" "$run" --attempt "$attempt" --json jobs,headSha,conclusion,url
gh run download -R "$repo" "$run" -n "rehearsal-result-$attempt" -D ".local/rehearsal/$run/$attempt"
```

1. **Bootstrap.** Dispatch `bootstrap` on the baseline SHA. Check the served marker, active prompt and verified receipt with `previous` null. Repeat bootstrap and verify zero writes.
2. **Reject stale or incomplete evidence.** Dispatch `promote`, then advance `main` to the reviewed mixed fixture while checks run. Confirm supersession before writes. On the mixed SHA dispatch `wrong-attempt`, `missing-case`, `missing-criterion` and `missing-transition` separately. Each must preserve the receipt with zero app or prompt writes.
3. **Recover after deployment.** Dispatch `postcheck`. Expect failure after deployment and static verification, the prior receipt and a pending app attempt. Rerun only the writer with `gh run rerun -R "$repo" "$run" --job "$writer_job_id"`. Repeat with the numeric preflight job ID. Both must stop because the reusable checks belong to an earlier attempt. Preflight must stop before provisioning.
4. **Recover a lost response.** Rerun all jobs with `gh run rerun -R "$repo" "$run"`. Verify reuse of the deployed app, resolution of the pending attempt, zero replay insertions and one verified receipt despite a simulated lost response. Another full rerun must verify the same receipt. Recovery requires the original `rehearsal-details-1` fault record and matching deployment state. If the first attempt missed the intended fault, reconcile state and start a new dispatch.
5. **Rollback and publication failures.** Dispatch `rollback` on the same SHA. Check the observed activation used for compare-and-set, prior approval, restored app from its lockfile and recovery receipt with new activation and previous marker. Dispatch `publish-mismatch`, check the incident summary and unchanged receipt, then rerun all jobs to reconcile publication. Roll back again. Exercise `receipt-response-lost` or a normal `promote`, rolling back between independent promotions.

Inspect `rehearsal-evidence-$attempt` and `rehearsal-result-$attempt` for exact revisions, fingerprints, model and providers, distinct deployments, browser inventory, purge and invitation revocation. Check `rehearsal-diagnostics-$attempt` even after failure. Verify receipt identity and migration counts separately from operation counts. In #11 record attempt links, both reusable job results, writes, verified state and cleanup. Missing prerequisites or unknown cleanup block a pass. Preserve observed failures. After final readback retire the disposable deployment and credentials under the isolated project authorization.

## Verify the production baseline

For any manual production operation, including standalone prompt publication, **disarm automation and drain queued and running production jobs**. Keep one authorized writer. Confirm the exact target name and compare the site and cloud URLs with Convex before any write. The project default is insufficient.

```sh
node --input-type=module -e 'import {liveConvexTarget} from "./scripts/convex-target.mjs"; console.log(liveConvexTarget())'
npm run prompt -- status --live
```

Run the [baseline verifier](../../scripts/verify-rollout-baseline.mts) from reviewed `main` after recording production verification authorization. It uses authenticated GitHub CLI reads in `eranroseman/coach-jack`, the existing Convex login or matching scoped key, and one synthetic inference request.

Create `.local/approved-rollout-baseline.json` from the recorded approval before comparing live state. Include `expectedAppCommit` (full SHA) and `approvedPrompt` with `activationId`, `revisionId`, `sourceCommit` (full SHA), `fingerprint` (committed template SHA-256), `model` and `providers` (array). Ensure the prompt commit is available locally.

```sh
node scripts/verify-rollout-baseline.mts --expected .local/approved-rollout-baseline.json > .local/rollout-baseline.json
```

The verifier checks the served marker, HTML and script, configured and active selection, activation, revision, committed fingerprint, smoke result, receipt and latest app attempt.

- **Blocked** exits with code 1. Preserve the fixed reason, failed smoke or mismatch. [Reconcile](#recovery-and-verified-receipts) unresolved attempts or receipt writes. If the app predates the marker, satisfy the [baseline write prerequisites](#automatic-rollout-and-baseline), obtain explicit approval for a compatible baseline redeploy and repeat verification.
- **Passed** records the verified app commit and prompt. For `bootstrapRequired: true`, satisfy the same prerequisites and obtain separate receipt-write authorization. [Record and read back the first receipt](#record-a-verified-receipt) before strict Release.

## Maintainer handoff

Record the revision-specific go/no-go in [#8](https://github.com/eranroseman/coach-jack/issues/8). Include app and test SHA, prompt source and fingerprint, observed activation and revision, model and providers, and exact run IDs and attempts. Link the required browser manifest results, 31 coaching verdicts, two-session consent, cleanup, strict gate, reviewer calibration and dated [provider and retention verdict](https://github.com/eranroseman/coach-jack/issues/3). Separate failed checks from missing proof.

Link that verdict in [#11](https://github.com/eranroseman/coach-jack/issues/11) alongside the baseline result and receipt, isolated recovery matrix, [worker benchmark](hosted-acceptance.md#benchmark-hosted-browser-workers) verdict and its coverage or blocker. Record production verification and receipt-write authorizations with evidence references. Keep the arming decision separate.

Have an independent reviewer check a passing and blocked example against the exact attempt and [hosted](../../scripts/hosted-release-evidence.mts) and [prompt](../../scripts/verify-prompt-evidence.mts) artifact schemas. Report only identities, attempt links, disposable deployments, timings, case verdicts with turn numbers, aggregate counts, policy references, cleanup and fixed failure reasons. Remove temporary `.local/` files once the check or handoff is complete.

## Recovery and verified receipts

[Disarm, drain and confirm the target](#verify-the-production-baseline). GitHub and Convex cannot commit a deployment, prompt activation and receipt atomically. An old static marker can coexist with an updated backend. Stop on unexplained drift or incompatible schema changes.

1. Compare the latest successful `production-verified` deployment (task `coach-jack-release`) with live `/release.json`, the shell, activation history and rejected candidate. For a publication mismatch or failed live prompt check, find the failure reason and previous and observed activation and revision IDs in the production job summary.
2. Check `readAppAttempt(api, target)` against the receipt's `resolvedAppAttemptId`. Before app deployment the workflow writes and reads back a `production-app-attempt` entry (task `coach-jack-app-attempt`) with candidate SHA, run identity and prior receipt. A newer unresolved attempt blocks every different SHA, including prompt-only changes.
3. A successful migration creates a second entry with dry-run, apply and replay counts. If the checkpoint write was uncertain, reconcile against the original summary before retrying. Investigate unresolved receipt writes before any manual POST.

**Retry.** After reconciling state, confirm the original push SHA is still `main`. Obtain fresh authorization to rearm for that retry and rerun **all jobs** of the original push. A job-only rerun lacks current-attempt artifacts. An old marker permits retrying the compatible upload. A matching new marker skips upload. An advanced prompt must match the tested source, fingerprint, selection, prior revision and this run's `gh-run-RUNID-ATTEMPT`. Reverify a matching published success without replacing its rollback pointer.

**Rollback.** Keep automation disarmed. Select the last verified receipt or its `previous` pair if the rejected release was recorded. For mixed releases [restore the prior compatible prompt](prompt-publishing.md#roll-back) first. Restore the app from a clean checkout of the recorded deployed SHA with `npm run deploy:live` only if schema and prompt compatibility allow it. Obtain separate authorization for destructive or incompatible recovery.

### Record a verified receipt

For bootstrap, first confirm the [baseline write prerequisites](#automatic-rollout-and-baseline) and receipt authorization. For bootstrap or recovery, use the authorized operator run.

1. Call `verifyStaticRelease({siteUrl, appCommit})` from [live release health](../../scripts/live-release-health.mts) and run `npm run prompt -- verify-live --live --expect "$activation"` for the observed activation.
2. Use [release receipts](../../scripts/release-receipt.mts) with `api = githubDeploymentApi(repository)`. Recheck prior success via `readVerifiedRelease(api, target)`. After both checks pass call `recordVerifiedRelease(api, receiptSchema.parse(receipt))` with version 1, run ID and attempt, target, tested and deployed commits, actual prompt identity and selection, and the prior deployed commit and prompt in `previous` (null only for bootstrap).
3. Retain verified backfill proof and carry forward `resolvedAppAttemptId` on prompt-only releases. Only authorized recovery confirming the backend, static app and active prompt may resolve a different pending SHA. Include that reconciled attempt ID and its verified migration proof. Confirm the matching success by readback before rearming.

## Authorized manual deployment

[Disarm, drain and confirm the target](#verify-the-production-baseline). Confirm the Google callback, origin, provider settings and invitations. Run `npm run deploy:live` from a clean checkout of the accepted commit using the Convex login or matching deployment key from the secret environment. It verifies the hosting and backend URLs before deployment. Use `--live` for all [production prompt commands](prompt-publishing.md).

### Carry forward historical substitution declines

Hosted acceptance checks one fictional decline, a single insertion, a replay with zero insertions and confirmed cleanup. For an authorized live pass, deploy the compatible app first. Set `decision_deployment` to the exact `target` reported by `npm run prompt -- status --live`.

```sh
npx convex run planDeclines:backfill '{"paginationOpts":{"numItems":25,"cursor":null},"dryRun":true}' --deployment "$decision_deployment"
```

While `isDone` is false, pass `continueCursor` as `paginationOpts.cursor` with the same `dryRun`. Review eligible counts per page. The same pair can appear on multiple dry-run pages. Restart at a null cursor with `dryRun: false`, finish all pages, then repeat the applied pass from the beginning to verify zero further insertions. Record aggregate counts. Stage the prompt with `--source` pinned to the compatible commit that passed hosted acceptance and publish with matching approval.
