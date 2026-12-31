# Publish and roll back the coaching prompt

Use the [prompt operator](../../scripts/coach-prompt-operator.mjs) for standalone publication or rollback. It stages both sections of [the coaching prompt](../../prompts/coach-system.md) as one revision. Run it with Node.js 24, the installed Convex CLI, and an authorized login or deployment-scoped `CONVEX_DEPLOY_KEY` from the secret environment. The [release workflow](deploy-and-recover-coach-jack.md#check-a-promotion) handles automatic promotion.

## Confirm the deployment and stage

For production, [disarm automation, drain jobs and confirm the live binding](deploy-and-recover-coach-jack.md#verify-the-production-baseline), then use `--live` on every prompt command. The examples use a fictional deployment and fixture IDs.

Set `source_commit` to the accepted full commit SHA. Check the configured selection and active revision before staging.

```sh
npm run prompt -- status --target fictional-otter-123
npm run prompt -- stage --target fictional-otter-123 --source "$source_commit"
```

Stage reads the committed template. Check the returned revision ID, source commit, fingerprint, and byte length. To page through activation history, pass the current page's oldest sequence to `status` with `--before-sequence`.

## Publish

Complete [hosted acceptance and release checks](run-hosted-tests-and-verify-releases.md#verify-a-release-attempt) for the staged fingerprint, model, and provider set. Use a review ID that points to the evidence. Supply `--pass` after every required case passes and `--confirm-compatible` after checking the app's tool contract and consent. Set `--expect` to the activation ID from `status`, or `none` if `active` is null. Separate provider names with commas.

```sh
set -e
result=$(npm run --silent prompt -- publish --target fictional-otter-123 \
  --revision fixture-revision-a --expect none --request-id fixture-publish-a \
  --operator fixture-operator --pass --review gh-run-12345-1 \
  --evaluated-fingerprint 2cbc3d42715d3a313e27f8bc71a7ded2917907b44d469462c23165e10bc6ce28 \
  --evaluated-model fixture/model --evaluated-providers fixture-provider \
  --confirm-compatible)
```

If you lose an activation response, retry with the same request ID and arguments. If the expected activation changed, refresh `status` and reconcile it before sending new arguments with a fresh request ID.

## Verify the activation

Verify the activation ID from publication or rollback. On a new live deployment, finish this check before serving Coach.

```sh
activation=$(printf '%s' "$result" | node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).activationId')
npm run prompt -- verify-live --target fictional-otter-123 --expect "$activation"
```

`verify-live` checks the current approval, activation, configured model and providers, and stored fingerprint. It renders the template for the current UTC date and requires a complete reply to a synthetic Kilo prompt with no conversation history or tools. Compare the returned deployment, activation ID, revision ID, and fingerprint with the expected release. Record only those identifiers and the verdict. Run signed-in Coach turns and OAuth checks in [disposable acceptance](run-hosted-tests-and-verify-releases.md#test-the-app-on-a-disposable-deployment).

## Roll back

Use the prior verified receipt for rollback. Recheck `status` and [reconcile the observed activation](deploy-and-recover-coach-jack.md#recovery-and-verified-receipts). Set `--expect` to the current activation ID and `--reuse-approval` to the earlier approved activation ID. Confirm the approval covers the retained revision and current model and providers. Check the revision against the deployed app. If you cannot reuse approval, reevaluate the earlier source and publish with fresh evidence.

```sh
set -e
result=$(npm run --silent prompt -- rollback --target fictional-otter-123 \
  --revision fixture-revision-a --expect fixture-active-b \
  --request-id fixture-rollback-a --operator fixture-operator \
  --reuse-approval fixture-activation-a --confirm-compatible)
```

[Verify the new activation](#verify-the-activation). If a missing revision blocks `status` or verification, reconcile the deployment in the Convex dashboard before writing again. For production, [record and read back the verified receipt](deploy-and-recover-coach-jack.md#record-a-verified-receipt) before rearming.
