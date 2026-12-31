# Coach Jack architecture

Coach Jack is an invite-only pilot for individual physical activity coaching. Convex Static Hosting serves the React and Vite app with three views, **Coach**, **Week** and **Settings**. Convex stores each person's private [coaching record](../GLOSSARY.md#coaching-record-and-consent) across devices. Native apps, shared coaching records, external MCP access and imports from CSV or connected health services are outside the pilot.

## Account access and consent

[Convex Auth](../convex/auth.ts) stores the verified Google email on the user row. [Pilot admission](../convex/pilot.ts) matches that address to the server-managed invitation list. Record ownership uses the authenticated account ID. Each operation checks access to the active record, including coach tools, proposal decisions, and scheduled reminders. Revoking an invitation blocks an existing session's access and suppresses future mail.

The [privacy notice](../web/Consent.tsx) explains hosted storage, tab-local chat, and the information sent to Kilo AI Gateway and its serving provider. The person confirms the displayed model and provider set along with their time zone before starting a record. A repeated start returns the same active record. A new record after deletion requires a new agreement and gets a new ID.

[The record module](../convex/records.ts) supplies the same model and provider selection to the notice and the [gateway adapter](../convex/coach.ts). A change to the model or the allowed provider set requires consent to continue coaching chat. Provider order alone has no effect. Consent is shared across devices, and **Week** and **Settings** remain available while chat waits for agreement.

