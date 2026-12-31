# Deploy and recover Coach Jack

Keep `COACH_JACK_AUTOMATIC_PRODUCTION` unset or false until the maintainer authorizes promotion. The protected `production` job promotes an armed push after strict release verification.

- **Rollout** starts with [baseline prerequisites](#automatic-rollout-and-baseline). Verify the resulting [promotion](#check-a-promotion).
- **Manual deployment** follows the [authorized deployment procedure](#authorized-manual-deployment). Use the [prompt operator](publish-and-roll-back-coaching-prompts.md) for standalone prompt publication.
- **Recovery** starts with [reconciling live state](#recovery-and-verified-receipts).
- **Rehearsal** exercises the release gates and recovery on an [isolated deployment](#shadow-rollout-rehearsal).

## Automatic rollout and baseline

1. Establish [request-level provider attribution, dated retention approvals and independent reviewer calibration](run-hosted-tests-and-verify-releases.md#verify-provider-routing-and-retention).
2. Before any production baseline write, including a compatible redeploy or first receipt, complete the [isolated rollout rehearsal](#shadow-rollout-rehearsal) and collect candidate browser, [paired prompt](run-hosted-tests-and-verify-releases.md#compare-two-prompts), and [two-session consent](run-hosted-tests-and-verify-releases.md#verify-consent-across-sessions) evidence.
3. Restrict the GitHub `production` environment to `main` and store its deployment-scoped `CONVEX_DEPLOY_KEY` there. Keep hosted test credentials in `hosted-acceptance`. Confirm authorization for the app, prompt, and any outstanding [legacy decline migration](#carry-forward-historical-substitution-declines).
4. [Verify the production baseline](#verify-the-production-baseline) and confirm its receipt. Run [strict Release](run-hosted-tests-and-verify-releases.md#verify-a-release-attempt) on reviewed `main` and verify the exact attempt.
5. [Record the handoff](#maintainer-handoff). Get separate maintainer approval before setting `COACH_JACK_AUTOMATIC_PRODUCTION` to `true`. A later release push supplies fresh hosted and prompt evidence.

## Manual production preflight

Before any manual production operation, **disarm automation and drain queued and running production jobs**. Keep one authorized writer. Resolve the configured deployment, site URL, and cloud URL. Compare all three with Convex and confirm the exact target name. [Configured binding](../../scripts/convex-target.mjs)

```sh
node --input-type=module -e 'import {liveConvexTarget} from "./scripts/convex-target.mjs"; console.log(liveConvexTarget())'
npm run prompt -- status --live
```

Check that prompt status reports the confirmed target. If a missing revision blocks status, confirm the target in the Convex dashboard and [reconcile the activation](publish-and-roll-back-coaching-prompts.md#reconcile-an-uncertain-activation) before writing.

## Verify the production baseline

Complete the [manual production preflight](#manual-production-preflight).

Once authorized to verify production, create `.local/approved-rollout-baseline.json` from the recorded approval. Include `expectedAppCommit` (full SHA) and `approvedPrompt` with `activationId`, `revisionId`, `sourceCommit` (full SHA), `fingerprint`, `model`, and `providers` (array). Keep the prompt source commit available locally. Run from reviewed `main` with the authenticated GitHub CLI and an existing Convex login or matching scoped key.

```sh
node scripts/verify-rollout-baseline.mts --expected .local/approved-rollout-baseline.json > .local/rollout-baseline.json
```

The [verifier](../../scripts/verify-rollout-baseline.mts) checks the served release and assets, configured selection, active revision, committed fingerprint, verified receipt, and latest app attempt. It also runs a synthetic prompt check.

- **Blocked** exits with code 1. Record the reason and [reconcile](#recovery-and-verified-receipts) unresolved state. If the app predates the marker, complete the [baseline write prerequisites](#automatic-rollout-and-baseline) and get explicit approval for a compatible baseline redeploy before retrying.
- **Passed** records the verified app commit and prompt. If `bootstrapRequired` is true, complete the baseline write prerequisites and obtain separate receipt-write authorization. [Record and read back the first receipt](#record-a-verified-receipt) before strict Release.

## Maintainer handoff

Record the go/no-go in [coaching acceptance #8](https://github.com/eranroseman/coach-jack/issues/8). Include the exact app and test SHA, prompt source and fingerprint, observed activation and revision, and model and providers. Link the [hosted and prompt evidence](run-hosted-tests-and-verify-releases.md#verify-a-release-attempt) by run and attempt, the two-session consent and cleanup results, and the dated [provider and retention verdict](https://github.com/eranroseman/coach-jack/issues/3). Distinguish failed checks from missing proof.

In [rollout rehearsal #11](https://github.com/eranroseman/coach-jack/issues/11), link that handoff, the baseline result and receipt, the rehearsal matrix and the [worker benchmark](run-hosted-tests-and-verify-releases.md#benchmark-hosted-browser-workers) verdict or blocker. Record production verification, receipt-write authorization and the arming decision separately.

Ask an independent reviewer to check passing and blocked examples against the exact attempts and the [hosted](../../scripts/hosted-release-evidence.mts) and [prompt](../../scripts/verify-prompt-evidence.mts) evidence. Retain redacted verdicts, identifiers, links, counts, and fixed failure reasons. Remove temporary `.local/` files after the check or handoff.

## Check a promotion

Under the `coach-jack-production` lock, the job revalidates the attempt's evidence, checks live state, and confirms the candidate remains eligible on remote `main`. Documentation-only descendants preserve eligibility.

1. Match the served marker and assets and the [active prompt](publish-and-roll-back-coaching-prompts.md#verify-the-activation) to the verified receipt. For a prompt-only release, confirm the receipt retains the prior deployed app SHA.
2. For an app change, confirm [decline migration](#carry-forward-historical-substitution-declines) proof in the receipt or the run summary and proof attempt.
3. If both changed, confirm the [transition check](run-hosted-tests-and-verify-releases.md#verify-a-release-attempt) covered the candidate app with the prior prompt on a separate deployment. Verify that the upload and static checks passed before prompt activation.

If any observation disagrees with the receipt, [reconcile live state](#recovery-and-verified-receipts).

## Authorized manual deployment

1. Complete the [manual production preflight](#manual-production-preflight) and confirm the Google callback, origin, provider settings, and invitations.
2. Run `npm run deploy:live` from a clean checkout of the accepted commit with an authorized Convex login or matching deployment key. Require a successful deploy. If the command cannot confirm revocation of a temporary key, reconcile the key in Convex before continuing.
3. Run any authorized [decline migration](#carry-forward-historical-substitution-declines). If the release includes a prompt change, [publish and verify the reviewed prompt](publish-and-roll-back-coaching-prompts.md#publish).
4. [Verify the served release, record the receipt and read it back](#record-a-verified-receipt).

### Carry forward historical substitution declines

For an authorized manual pass, first confirm the compatible app is deployed. Set `decision_deployment` to the exact `target` from `npm run prompt -- status --live`. Automated releases use the same [paged backfill](../../scripts/hosted-backfill.mts).

```sh
npx convex run planDeclines:backfill '{"paginationOpts":{"numItems":25,"cursor":null},"dryRun":true}' --deployment "$decision_deployment"
```

While `isDone` is false, pass `continueCursor` as `paginationOpts.cursor` and keep the same `dryRun` value. A pair may appear on multiple dry-run pages. Apply from a null cursor with `dryRun: false`, then replay the applied scan from the start. Record pages, eligible rows, and insertions for each scan. Confirm zero dry-run insertions, equal eligible and inserted counts on apply, and zero eligible rows and insertions on replay.

## Recovery and verified receipts

Complete the [manual production preflight](#manual-production-preflight). GitHub and Convex record app, prompt and receipt changes separately. A prior marker can coexist with an updated backend. Stop on unexplained drift or incompatible schema changes.

1. Compare the latest successful `production-verified` deployment (task `coach-jack-release`) with live `/release.json`, the served shell, activation history, and rejected candidate. For publication mismatches or failed prompt checks, consult the production job summary for both previous and observed activation and revision IDs.
2. Compare the latest [app attempt](../../scripts/release-receipt.mts) (`production-app-attempt`, task `coach-jack-app-attempt`) with the receipt's `resolvedAppAttemptId`. The workflow records and confirms the attempt before deploying. An unresolved attempt blocks prompt-only promotion and promotion of a different app SHA.
3. Check for a migration checkpoint on the attempt. If a checkpoint or receipt write is uncertain, compare live state with the original summary before writing again.

**Retry.** Confirm the original push remains eligible on `main` and get authorization to rearm. Rerun **all jobs** of that push to collect evidence for one attempt. A matching candidate marker lets the job reuse the upload. Reuse an advanced prompt only if its source, fingerprint, selection, and previous revision match approval. Its `gh-run-RUNID-ATTEMPT` review must come from the same run at the current or an earlier attempt. A matching verified receipt retains its rollback pointer.

**Rollback.** Keep automation disarmed. Use the last verified pair. If the rejected release already has a receipt, use its `previous` pair. For mixed releases, [restore the prior compatible prompt](publish-and-roll-back-coaching-prompts.md#roll-back) first. If the schema and prompt remain compatible, restore the app from a clean checkout of its recorded deployed SHA. Get separate authorization for incompatible or destructive recovery.

### Record a verified receipt

Use the authorized operator run for bootstrap or recovery. Before bootstrap, complete the [baseline write prerequisites](#automatic-rollout-and-baseline) and get receipt-write authorization.

1. Verify the served app with `verifyStaticRelease({siteUrl, appCommit})` from [live release health](../../scripts/live-release-health.mts). [Verify the observed activation](publish-and-roll-back-coaching-prompts.md#verify-the-activation) with the prompt operator.
2. In [release receipts](../../scripts/release-receipt.mts), create the repository's GitHub deployment API and recheck prior success with `readVerifiedRelease(api, target)`. Use `receiptSchema` to record the served and tested commits, active prompt identity and selection, and prior app and prompt in `previous` (null for bootstrap).
3. Retain verified backfill proof and the resolved attempt ID on prompt-only releases. Resolve a different pending SHA through authorized recovery that confirms the backend, served app, and active prompt. Include that attempt ID and its verified migration proof. Call `recordVerifiedRelease(api, receiptSchema.parse(receipt))` and read back the matching successful receipt before rearming.

## Shadow rollout rehearsal

Track access and outcomes in [rollout rehearsal #11](https://github.com/eranroseman/coach-jack/issues/11). Rehearse reviewed code on `main` in an authorized **isolated repository**. Disarm automation in both repositories, reserve a dedicated disposable Convex development deployment until cleanup, and restrict both GitHub environments to the isolated branch `main`.

- Configure the [hosted acceptance environment](run-hosted-tests-and-verify-releases.md#provision-the-acceptance-runner) for the disposable project.
- In `release-rehearsal`, set `REHEARSAL_REPOSITORY` to the exact isolated owner/repo and `REHEARSAL_CONVEX_TARGET` to the managed development deployment name. Store its scoped `dev:` key in `REHEARSAL_CONVEX_DEPLOY_KEY`.
- Install the `staticHosting` component so the workflow can confirm both hosting URLs. Configure a test `KILO_API_KEY`, matching `COACH_MODEL`, `SITE_URL`, and fictional `AUTH_GOOGLE_CLIENT_ID` and `AUTH_GOOGLE_CLIENT_SECRET`. Start with no active prompt or verified receipt for the deployment.

The [rehearsal workflow](../../.github/workflows/release-rehearsal.yml) writes isolated GitHub receipts and uses a fictional review ledger to exercise release validation.

From the isolated checkout, set `repo` to its owner/repo and `sha` to the full fixture commit. Push a passing fixture, wait for the run to finish, then push a fixture with an intentional local check failure. Find each run by its exact SHA and use its run ID and attempt.

```sh
gh run list -R "$repo" -w release.yml --event push --commit "$sha" --json databaseId,headSha,url
gh run watch -R "$repo" "$run"
gh run view -R "$repo" "$run" --attempt "$attempt" --json jobs,headSha,conclusion,url
GH_REPO="$repo" npm run verify:hosted -- --release "$run" "$attempt" "$sha"  # passing push only
```

For the passing push, confirm `web` and `browser-smoke` pass before `hosted`. Compare `prior-release-$attempt` with the expected snapshot, normally JSON null. For the failing push, confirm `hosted` skips and the workflow produces zero release artifacts. Confirm both pushes skip `evidence` and `production`. Restore a reviewed passing fixture for isolated recovery.

### Isolated deployment and recovery

Set `mode` for each dispatch and record its fixture SHA for retries. Identify the exact run and [watch it through completion](run-hosted-tests-and-verify-releases.md#track-a-workflow-attempt) with `GH_REPO` set to the isolated repository. Download the result for that attempt when available.

```sh
gh workflow run release-rehearsal.yml -R "$repo" --ref main -f mode="$mode"
gh run list -R "$repo" -w release-rehearsal.yml --event workflow_dispatch --commit "$sha" --json databaseId,createdAt,headSha,url
gh run download -R "$repo" "$run" -n "rehearsal-result-$attempt" -D ".local/rehearsal/$run/$attempt"
```

1. **Bootstrap.** Dispatch `bootstrap` on the baseline SHA. Check the served marker, active prompt, and receipt with `previous` null. Repeat and verify zero writes.
2. **Reject stale or incomplete evidence.** Dispatch `promote` and advance `main` to the reviewed mixed fixture while checks run. Confirm the newer commit supersedes the earlier one before any writes. On the mixed SHA, dispatch `wrong-attempt`, `missing-case`, `missing-criterion`, and `missing-transition` separately. Confirm each attempt retains the original receipt and makes zero app or prompt writes.
3. **Recover after deployment.** Dispatch `postcheck`. Expect failure after deployment and static verification, the prior receipt and a pending app attempt. Rerun only the writer with `gh run rerun -R "$repo" "$run" --job "$writer_job_id"`, then repeat with the numeric preflight job ID. Both must stop on earlier-attempt reusable checks. Preflight stops before provisioning.
4. **Recover a lost receipt response.** Rerun all jobs with `gh run rerun -R "$repo" "$run"`. Verify reuse of the deployed app, resolution of the pending attempt, zero replay insertions and one verified receipt despite the simulated lost response. Another full rerun must verify the same receipt. Recovery requires the original `rehearsal-details-1` fault record and matching live state. If the intended fault did not occur, reconcile state before a fresh dispatch.
5. **Rollback and publication mismatch.** Dispatch `rollback` on the same SHA. Check that it uses the observed activation for compare-and-set and the prior approval, restores the app from its lockfile, and records the new activation and restored marker in the receipt. Dispatch `publish-mismatch`, check the incident summary and confirm it retains the receipt, then rerun all jobs to reconcile publication. Roll back again. Exercise `receipt-response-lost` or a normal `promote`, rolling back between independent promotions.

Inspect `rehearsal-evidence-$attempt` and `rehearsal-result-$attempt` for release identity, disposable deployments, browser results, purge, and invitation revocation. Check `rehearsal-diagnostics-$attempt` for failures. Record attempt links, reusable check results, writes, the verified receipt, migration counts, and cleanup in #11. A pass requires all prerequisites and confirmed cleanup. Retire the disposable deployment and credentials after final readback.
