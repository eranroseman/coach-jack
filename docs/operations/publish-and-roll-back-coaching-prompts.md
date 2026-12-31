# Publish and roll back the coaching prompt

Use the prompt operator to [stage and publish](#confirm-the-deployment-and-stage) or [roll back](#roll-back) a standalone revision. Run it with Node.js 24, the installed Convex CLI, and an authorized login or deployment-scoped `CONVEX_DEPLOY_KEY` from the secret environment. For automatic promotion, follow [deployment and recovery](deploy-and-recover-coach-jack.md#check-a-promotion). [Prompt operator](../../scripts/coach-prompt-operator.mjs)

## Confirm the deployment and stage

For production, complete the [manual production preflight](deploy-and-recover-coach-jack.md#manual-production-preflight) and use `--live` in place of the example `--target` option on every prompt command. The examples use a fictional deployment and fixture IDs.

Set `source_commit` to the accepted full commit SHA. Check the target, configured selection and active revision before staging.

```sh
npm run prompt -- status --target fictional-otter-123
npm run prompt -- stage --target fictional-otter-123 --source "$source_commit"
```

Stage reads both sections of the committed template as one revision. Require the accepted source commit and retain the returned revision ID, fingerprint, and byte length for publication. To page through activation history, pass the current page's oldest sequence to `status` with `--before-sequence`. [Coaching prompt](../../prompts/coach-system.md)

## Publish

1. Complete [hosted acceptance and release checks](run-hosted-tests-and-verify-releases.md#verify-a-release-attempt) for the staged fingerprint, model, and provider set. Supply `--pass` after every required case passes and use a review ID that points to the evidence.
2. Check the app's tool contract and consent before supplying `--confirm-compatible`. Refresh `status` and set `--expect` to the current activation ID or `none` if `active` is null.
3. Publish the staged revision with a request ID. Separate provider names with commas.

```sh
set -e
result=$(npm run --silent prompt -- publish --target fictional-otter-123 \
  --revision fixture-revision-a --expect none --request-id fixture-publish-a \
  --operator fixture-operator --pass --review gh-run-12345-1 \
  --evaluated-fingerprint 2cbc3d42715d3a313e27f8bc71a7ded2917907b44d469462c23165e10bc6ce28 \
  --evaluated-model fixture/model --evaluated-providers fixture-provider \
  --confirm-compatible)
```

[Verify the new activation](#verify-the-activation).

## Verify the activation

Verify the activation ID from publication or rollback. On a new live deployment, finish this check before serving Coach.

```sh
activation=$(printf '%s' "$result" | node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).activationId')
npm run prompt -- verify-live --target fictional-otter-123 --expect "$activation"
```

`verify-live` checks the current approval, activation, configured model and providers, and stored fingerprint. It renders the template for the current UTC date and requires a complete reply to a synthetic Kilo prompt with no conversation history or tools. Require the returned deployment, activation ID, revision ID, and fingerprint to match the expected release. Record only those identifiers and the verdict. Run signed-in Coach turns and OAuth checks in [disposable acceptance](run-hosted-tests-and-verify-releases.md#test-the-app-on-a-disposable-deployment).

If an activation response or revision is missing, [reconcile the activation](#reconcile-an-uncertain-activation). For a standalone production change, [record and read back the verified receipt](deploy-and-recover-coach-jack.md#record-a-verified-receipt) before rearming.

## Roll back

1. Use the prior verified receipt. For production, [reconcile the observed activation](deploy-and-recover-coach-jack.md#recovery-and-verified-receipts).
2. Check the retained revision against the deployed app. Confirm its approval covers the current model and providers. If approval is stale, reevaluate the earlier source and [publish](#publish) with fresh evidence.
3. Refresh `status` and set `--expect` to the current activation ID and `--reuse-approval` to the earlier approved activation ID.

```sh
set -e
result=$(npm run --silent prompt -- rollback --target fictional-otter-123 \
  --revision fixture-revision-a --expect fixture-active-b \
  --request-id fixture-rollback-a --operator fixture-operator \
  --reuse-approval fixture-activation-a --confirm-compatible)
```

[Verify the new activation](#verify-the-activation).

## Reconcile an uncertain activation

- **Lost response.** Retry publication or rollback with the same request ID and arguments.
- **Activation changed.** Refresh `status` and reconcile the observed activation before sending new arguments with a fresh request ID.
- **Revision missing.** Reconcile the deployment in the Convex dashboard if a missing revision blocks `status` or verification.
