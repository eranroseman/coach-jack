# Replace the coaching browser runner with Playwright Test

The coaching suite runs signed-in scenarios through a custom Chromium launcher and case loop. Move the 30 browser cases to native Playwright Test specs so the hosted launcher can retire both functions. Keep the exact [coaching case catalog](../../../scripts/prompt-case-coverage.mts), including the offline failed-summary retry, and preserve [hosted release qualification](../../operations/run-hosted-tests-and-verify-releases.md#verify-a-release-attempt).

## Approaches

- **Launcher-owned cancellation cleanup** is the chosen approach. Playwright owns scenario execution and ordinary signed-in deletion. The launcher uses the existing [fixture purge](../../../scripts/run-hosted-acceptance.mjs#L991) on cancellation, including when the worker exits without a [JSON report](../../../scripts/run-hosted-acceptance.mjs#L282).
- **Worker-owned cancellation cleanup** would forward signals so the Playwright worker could open a signed-in session, delete the coaching record, and report cleanup. The pilot returned cleanup evidence on `SIGINT`. In isolated probes, direct `SIGTERM` and `SIGHUP` ended the runner before it could report cleanup. Supporting those signals in the worker would require additional browser lifecycle code.

## Execution and evidence

Run coaching specs serially with one worker and zero retries. Give each case a fresh fictional account and disposable coaching record. Use the existing deployment-scoped access for the in-case fixture snapshot and private capture queries. Keep reviewer and route-reader credentials in the trusted launcher and give Chromium only the environment it needs to run.

Each spec attaches its synthetic browser observations, case outcome, and cleanup status to the temporary Playwright JSON report. Include the record, conversation, and turn references needed to match observations. Use the trusted launcher to [read and match authoritative tool captures](../../../scripts/prompt-evals.mts#L498) and to [verify serving routes before conduct review](../../../scripts/verify-prompt-evidence.mts#L363). Keep raw serving-route records and identifiers in memory, apply [the data-handling rules](../../../AGENTS.md#data-handling), and publish the existing redacted release evidence. Remove the temporary report with the staged run directory after collecting evidence or attempting cleanup.

## Verdicts and cleanup

- Require the expected case IDs, branch and turn counts, matched evidence, and confirmed cleanup for a pass. Missing or incomplete proof blocks qualification. Preserve an observed assertion failure even when subsequent evidence or cleanup is missing.
- Ordinary diagnostics and strict Release stop at the first failed or blocked coaching case. Prompt comparison may continue to an independent case after confirmed teardown. Stop when teardown cannot be confirmed, and mark unrun cases blocked.
- On `SIGINT`, `SIGTERM`, or `SIGHUP`, stop scheduling cases and wait for the Playwright run and its worker processes to stop before purging. The launcher revokes invitations and verifies removal of fictional coaching records and private projections with the existing purge. An interrupted attempt stays blocked from qualification even after successful cleanup. Keep any failed case verdicts already supported by evidence. A missing report still triggers purge.
- In scenarios that exercise the person’s ability to delete a coaching record, verify deletion through the UI as part of the case.

## Migration gate

Run `consent-first-log` first on the disposable local app with the scripted gateway. Use a separate fictional account for each trial. Prove that the temporary JSON report reaches the launcher, that the launcher matches the turn to authoritative capture, and that a log draft leaves the coaching record unchanged until approval. Confirm exactly one logged walk and verified deletion.

Exercise an observed assertion failure followed by missing evidence, a missing-capture case without an observed failure, and cancellation on `SIGTERM` and `SIGHUP`. Verify the original failed verdict survives, missing evidence blocks qualification, and the launcher verifies purge after the worker exits. Use a following case to prove that comparison can continue after a clean failure and stops after unconfirmed teardown.

Port the remaining cases after the gate holds. Verify the full catalog in the current hosted diagnostic and comparison paths. Exercise strict conduct-review wiring with controlled evidence and follow the release runbook for a live qualification attempt. Remove the custom coaching browser launcher and case loop after the existing entry points use the native suite and the checks agree. Stop at the pilot if matching the contract requires rebuilding the custom browser loop around Playwright.