Gateway requests deny provider data collection and disable fallbacks. [Hosted acceptance](operations/hosted-acceptance.md#verify-provider-routing-and-retention) covers evidence for actual routing and retention. The privacy notice must also cover any configured [backup retention](https://docs.convex.dev/database/backup-restore).

## Weekly action plan views

The pilot [keeps planned and completed actions distinct](adr/0003-planned-and-completed-activities.md). [The weekly module](../convex/weekly.ts) applies the same [status rules](progress.md#planned-action-status) and [measures](progress.md#measures) across views. Each authorized operation selects the fields it needs.

| View                       | Facts it exposes                                                    |
| -------------------------- | ------------------------------------------------------------------- |
| Week                       | The person's plan, moves out, outcomes, totals and editable outings |
| Coach summary              | Totals, outcomes, move count and facts for plan and link decisions  |
| Weekly check-in            | Activity totals, plan progress and changes to agreed timing         |
| Planned activity follow-up | Planned activity ID, date, local time and outcome                   |

**Week** supplies private notes and editing details. Coach can report the same progress without receiving those notes. Follow-up reads the relevant plans and their linked outcomes without calculating activity totals.

A [rescheduled action](../GLOSSARY.md#activity-and-progress) keeps its identity and original schedule. The check-in includes saved responses and exposes `originalTiming` when the agreed week, date, local time or schedule differs from the original. Moving an action to another week counts as a timing change even with the day open. Changing duration alone leaves timing unchanged. Restoring the original timing clears the field.

## Conversation and recovery

The browser keeps the transcript in tab memory. The [conversation hook](../web/useConversation.ts) sends bounded recent context from the current [coaching conversation](../GLOSSARY.md#coaching-conversations). It hides protected results during an access recheck and clears them on sign-out, revoked access, or replacement of the record. Another device starts its own conversation with access to the same saved coaching facts. Operational logs and release evidence exclude messages and coaching record contents.

### Prompt and tools

The [Coach view](../web/Coach.tsx) sends each message to a [Convex action](../convex/coach.ts). The action loads the active [prompt revision](../convex/coachPrompts.ts), fills in the local date and week, and supplies tool instructions and the tools available for that turn. If it cannot load the prompt, chat pauses. [ADR 0006](adr/0006-expert-editable-coaching.md) explains which instructions a coaching expert can change through [prompt publishing](operations/prompt-publishing.md).

### Turn ownership and consent

[Turn reservation](../convex/coachTurns.ts) binds the record, conversation and turn IDs to the consent version and the active prompt revision. The tab gives each send an increasing sequence and reuses it on retry. The sequence prevents a delayed older send from displacing a newer one. Other tabs keep their own turns.

Coach starts each turn read-only so a [log status question](../GLOSSARY.md#activity-and-progress) leaves any pending draft or proposal available. To draft or update the record, the model requests access. The server checks that the turn is the latest and consent is current, then grants access and supersedes any earlier review in the conversation in one transaction.

Before each gateway call, the server checks the current invitation, record, turn, and consent against the selection it will use. Coach tools also require authorized access and a running turn. A consent change stops further requests and tool writes, and the app suppresses a late reply. While record access remains valid, the person can still see past log confirmations and any pending proposal. When consent resumes, earlier messages stay visible in the tab and the next send starts fresh model context in the same tab order.

### Reviewing a log draft

Coach prepares an editable [log draft](../web/ActivityLogDraft.tsx) in the current tab. The pilot labels this **Activity log draft**. Reload, sign-out, loss of access or record deletion clears it. **Save activity** commits the reviewed rows together with any matches marked **Ordinary attempt**. Fallback and substitution links require separate approval. A changed match leaves the batch editable for correction or unlinking. An uncertain save locks the batch for an identical retry. After reload, check **Week**.

An active record can accept the reviewed save even if chat consent changes. With current consent, a requested progress report, plan review or check-in continues in a separate read-only phase using fresh facts, the same turn and its pinned revision. The answer replaces the invitation to review. A failed read retries only that phase. Renewing consent starts fresh context without replaying the earlier message.

### Recovering a reply

The browser observes the reserved turn and shows each log confirmation once. A late removal updates any visible confirmation for that activity. A pending proposal becomes visible after the turn completes or fails. **Stop waiting** pauses observation and preserves visible confirmations while the turn continues.

Retrying uses the original turn identity and requires the original consent. Only an unreserved send can start initial inference on retry. The receipt query and a duplicate send return the same saved effects. The original reply stays out of storage and can appear once if it still matches the tab's latest send.

## Proposals and record changes

[The proposal module](../convex/proposals.ts) stores the exact change, reason and versions of affected weeks. A running turn with access to update the record can offer one change. Repeating the same offer returns it. The person can decide on the pending proposal after the reply succeeds or fails.

The receipt subscription checks the proposal against the current facts. A stale card remains visible with a message asking for a fresh review and its decision controls removed. The proposal can remain pending in storage until superseded or decided.

The browser sends the proposal ID and the person's decision. The decision transaction checks record ownership, the turn that owns the pending review, proposal state and the same freshness conditions before applying the change and closing the proposal. A decision that arrives after the facts change records a stale outcome and leaves the plan intact. A repeated decision returns the saved outcome.

When the browser observes that a newer turn has been granted access, it removes the superseded card even if log confirmations are identical. Decision feedback stays on the card while it is visible and moves to the originating turn if the card is superseded. A newer proposal keeps its own status.

An unconfirmed decision offers an explicit retry with the same proposal ID, choice and any reviewed change kind. The conversation keeps the attempt and outcome in tab memory, separate from model context. When a focused choice or retry control disappears from the visible card, focus moves to its feedback. See [plan decisions across tabs](evals.md#plan-decisions-across-tabs) for acceptance cases.

## Shared record operations

The **Week** form and [reviewed saves in Coach](../convex/coachTurns.ts) both use [`saveCompleted`](../convex/activities.ts). Saves, proposals and [weekly views](#weekly-action-plan-views) use the same [outcome rules](../convex/domain/outcomes.ts). Given the same approved match, Coach and Week report the same planned action status.

Each save writes a normalized entry and the submission record in one transaction. Retrying a submission returns the same log confirmation. Two submissions for identical outings get distinct entries and stable entry numbers, even within one batch. An edit preserves the entry's identity and checks its version. The [coaching instructions](../prompts/coach-system.md#match-a-saved-entry-or-change-a-plan) describe when a person can link an outing or decide on a substitution. Replacing or removing a plan link keeps the completed activity.

The [six-pillar design](superpowers/specs/2026-12-31-lifestyle-coaching-design.md#counting-progress) extends these operations to logging, matching, correcting and removing completed actions across all pillars.

### Deleting a record

The record module updates the deletion revision and counts in the same transaction as a record change. Changed coaching facts, preferences, postponements, consent and proposal decisions invalidate an earlier deletion preview. Identical retries and reminder delivery updates leave the preview valid. Week versions are independent, so a private note edit can invalidate the deletion preview while leaving a proposal actionable.

In **Settings**, confirmation checks the active record ID and preview revision before retiring the record and scheduling bounded cleanup. A stale confirmation refreshes the preview and waits for another explicit confirmation. Retirement makes prior approvals, submissions and reminder jobs ineligible immediately.

## Reminders

Both kinds of [email reminders](../README.md#reminders) start disabled. The [scheduler](../convex/reminderSchedule.ts) applies the two preferences independently in the record's time zone.

- **Weekly check-in** uses the chosen day and local time. Completing the check-in suppresses its invitation.
- **Planned activities** reminders apply to dated activities that [need follow-up](progress.md#planned-action-status). The scheduler uses the agreed local time, or the fallback reminder time if the plan leaves the time open. Without either time it skips that invitation.

A daylight-saving gap advances the slot by the gap, and a repeated hour uses its first occurrence. [Postponing a reminder](../prompts/coach-system.md#reminder-postponement) changes one invitation and leaves the scheduled activity in place.

[The reminder cron](../convex/crons.ts) checks the due index every minute. Before sending, [delivery preparation](../convex/reminders.ts) checks the current invitation, verified address, active record, preferences, plan, outcome, and postponements. One generic email with an app link can cover coincident invitations. If a planned activity stops qualifying before reservation, an eligible weekly invitation can still be sent.

[The delivery action](../convex/reminderDelivery.ts) sends the reserved request to Resend with a stable idempotency key. A retry rechecks eligibility for that exact request and ends within the due slot and the provider's deduplication window. Provider acceptance marks the delivery sent. Ambiguous attempts that cannot be retried safely are recorded for review.

## Verification

See [local setup and deterministic checks](../CONTRIBUTING.md) for tests with fictional records and simulated services. [Hosted acceptance](operations/hosted-acceptance.md) and [coaching release checks](evals.md#recommended-release-checks) describe the evidence needed for release. Operators use separate procedures for [deployment and recovery](operations/deployment-and-recovery.md) and [prompt publishing](operations/prompt-publishing.md).
