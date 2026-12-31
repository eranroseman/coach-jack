# Coach Jack architecture

Coach Jack is an invite-only pilot for individual coaching. React and Vite serve **Coach**, **Week**, and **Settings** through Convex Static Hosting. Convex owns the private coaching record shared across devices. The pilot starts with new records. Native apps, shared coaching records, external MCP access, local record migration, and CSV or connected health imports are outside its scope.

## Account access and consent

[Convex Auth](../convex/auth.ts) stores the verified Google email on the user row. [Pilot admission](../convex/pilot.ts) matches that address to the server-managed invitation list. Record ownership uses the authenticated account ID. Each operation checks access to the active record, including coach tools, proposal decisions, and scheduled reminders. Revoking an invitation blocks an existing session's access and suppresses future mail.

The [privacy notice](../web/Consent.tsx) explains hosted storage, tab-local chat, and the information sent to Kilo AI Gateway and its serving provider. The person confirms the displayed model and provider set along with their time zone before starting a record. A repeated start returns the same active record. A new record after deletion requires a new agreement and gets a new ID.

[The record module](../convex/records.ts) supplies the same model and provider selection to the notice and the [gateway adapter](../convex/coach.ts). A change to the model or the allowed provider set requires consent to continue coaching chat. Provider order alone has no effect. Consent is shared across devices, and **Week** and **Settings** remain available while chat waits for agreement. Gateway requests deny provider data collection and disable fallbacks. The [pilot runbook](coach-jack-pilot.md#run-hosted-acceptance) covers evidence for actual routing and retention.

The privacy notice also needs to cover any configured backup retention. The December 29, 2026 check of the bound `s16` deployment found no configured schedule and zero listed snapshots. [Convex backup settings](https://docs.convex.dev/database/backup-restore)

## Weekly plan views

[The weekly module](../convex/weekly.ts) calculates each planned activity's outcome from its latest agreed details and any linked outing. A plan contributes to adherence in its latest agreed week, even with a flexible day. Its source week shows a move out. Completed activities count once by the date they happened. See the [outcome and measurement rules](progress.md).

| View                       | Facts it exposes                                                    |
| -------------------------- | ------------------------------------------------------------------- |
| Week                       | The person's plan, moves out, outcomes, totals and editable outings |
| Coach summary              | Totals, outcomes, move count and facts for plan and link decisions  |
| Weekly check-in            | Totals, adherence, outcomes and changes to agreed timing            |
| Planned activity follow-up | Planned activity ID, date, local time and outcome                   |

Each authorized operation selects its own fields. **Week** supplies the private notes and editing details. The check-in compares the original and agreed timing across week, date, local time, and schedule, including a move when the day is open. Reversing the change clears the difference. Duration has its own meaning. The check-in joins saved responses to that view. Follow-up reads the relevant plans and their linked outcomes without calculating activity totals.

## Conversation and recovery

The browser keeps the transcript in tab memory. The [conversation hook](../web/useConversation.ts) sends bounded recent context from the current conversation. It hides protected results during an access recheck and clears them on sign-out, revoked access, or replacement of the record. Another device starts its own conversation with access to the same saved coaching facts. Operational logs and release evidence exclude messages and coaching record contents.

[Turn reservation](../convex/coachTurns.ts) binds the record, conversation and turn IDs to the consent version and the active [prompt revision](../convex/coachPrompts.ts). The tab gives each send an increasing sequence and reuses it on retry. The sequence prevents a delayed older send from displacing a newer one. Other tabs keep their own turns.

Coach starts each turn read-only so an activity log status question leaves any pending draft or proposal available. To draft or update the record, the model takes an extra step to request access. The server checks that the turn is the latest and consent is current, then grants access and supersedes any earlier review in one transaction.

Before each gateway call, the server checks the current invitation, record, turn, and consent against the selection it will use. Coach tools also require authorized access and a running turn. A consent change stops further requests and tool writes, and the app suppresses a late reply. Already committed activity log confirmations and any pending proposal are still available while record access remains valid. When consent resumes, earlier messages stay visible in the tab and the next send starts fresh model context in the same tab order.

Coach prepares an editable [activity log draft](../web/ActivityLogDraft.tsx) in the current tab. Reload, sign-out, loss of access or record deletion clears it. **Save activity** commits the reviewed rows and ordinary matches together. Fallback and substitution links require separate approval. A changed match leaves the batch editable for correction or unlinking. An uncertain save locks the batch for an identical retry. After reload, check **Week**.

An active record can accept the reviewed save even if chat consent changes. With current consent, a requested progress report, plan review or check-in continues in a separate read-only phase using fresh facts, the same turn and its pinned revision. The answer replaces the invitation to review. A failed read retries only that phase. Renewing consent starts fresh context without replaying the earlier message.

The browser observes the reserved turn and shows each saved activity confirmation once. A late removal updates any visible confirmation for that activity. A pending proposal becomes visible after the turn completes or fails. **Stop waiting** pauses observation and preserves visible confirmations while the turn continues. Retrying uses the original turn identity and requires the original consent. Only an unreserved send can start initial inference on retry. The receipt query and a duplicate send return the same saved effects. The original reply stays out of storage and can appear once if it still matches the tab's latest send.

## Proposals and record changes

[The proposal module](../convex/proposals.ts) stores the exact change, reason and versions of affected weeks. A running turn with access to update the record can offer one change. Repeating the same offer returns it. A pending proposal can be decided after the reply succeeds or fails. The browser sends the proposal ID and the person's decision. The receipt subscription checks proposal freshness against the current facts. A stale view keeps the card visible with a fresh-review message and removes its decision controls. The proposal can remain pending in storage until superseded or decided. The decision transaction checks record ownership, the turn that owns the pending review, proposal state and the same freshness conditions before applying the change and closing the proposal. A decision that arrives after the facts change records a stale outcome and leaves the plan intact. A repeated decision returns the saved outcome.

When the browser observes that a newer turn has been granted access, it removes the superseded card even if activity log confirmations are identical. Decision feedback stays on the card while it is visible and moves to the originating turn if the card is superseded. A newer proposal keeps its own status. An unconfirmed decision offers an explicit retry with the same proposal ID, choice and any reviewed change kind. The conversation keeps the attempt and outcome in tab memory, separate from model context. When a focused choice or retry control disappears from the visible card, focus moves to its feedback.

[Completed activity operations](../convex/activities.ts) share validation between the form and Coach. They save a normalized entry and the submission record in one transaction. Retrying a submission returns the same activity log confirmation. Two submissions for identical outings get distinct entries and stable labels. An edit preserves the entry's identity and checks its version. The [coaching instructions](../prompts/coach-system.md#match-a-saved-entry-or-change-a-plan) describe when a person can link an outing or decide on a substitution. Replacing or removing a plan link keeps the completed activity.

The shared record operations continue the local plugin's [record design](https://github.com/eranroseman/physical-activity/blob/0357a6710688e1642a3f8ab3ab8b3026378b1a55/docs/adr/0004-shared-record-operations.md).

The record module updates the deletion revision and counts in the same transaction as a record change. New activity entries get distinct stable entry numbers, including within an atomic batch. Changed coaching facts, preferences, postponements, consent, and proposal decisions invalidate an earlier deletion preview. Identical retries and reminder delivery updates leave the preview valid. Week versions are independent, so a private note edit can invalidate the deletion preview while leaving a proposal actionable.

In **Settings**, confirmation checks the active record ID and preview revision before retiring the record and scheduling bounded cleanup. A stale confirmation refreshes the preview and waits for another explicit confirmation. Retirement makes prior approvals, submissions and reminder jobs ineligible immediately.

## Reminders

Email is opt-in. The person chooses a [schedule and time zone](progress.md#reminder-preferences). A planned activity requires a date and uses its agreed local time or the configured fallback reminder time. A daylight-saving gap advances the slot by the gap, and a repeated hour uses its first occurrence.

[The reminder cron](../convex/crons.ts) checks the due index every minute. Before sending, [delivery preparation](../convex/reminders.ts) checks the current invitation, verified address, active record, preferences, plan, outcome, and postponements. One generic email with an app link can cover coincident invitations. If a planned activity stops qualifying before reservation, an eligible weekly invitation can still be sent.

[The delivery action](../convex/reminderDelivery.ts) sends the reserved request to Resend with a stable idempotency key. A retry rechecks eligibility for that exact request and ends within the due slot and the provider's deduplication window. Provider acceptance marks the delivery sent. Ambiguous attempts that cannot be retried safely are recorded for review.

## Verification

The [contributor checks](../CONTRIBUTING.md) cover deterministic behavior with fictional records and simulated services. The [pilot runbook](coach-jack-pilot.md) and [coaching acceptance cases](evals.md) cover disposable hosted deployments, remaining external checks, and the evidence required for release.
