# Publish and roll back the coaching prompt

The [prompt operator](../../scripts/coach-prompt-operator.mjs) publishes both sections of [the coaching prompt](../../prompts/coach-system.md) as one revision. Use Node.js 24, the installed Convex CLI and an authorized Convex login or a deployment-scoped `CONVEX_DEPLOY_KEY` from the secret environment.

## Confirm the deployment and stage

The examples use a fictional deployment and fixture IDs. For production, [disarm automation, drain jobs and confirm the exact live binding](deployment-and-recovery.md#verify-the-production-baseline) before manual operations. Replace `--target fictional-otter-123` with `--live` for every production command. Keep a single authorized writer.

```sh
npm run prompt -- status --target fictional-otter-123
npm run prompt -- stage --target fictional-otter-123 --source HEAD
```

Use `status` with `--before-sequence <sequence>` to page through activation history. Stage reads committed bytes from the selected Git revision, defaulting to `HEAD`. Pin `--source` to the exact accepted commit for release. Check the staged revision ID, source commit, SHA-256 fingerprint and byte length.

## Publish

Complete [hosted acceptance](hosted-acceptance.md) and the [release checks](../evals.md#recommended-release-checks) for the staged fingerprint, model and provider set. Link the review identifier to the evidence. Supply `--pass` only after all required cases pass and `--confirm-compatible` only after checking the tool contract and consent. Use the current activation ID from `status` for `--expect`, or `none` on first publication. Separate multiple provider names with commas.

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

On a new live deployment, complete verification before serving Coach. If a response is lost, retry the identical request ID and arguments. If the activation changed, refresh `status`, reconcile the change and use a new request ID for a changed submission.

## Verify the activation

`verify-live` checks that the activation is current, the model and providers match, and the stored bytes match the revision fingerprint. It renders the template with the UTC date and requires a nonempty reply to one synthetic Kilo request. The check opens no session, creates no record and sends no history or tools. Keep signed-in Coach turns and Google redirect and callback testing on disposable deployments.

Confirm the returned deployment, activation ID, revision ID and fingerprint match the expected release. Keep templates, private upload URLs, credentials, requests and replies out of evidence.

Under the production lock, the [release operator](../../scripts/promote-prompt.mts) checks the live activation and revision against the verified receipt and the configured selection against approval. It verifies an already matching activation directly. Otherwise it stages the approved commit, checks the fingerprint and publishes against the prior activation. The review, target, expected activation and staged revision determine the request ID.

## Roll back

If verification fails after publication, keep the prior verified receipt as the rollback reference. Recheck live status and [reconcile the observed activation](deployment-and-recovery.md#recovery-and-verified-receipts) before another write. Use the observed current activation for `--expect` and an earlier approval for the retained revision and current model selection for `--reuse-approval`. If fresh evidence is required, evaluate the earlier source again and publish its staged revision with the new proof.

```sh
set -e
restored=$(npm run --silent prompt -- rollback --target fictional-otter-123 \
  --revision fixture-revision-a --expect fixture-active-b \
  --request-id fixture-rollback-a --operator fixture-operator \
  --reuse-approval fixture-approved-a --confirm-compatible)
activation=$(printf '%s' "$restored" | node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).activationId')
npm run prompt -- verify-live --target fictional-otter-123 --expect "$activation"
```

Verify the **new** activation returned by rollback. If a revision row was manually deleted, use the Convex dashboard for operator recovery. Follow the [receipt procedure](deployment-and-recovery.md#record-a-verified-receipt) before rearming production.
