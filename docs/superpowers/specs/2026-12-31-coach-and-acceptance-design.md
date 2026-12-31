# Coach review recovery and acceptance evidence

The architecture review of `433e393` identified two differences people can see. A proposal's controls can outlive the review when the tab receives two running updates. A confirmed browser failure can disappear from a comparison when another case has no final result. The eight decisions below cover those defects and the two places where different callers follow different rules for the same work.

## Scope and verification

- Use Node.js 24 and the existing lockfile.
- Use fictional accounts and disposable records.
- Keep coaching data, captured model requests and replies, credentials and browser session files out of Git and review artifacts.
- Keep the existing access checks, independent release verification and cleanup requirements. No live deployment, production data, new provider binding or prompt change is needed to verify these changes.

The [glossary](../../../GLOSSARY.md) defines the coaching terms. The [architecture guide](../../architecture.md#conversation-and-recovery) describes current access and recovery rules. The [coaching checks](../../evals.md#recommended-release-checks) and [pilot runbook](../../coach-jack-pilot.md#maintainer-handoff) describe the evidence consumers.

Each plan can ship separately. Start with proposal recovery, where the UI test harness reproduced the race. The browser and prompt plans touch different decisions in `scripts/run-hosted-acceptance.mjs`. Integrate their runner edits sequentially and rerun both sets of checks when they meet. The earlier 365 passing tests describe the baseline only.

## Proposal recovery

[Implementation plan](../plans/2026-12-31-proposal-recovery.md) · Decisions Q1, Q5 and Q6

**Q1. A newer turn gains permission to change the coaching record.** The tab must hide the previous proposal's controls immediately, whether it saw the earlier read-only update or first observed the grant. A second running update can change review ownership even if it adds no activity log confirmations. An activity log status question alone preserves a pending review. A stale proposal stays visible with a fresh-review message and no decision controls.

If the person already clicked Accept or Decline, only the server knows which action committed first. Keep ordinary decision feedback on the visible card. If another turn displaces that card, show the confirmed outcome once on the originating coaching turn. A delayed acceptance can have succeeded. A decision submitted after the grant can return the superseded outcome. Neither result may alter a newer proposal.

**Q5. The response is lost.** Show that the decision is unconfirmed and offer an explicit retry of the identical submission, including the same proposal, choice and any reviewed change kind. Never resubmit automatically. The retry may recover a committed outcome or complete the original request if it is still eligible. Prevent duplicate clicks.

**Q6. Conversation recovery owns decision state.** Keep the attempt, retry and confirmed result in tab memory, separate from the context sent to the model. The card owns presentation and keyboard focus. Preserve an accessible result when controls disappear. A pause in consent to continue coaching chat leaves existing record access intact. Hide protected content during an access recheck and clear it on revocation, sign-out or record replacement. Late replies cannot bring it back. Leave activity log save and continuation recovery unchanged.

## Turn reservation

[Implementation plan](../plans/2026-12-31-read-only-turns.md) · Decision Q2

**Q2. Every new coaching turn starts read-only.** A new reservation can disqualify earlier inference while leaving the current review and its eligible continuation available. Only a successful grant to the latest running turn with current consent supersedes an earlier review. The ownership transfer and retirement belong in one transaction.

The production caller already follows this order. Remove the alternate writable reservation used by tests. A shared fixture for tests needing write access must perform the real reservation and grant for a fresh turn. Authorization tests exercise the steps separately. Duplicate reservations recover existing results without granting again or incrementing the deletion preview revision twice. Preserve stored turns, pinned prompt and date, sequence checks and duplicate recovery. No schema migration is needed.

## Browser evidence

[Implementation plan](../plans/2026-12-31-browser-evidence.md) · Decisions Q3 and Q7

**Q3. Preserve a known failure when another required result is missing.** Rehearsal and comparison must use the same observed browser facts. With verified identity, closing checks and cleanup, a required final failure alongside missing browser proof yields `failed`. Unverified identity, unavailable closing proof or unknown cleanup blocks qualification while retaining observed failures. An observed identity mismatch remains a failed check. Keep all independent checks for the precise run attempt and coaching case inventory.

| Required final observations                            | Browser finding                          | Release evidence                                                                                     |
| ------------------------------------------------------ | ---------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Failure or timeout plus a missing result               | Keep the failure and identify the gap    | Withhold                                                                                             |
| Failure or timeout without valid duration              | Keep the failure and flag the timing gap | Withhold                                                                                             |
| Only missing, skipped, interrupted or unusable results | Insufficient proof                       | Withhold                                                                                             |
| Earlier failure followed by a final pass               | Count the retry separately               | Eligible only if every required case passes exactly once with valid timing and all other checks pass |

**Q7. Report gaps separately.** Retain required case names and fixed reasons for absent or empty results, duplicate entries, unusable status and invalid timing. Never invent a duration. Ignore optional titles and raw error text. Local smoke can still judge a final status without timing. The independent verifier and strict release artifact format stay intact.

## Prompt evaluation

[Implementation plan](../plans/2026-12-31-prompt-evaluation.md) · Decisions Q4 and Q8

**Q4. One evaluation module owns evidence assembly and case verdicts.** Both modes match each coaching turn to the right account, conversation, record, turn and pinned revision. Enforce the existing phase order, tool rules, coverage and branch counts. A demonstrated assertion failure remains `failed` when later evidence is missing. Missing proof alone is `blocked`. Preserve case identity, stage and approved reasons. The separately tested `failed-summary-retry` case has zero coaching turns, retains all three possible outcomes and receives no conduct review.

**Q8. Evaluate each completed case before starting the next.** Strict release stops at the first unsuccessful case. Comparison continues independent cases after confirmed teardown and returns one outcome for each of the 31 case IDs. Abort or failed cleanup stops further work. Preserve completed failures, mark unrun cases blocked and always attempt cleanup. Keep browser shutdown, fixture purge and closing checks independent of the case verdict.

Before review, verify the complete set across cases and pilot fixtures in memory. Reject reused accounts, duplicate response IDs, unmatched turns and revision drift. Submit the combined evidence once, verify observed routes before conduct review and keep reviewer calibration and provider policy checks. An unavailable route binding continues to stop strict release before provisioning and leaves comparison conduct blocked. Keep strict evidence version 1 and case contract version 2. Final publication still requires independent verification, exact identity and activation readback, and confirmed cleanup.
