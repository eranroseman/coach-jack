# Coach Jack architecture design

Accepted · 28 December 2026

This design extends the [web app design](2026-12-28-coach-jack-web-design.md)
and uses the [coaching glossary](../../../GLOSSARY.md). Five modules own
the decisions that callers previously shared.

| Module                | Interface                                      |
| --------------------- | ---------------------------------------------- |
| Coaching record       | Start, save chat consent, review and delete    |
| Weekly plan           | Select one of four views of the week           |
| Coaching conversation | Send, retry and stop waiting                   |
| Coaching turn         | Reserve, check eligibility, finish and observe |
| Pending proposal      | Offer, respond and retire                      |

Tests use the same operations as the app. Each weekly view returns only the
facts its caller needs. The coaching record module maintains revisions and
counts in the transaction that saves each change.

## 1. Coaching record and chat consent

One server-side selection supplies the notice in [Consent](../../../web/Consent.tsx)
and the request made by the [gateway adapter](../../../convex/coach.ts).
Keep the evaluated model override. Resolve it or the default, normalize the set
of allowed providers and preserve the existing restrictions on collection and
fallbacks. Only the facts needed for the notice reach the browser.

- **Consent to start a coaching record.** The person confirms the notice they
  saw and their time zone. When starting the record or saving consent to
  continue coaching chat, the server compares the displayed selection with the
  current selection. A mismatch refreshes the notice and requires a new decision.
- **Existing record.** Store the agreed model and providers on that record.
  Missing agreement, a different model or a different provider set requires
  consent to continue coaching chat. Reordering the same set changes nothing.
  Acceptance on one device applies across devices. Direct logging, viewing
  and deleting the record remain available while chat waits. Starting again
  after deletion requires consent to start a coaching record.
- **Every model request.** Bind each new turn to the accepted consent version.
  Reject a message from a tab still using an earlier consent version.
  Before every gateway request, including the first, make one fresh server
  check of the selection, consent version, invitation, active record and
  running turn. Send only to the checked selection. A request already sent
  cannot be recalled.
- **Interrupted turn.** On a mismatch, stop further inference. Prevent late
  tool writes and keep late replies out of the new conversation. Finish the
  interrupted turn as failed if still current. With record access intact, the
  person can recover activity log confirmations and a proposal that still
  awaits a decision. Agreeing to continue coaching chat never resends the
  interrupted message.

Keep the consent version independent of the deletion preview revision.
A saved activity should never interrupt its own turn. Each tab keeps earlier
messages visible in memory and sends only messages from the fresh conversation
after the person agrees to continue coaching chat. The person supplies the
first new message. Relevant saved coaching facts remain available.

## 2. Four views of the weekly plan

[Weekly calculations](../../../convex/weekly.ts) compare the original and
latest agreed week, date, local time and schedule while the planned activity
is available. Compare the week even if both dates are open. A complete
reversal leaves no timing change. Keep duration separate from time of day.

| View                       | Included facts                                               |
| -------------------------- | ------------------------------------------------------------ |
| This week                  | Plan, moves out, outcomes, totals and editable activities    |
| Coach summary              | Totals, outcomes, move count and facts for planning or links |
| Weekly check-in            | Totals, plan adherence, outcomes and timing changes          |
| Planned activity follow-up | Planned activity ID, date, local time and outcome            |

Each view explicitly selects its fields. The caller's authorized operation
chooses the view. Only This week exposes private notes and editing details.
The check-in explains unknown outcomes and compares original and current
timing where they differ.
[Weekly check-in responses](../../../convex/coachingFacts.ts) join the check-in
view without fetching each planned activity again. [Reminder scheduling](../../../convex/reminderSchedule.ts)
uses the follow-up view without loading unrelated completed activities or
computing totals.

A planned activity contributes to plan adherence only in its latest agreed
week. After a move across weeks, its original week shows the move.
A completed activity counts once on its actual date, even after a correction.
Keep the existing [outcome rules](../../progress.md) for attempts, fallbacks
and substitutions.
A date-only change can inform a weekly check-in. An open day alone cannot
trigger a daily reminder.

## 3. Conversation and recovery

[Coach](../../../web/Coach.tsx) renders the conversation. The
[`useConversation` hook](../../../web/useConversation.ts) handles sending,
retrying and stopping observation.
Keep message text in tab memory between requests. The hook sends each new
message with a limited set of recent exchanges from the current conversation.
Clear all messages and protected results on sign-out, revocation or replacement
of the active record.

A turn is identified by record, conversation and turn IDs. The
[turn module](../../../convex/coachTurns.ts) supplies the same saved result
to a duplicate send and to the existing receipt query. The original reply
text travels with the original response and stays out of persistent storage.

| Event              | Browser behavior                                                            |
| ------------------ | --------------------------------------------------------------------------- |
| Send               | Observe immediately. A missing turn can still be starting.                  |
| Running            | Show each activity log confirmation once, keeping pending proposals hidden. |
| Reply lost         | Retry the same turn only under the original valid consent.                  |
| Complete or failed | Show activity log confirmations and any still-pending proposal.             |
| Stop waiting       | End observation and keep activity log confirmations. The turn continues.    |
| Access revoked     | Clear protected results and stop recovery.                                  |

Merge updates by activity ID, including later removals from earlier turns
with visible activity log confirmations. Resume observation with the same
turn identity. Only a request that never reached reservation
can start inference on retry. If the original reply was lost, display a
recovery notice. A person with access to the record can recover saved results
even while chat awaits the person's agreement to continue.

