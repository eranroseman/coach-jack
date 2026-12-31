# Coach Jack architecture

Convex Static Hosting serves the React and Vite app. Convex controls access to each [coaching record](../GLOSSARY.md#coaching-record-and-consent), sends it to the browser, and applies approved changes. Coaching actions call Kilo AI Gateway. Scheduled jobs send reminders through Resend.

## Account access and consent

[Convex Auth](../convex/auth.ts) stores the verified Google email. [Pilot admission](../convex/pilot.ts) checks invitations by email. The authenticated account ID establishes record ownership. Revoking an invitation blocks record access in existing sessions and makes pending reminders ineligible.

Before starting a record, the person agrees to the [privacy notice](../web/Consent.tsx) and confirms their time zone. Retrying returns the same active record. Starting after deletion requires a new agreement and creates a new record ID.

[The record module](../convex/records.ts) supplies the model and allowed providers to the notice and the [gateway adapter](../convex/coach.ts). Consent applies across devices. A change to the model or provider set requires consent to continue coaching chat. Reordering providers preserves consent. The app checks record access and chat consent separately.

Gateway requests deny provider data collection and disable fallback routing. Verify actual routing and retention through [hosted acceptance](operations/run-hosted-tests-and-verify-releases.md#verify-provider-routing-and-retention). The privacy notice must cover any configured [backup retention](https://docs.convex.dev/database/backup-restore).

## Private reviews and conversation access

The [private lifestyle review](../web/LifestyleReview.tsx) offers six optional ratings at intake and every four weeks. [Rating history](../convex/lifestyleReviews.ts) stays separate from weekly check-in answers. A person can discuss an individual rating in one conversation or let Jack remember it. Withdrawing permission keeps the private value. Deleting it removes that rating from history.

[Access checks](../convex/turnAccess.ts) run before each model request, including a continuation after a reviewed save. A sharing change invalidates earlier conversation context across sessions. Earlier replies and receipts stay visible in the tab. The person can ask again with fresh context without repeating the save.

## Weekly action plan views

Coach Jack [keeps planned and completed actions distinct](adr/0003-planned-and-completed-activities.md). [The weekly module](../convex/weekly.ts) applies the same [counting rules](#how-progress-is-counted) to every view. Each authorized operation selects only the fields it needs.

| View                       | Facts it exposes                                                                         |
| -------------------------- | ---------------------------------------------------------------------------------------- |
| Week                       | Plan, rescheduled actions, totals, and editable activity details including private notes |
| Coach summary              | Totals, outcomes, reschedule count, and facts for plan and link decisions                |
| Weekly check-in            | Totals, plan progress, timing changes, and saved check-in responses                      |
| Planned activity follow-up | Planned activity ID, date, local time, and outcome                                       |

A [rescheduled action](../GLOSSARY.md#activity-and-progress) keeps its identity. The check-in shows the original timing when the agreed week or schedule changes, even if the new week leaves the day open. Restoring the original timing clears the field.

### How progress is counted

#### Planned action status

Each planned action counts once in its latest agreed week, even with an open day. The [outcome rules](../convex/domain/outcomes.ts) compare approved matches with the current criteria. An occurrence can satisfy a commitment to do something once. A weekly target accumulates qualifying occurrences. Timed actions use the agreed duration and any reported intensity. Strength actions use qualifying sets and repetitions. A fallback earns credit when its condition and action match the agreement. An approved substitution can fulfill a commitment without a reported duration.

A commitment is partial when progress falls short, skipped when the person explicitly marks it skipped, and unknown when the record cannot establish an outcome. A missing or incompatible match calls for follow-up. A compatible attempt with missing minutes or repetitions settles follow-up while leaving the outcome unknown.

#### Measures and date ranges

Count each completed action once across all six pillars, including unplanned actions and entries with only a week. Physical activity totals count movement entries. Active days count distinct known dates with movement. Known minutes add reported movement durations, and the app counts missing durations separately. Repetitions contribute no inferred minutes.

The progress query covers up to 84 consecutive local dates and includes empty weeks. A complete Monday–Sunday week includes entries with unknown dates. A partial week counts entries dated within the range and reports how many undated entries it excludes. A week is recorded if it has an original plan, an action assigned to it, or a logged action. On request, plan counts cover every full week that overlaps the range. The [weekly tests](../convex/weekly.test.ts) check totals independently of outcomes and cover partial weeks and the query limit.

## Conversation and recovery

The [conversation hook](../web/useConversation.ts) keeps the transcript in tab memory and sends a limited amount of recent context with each message. It hides protected results while rechecking access and clears them on sign-out, revoked access, or record replacement.

### Prompt and tools

The [coaching action](../convex/coach.ts) loads the active [prompt revision](../convex/coachPrompts.ts), fills in the local date and week, and provides the turn's instructions and tools. Chat pauses if the revision is unavailable. [ADR 0006](adr/0006-expert-editable-coaching.md) defines what coaching experts can edit.

### Turn ownership and consent

[Turn reservation](../convex/coachTurns.ts) binds the record, conversation, and turn IDs to the consent version and prompt revision. Each send gets a higher sequence number. A retry reuses that number, so a delayed send cannot displace a newer one.

Coach starts each turn read-only. A [log status question](../GLOSSARY.md#activity-and-progress) leaves pending drafts and proposals available. To draft or update the record, the model requests write access. The server checks for the latest turn and current consent. It grants access and supersedes any earlier review in the conversation in one transaction.

Before each gateway call, the server checks the invitation, record, turn, and consent for the intended selection. Tools require authorized access and a running turn. A consent change stops requests and tool writes and suppresses late replies. With record access, the person can still see past confirmations and a pending proposal. The next send after renewal starts fresh model context. Earlier messages stay visible in the tab.

### Reviewing a log draft

Coach prepares an editable [log draft](../web/ActivityLogDraft.tsx) in the current tab. **Save activity** commits the reviewed rows and ordinary attempt links together. Fallback and substitution links require separate approval. A stale match leaves the batch editable. An uncertain save locks the batch for an identical retry. Reloading clears the draft.

A reviewed save can succeed on an active record after chat consent changes. With current consent, a requested progress report, plan review, or check-in continues read-only with fresh facts and the same turn and revision. Retrying a failed read repeats only that phase.

### Recovering a reply

The browser observes the reserved turn and shows each log confirmation once. **Stop waiting** pauses observation while the turn continues.

A retry uses the original turn and requires the original consent. Only an unreserved send can start initial inference on retry. A duplicate send or receipt query returns the same saved effects. The original reply stays out of storage and can appear once if it still belongs to the tab's latest send.

## Proposals and record changes

[The proposal module](../convex/proposals.ts) stores the exact change, reason, and versions of affected weeks. A running turn with write access can offer one change. Repeating the offer returns the same proposal. The person can decide once the turn succeeds or fails.

The receipt subscription disables decisions on a stale card. Before applying a change, the decision transaction rechecks ownership, the turn that owns the review, proposal state, and freshness. A decision submitted against stale facts records a stale outcome and leaves the plan intact. Repeating a decision returns the saved outcome.

When the browser removes a superseded card, it keeps the decision feedback on the originating turn. The person can retry an unconfirmed decision with the same proposal ID and choice. See the [card tests](../web/ProposalCard.test.tsx) and [cross-tab cases](../scripts/prompt-record-cases.mts#L1074).

## Shared record operations

The **Week** form and [reviewed saves in Coach](../convex/coachTurns.ts) use [`saveCompleted`](../convex/activities.ts) to write the normalized entry and submission together. Retrying returns the same log confirmation. Separate submissions create distinct entries even for identical outings. Edits check the entry's version and preserve its identity. Unlinking keeps the completed activity.

### Deleting a record

Confirming deletion in **Settings** checks the active record ID and preview revision. Record changes can invalidate the preview independently of week versions, even for a private note edit. A stale confirmation refreshes the preview and requires another explicit approval. A valid confirmation retires the record immediately and schedules bounded cleanup.

## Reminders

The [scheduler](../convex/reminderSchedule.ts) applies each [email reminder preference](../README.md#reminders) independently in the record's time zone. Both start disabled.

- **Weekly check-in** uses the chosen day and local time. Completing the check-in suppresses the invitation.
- **Planned activities** reminders cover dated activities that [need follow-up](#planned-action-status). The agreed time takes precedence over the fallback time.

If daylight saving creates a gap, the scheduler shifts the slot forward by the gap. It uses the first occurrence in a repeated hour. [Postponing a reminder](../prompts/coach-system.md#reminder-postponement) changes only that invitation.

[The reminder cron](../convex/crons.ts) checks the due index every minute. [Delivery preparation](../convex/reminders.ts) rechecks eligibility before reserving an email. One email can cover invitations due together. The [delivery action](../convex/reminderDelivery.ts) sends through Resend with a stable idempotency key. Retries recheck eligibility within the due slot and deduplication window. The app records ambiguous attempts for review if it cannot retry them safely.

## Verification

The [local browser suite](../e2e/local/lifestyle.spec.ts) uses disposable records and a scripted gateway. It compares each pillar’s Week display with the saved weekly view and a Coach check-in using real record tools. Two independent sessions exercise withdrawal during a failed answer after a save. These cases run locally and do not qualify a hosted release.

Use the [local verification steps](../CONTRIBUTING.md#verify-locally) for deterministic checks and [hosted release verification](operations/run-hosted-tests-and-verify-releases.md#verify-a-release-attempt) for release evidence.
