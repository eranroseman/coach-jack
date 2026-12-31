# Coach Jack architecture

Convex Static Hosting serves the React and Vite app. The Convex backend controls access to [coaching records](../GLOSSARY.md#coaching-record-and-consent) and applies approved changes. Coaching actions call Kilo AI Gateway. Scheduled jobs send reminders through Resend. See the [six-pillar design decision](adr/0004-lifestyle-coaching.md) for the planned expansion of the physical activity pilot.

## Account access and consent

[Pilot admission](../convex/pilot.ts) uses the verified Google email from [Convex Auth](../convex/auth.ts). Record ownership uses the authenticated account ID. Revoking an invitation blocks record access in existing sessions and makes pending reminders ineligible.

Starting a record requires [consent](../web/Consent.tsx) and time zone confirmation. Retrying returns the same active record. Starting after deletion requires fresh consent and creates a new record ID.

[Record access and chat consent](../convex/records.ts) are separate checks. The notice and the [gateway adapter](../convex/coach.ts) share the same model and provider selection. Chat consent applies across devices and binds the model and the set of providers, regardless of order.

Gateway requests deny provider data collection and disable fallback routing. Strict release review requires [evidence of actual routing and retention](operations/run-hosted-tests-and-verify-releases.md#verify-provider-routing-and-retention). The privacy notice must cover any configured [backup retention](https://docs.convex.dev/database/backup-restore).

## Weekly action plan views

The [weekly projections](../convex/weekly.ts) share [counting and outcome rules](#how-progress-is-counted) and expose only the facts each caller needs. Keep private activity notes in Week. The Coach summary gets facts for plan and link decisions. A check-in combines plan progress and timing changes with [saved responses](../convex/coachingFacts.ts#L123). Planned activity follow-up reads timing and outcomes without calculating activity totals. See the [projection tests](../convex/weekly.test.ts#L174).

### How progress is counted

#### Planned action status

Each planned activity counts once in its latest agreed week, even with an open day. Rescheduling keeps the same planned activity ID. The check-in shows `originalTiming` while the latest week, date, schedule, or local time differs from the original. Restoring the original timing clears the field.

The [outcome rules](../convex/domain/outcomes.ts#L71) use the latest criteria and approved match. A missing or incompatible link calls for follow-up. A compatible attempt without a duration settles follow-up and leaves the outcome unknown. An approved substitution can fulfill the plan without a reported duration.

#### Measures and date ranges

The pilot [keeps planned and completed actions distinct](adr/0003-planned-and-completed-activities.md). Each completed activity counts once on its actual date, including unplanned activities and entries with unknown duration. Active days count distinct dates with entries. Known minutes sum reported durations, and missing durations have their own count.

Activity totals cover the requested local dates, including empty weeks. On request, plan counts cover every full Monday–Sunday week that overlaps the range. The [weekly tests](../convex/weekly.test.ts#L437) check totals independently of outcomes. The [date-range tests](../convex/weekly.test.ts#L674) cover partial weeks and the query limit.

## Conversation and recovery

The [conversation hook](../web/useConversation.ts) keeps the transcript in tab memory and sends a limited amount of recent context with each message. It hides protected results while rechecking access and clears them on sign-out, revoked access, or record replacement.

### Prompt and tools

The [coaching action](../convex/coach.ts) loads the turn's [prompt revision](../convex/coachPrompts.ts) and fills in the local date and week. Chat pauses if the revision is unavailable. See [which guidance experts can edit](adr/0006-expert-editable-coaching.md) before changing the prompt.

### Turn ownership and consent

[Turn reservation](../convex/coachTurns.ts) binds the record, conversation, and turn IDs to the consent version and prompt revision. Each send increases the sequence number within its conversation. A retry reuses that number, preserving newer turns when an older send arrives late.

Coach starts each turn read-only, so a [log status question](../GLOSSARY.md#activity-and-progress) leaves pending reviews available. To draft or update the record, Coach requests write access. In one transaction, the server checks for the latest turn and current consent, grants access, and supersedes the earlier review in that conversation.

Before each gateway call, the server checks the invitation, record, turn, and consent for the intended selection. Tools require authorized access and a running turn. A consent change stops requests and tool writes and suppresses late replies. With record access, earlier messages, confirmations, and pending proposals stay visible in the tab. The next send after renewed consent starts fresh model context.

### Reviewing a log draft

Coach prepares an editable [log draft](../web/ActivityLogDraft.tsx) in tab memory. **Save activity** commits the reviewed rows and ordinary attempt links together. Fallback and substitution links require separate approval. A stale match leaves the batch editable. An uncertain save locks the batch for an identical retry. Reloading clears the draft.

A valid reviewed save requires active record access. A requested progress report, plan review, or check-in after the save also requires the original chat consent. The read-only continuation uses fresh facts and the same turn and revision. A failed read can be retried from that phase with the save intact.

### Recovering a reply

The browser observes the reserved turn for saved effects and shows each log confirmation once. **Stop waiting** dismisses the waiting state in the tab while the server keeps processing. Retrying a send uses the original turn and consent. A send without a reservation can start inference on retry. A duplicate send or receipt query returns the saved effects. Reply text lives in the tab and can appear once if it still belongs to the latest send.

## Proposals and record changes

[The proposal module](../convex/proposals.ts) stores the exact change, reason, and versions of affected weeks. A running turn with write access can offer one change. Repeating the same offer returns the same proposal. The person can decide once the turn succeeds or fails.

The receipt subscription disables decisions on a stale card. The decision transaction rechecks ownership, the current review, proposal state, and affected facts and week versions. Accepting a stale proposal records a stale outcome and leaves the plan intact.

The browser keeps decision feedback on the originating turn after removing a superseded card. Retrying with the same proposal ID and choice returns the saved decision if it committed. See the [card tests](../web/ProposalCard.test.tsx) and [cross-tab cases](../scripts/prompt-record-cases.mts#L1074).

## Shared record operations

The **Week** form and [reviewed saves in Coach](../convex/coachTurns.ts) use [`saveCompleted`](../convex/activities.ts) to write the normalized entry and submission together. Retrying returns the same log confirmation. Separate submissions create distinct entries even for identical outings. Edits check the entry's version and preserve its identity. Unlinking keeps the completed activity.

### Deleting a record

Confirming deletion in **Settings** checks the active record ID and preview revision. Record changes can invalidate the preview independently of week versions, even for a private note edit. A stale confirmation refreshes the preview and requires another explicit approval. A valid confirmation retires the record immediately and schedules bounded cleanup.

## Reminders

The [scheduler](../convex/reminderSchedule.ts) applies each [email reminder preference](../README.md#reminders) independently in the record's time zone. Both start disabled.

- **Weekly check-in** uses the chosen day and local time. Completing the check-in suppresses the invitation.
- **Planned activities** reminders cover dated activities that [need follow-up](#planned-action-status). The agreed time takes precedence over the fallback time.

If daylight saving creates a gap, the scheduler shifts the slot forward by the gap. It uses the first occurrence in a repeated hour. [Postponing a reminder](../prompts/coach-system.md#reminder-postponement) changes only that invitation.

[The reminder cron](../convex/crons.ts) checks the due index. [Delivery preparation](../convex/reminders.ts) rechecks eligibility before reserving an email, which can cover invitations due together. The [delivery action](../convex/reminderDelivery.ts) sends through Resend with a stable idempotency key. Retries recheck eligibility within the due slot and deduplication window. Ambiguous attempts outside safe retry conditions are recorded for review.

## Verification

Use the [local verification steps](../CONTRIBUTING.md#verify-locally) for deterministic checks and [hosted release verification](operations/run-hosted-tests-and-verify-releases.md#verify-a-release-attempt) for release evidence.