When the receipt query reports completion before the response arrives,
the matching reply can still appear once. Ignore replies from superseded
turns. Completing observation never triggers another send.

## 4. Coaching turns and pending proposals

[Turn reservation](../../../convex/coachTurns.ts) owns the transition to
running. A fresh reservation checks access and consent before it changes
anything. In one transaction it supersedes the previous turn in that
conversation, retires its unanswered proposal and starts the new turn.
A duplicate recovers the current state. The tab numbers its turns in send
order and keeps the same number on retry. An earlier message arriving late
cannot displace a newer reservation, even after **Stop waiting**. A message
in another tab leaves this tab's turn alone.

The [prompt publishing design](2026-12-28-coaching-prompt-publishing-design.md#storage-access-and-turn-behavior)
adds the active prompt revision to that reservation. Each model step uses
that revision throughout the turn.

The [pending proposal module](../../../convex/proposals.ts) owns validation
and the exact change the person reviews. Only the current running turn can
make an offer. An identical retry during that turn reuses the offer.
A second, different offer fails. Use the same reservation path in tests and
in chat, then remove the separate `advanceTurn` mutation. A stored turn
without a state cannot make a new offer.

A current pending proposal remains actionable after a completed or failed
reply. The person can accept or decline using the stored proposal ID.
Acceptance checks the record owner, the current turn, the pending proposal
and the versions of all affected weeks in the transaction that applies the
change, closes the proposal and updates the record. A change in a relevant
week makes the offer stale. Repeating a decision returns the original result.

If acceptance commits first, the next turn sees the updated plan. If the
next reservation commits first, the old proposal is retired and cannot
change the plan. Neither path duplicates a completed activity.

## 5. Coaching record changes and deletion previews

Keep [preview and confirmation](../../../convex/records.ts) tied to the active
record ID and its revision. Each writer compares the normalized result with
the saved facts, including merged answers and the completion of a weekly
check-in. A small internal operation in the coaching record module takes the
kind of change and any quantities it needs. It owns the revision increment
and count arithmetic in the writer's transaction.

| Change             | Advances revision                  | Leaves revision unchanged     |
| ------------------ | ---------------------------------- | ----------------------------- |
| Completed activity | Log, correct or remove             | Retry or identical correction |
| Coaching facts     | New or changed facts               | Identical answers             |
| Reminders          | Preferences or postponement change | Delivery or retry             |
| Consent            | New agreement                      | Same agreement                |
| Proposal           | Offer or close                     | Repeat decision               |
| Turn               | Only when a proposal changes       | Routine transitions           |

Coaching facts include profile answers, weekly check-in responses and self-reflections.
Closing a proposal includes applying it, declining it, retiring it or marking
it stale. Retirement advances the revision once, even when a new turn causes
it.

Preserve the existing stored counts so the preview stays small. A change can
invalidate a preview without changing those counts. Keep affected-week
versions separate. For example, editing private notes invalidates the deletion
preview while leaving an otherwise valid pending proposal actionable.

[Activity entry numbers](../../../convex/activities.ts) currently depend on
the record revision. Allocate a distinct number for every new completed
activity in a batch. Keep numbers stable across corrections and preserve the
references for older entries. A failed batch leaves no entries or count
changes. A stale deletion confirmation deletes nothing. Show a fresh preview
and wait for another explicit confirmation.

## Verification through the interfaces

Use fictional accounts and disposable records. Keep the focused calendar and
outcome tests. Replace tests tied to intermediate calls or manual revision
patches once the caller's interface tests cover the same behavior.

- **Notice and mock gateway adapter.** Compare the rendered notice with
  default and overridden requests. Change the selection before the person
  starts a coaching record, between requests and during a retry. Verify that a
  second device observes the agreement to continue coaching chat and the new
  request excludes earlier messages. A change between requests must stop the
  next call and preserve committed receipts.
- **Weekly reads with `convex-test`.** Accept date-only and time-only changes.
  Move a planned activity with an open day to a date in another week, clear
  the date, then reverse the move. Compare totals across the three views
  that expose them and assert the exact fields of all four.
- **Planned activity follow-up.** Correct an accepted substitution and verify
  that follow-up reopens. A linked attempt with unknown duration keeps it closed.
- **Browser recovery.** Interrupt before and after a save. Show each activity
  log confirmation once, including after Stop waiting. Recover a pending
  proposal on success or failure without a third send. Exercise revocation
  and late responses.
- **Turns and proposals with `convex-test`.** Reserve through the normal
  path. Reject new offers after completion. Exercise both orders of acceptance
  and supersession, unrelated weeks, stale changes and separate accounts.
- **Deletion previews with `convex-test`.** Change facts without changing
  counts, repeat an unchanged save, retire an offer and retry a reminder.
  Check confirmation after each. Log multiple activities together and verify
  unique, stable references and rollback on failure.

The [Hosted acceptance workflow](../../../.github/workflows/hosted-acceptance.yml)
exercises cross-device behavior on a disposable development deployment. Verify
actual gateway routing, retention, and delivery in hosted development where
required. Request preferences alone cannot establish how an external provider
handled a request.

## Conversation continuity after renewal

- **Provider-only changes.** Start a fresh coaching conversation after the
  person agrees to continue coaching chat, including a change to the provider
  set with the same model.
- **An unanswered proposal across renewal.** Keep its card available while
  the person decides. Preserve the tab's turn ordering across the fresh
  context so the next successfully reserved message retires the old card.
  Other tabs keep their own conversations.
