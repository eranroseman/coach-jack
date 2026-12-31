# Coach Jack experience design

Coach Jack should let someone log an action, continue a plan, or talk to Coach without losing work or guessing what was saved or shared. This design covers all 22 findings from the [app-wide critique](../../reviews/2026-12-31-coach-jack-experience-critique.md) and the proposed changes to where work lives. Each phase has an outcome that can ship on its own.

## Approaches

- **Deliver the whole design in phases.** Fix lost work and ambiguous outcomes first. Separate record creation from chat permission next. Then move goals and private reviews to their long-term homes and simplify the daily workflows there. This is the proposed sequence. It gives people useful improvements early and gives the consent change its own verification boundary.
- **Reorganize the tabs first.** Put goals and private reviews in their long-term homes before improving their editors. This reduces interim UI changes but leaves plan loss, unclear chat failures, and bundled consent in place during the move.

## Surface ownership

| Surface                 | What people do there                                                                                                                                                                             |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Coach**               | Talk to Coach Jack, get an editable topic starter, see their current goal focus, and follow links to log, plan, or review. **Browse ideas** opens the existing library as a secondary action.    |
| **Plan & progress**     | The current Week tab. Plan actions and routines, log completed actions, review progress and self-reflections, and manage ongoing goals. The goals section sits outside the selected-week filter. |
| **Settings**            | Manage reminders and time zone. Review saved answers, complete private lifestyle reviews, manage permissions, and delete data. Coach links directly to the relevant privacy section.             |
| **Sign-in and consent** | Use the invited account, agree to create a record, and make a separate decision about AI chat inside Coach.                                                                                      |

Keep three main tabs. The existing library belongs in Coach while it serves as a companion to conversation. A dedicated library surface would need evidence that browsing is a recurring standalone job. Keep existing tab links and browser back and forward behavior when renaming Week. [Current workspace navigation](../../../web/App.tsx)

## Phase 1 · Preserve work and make outcomes explicit

### Plan drafts and keyboard focus

Keep an unsaved new action or edit in the current browser tab, scoped to the active record, original week, and editor target. Visiting another main tab or browsing another week leaves the draft available when the person returns. Give a new action, each existing action, and a future routine edit separate draft identities. A new calendar week leaves earlier drafts with their original week. Preserve optional fields and choices as well as the action name. Keep the draft on validation and save failures. An explicit cancel or successful save clears it. A reload, sign-out, loss of record access, or record replacement clears tab-local drafts. Use workspace memory and follow the existing approach for [reflection drafts](../../../web/WeekReflections.tsx).

Opening a plan editor moves focus to its first field or heading. Cancel and save restore focus to the opener, or to the relevant plan section when the opener has gone away. If a plan changes in another session, preserve the stale draft as a read-only reference and open the latest version for editing. The person can compare and reapply the changes they still want. A successful fresh save or an explicit discard clears that draft. Preserve existing revision checks. [Week state and plan editor](../../../web/ThisWeek.tsx) · [Plan editor](../../../web/PlanEditor.tsx)

### Coach recovery

Show a finished failure at the originating message as a reply Coach couldn't finish. Offer **Edit original message** on the latest failed turn when its record, conversation, and consent context are still current and the server can confirm the turn stayed read-only. The action fills the composer for review. Ask before replacing a draft already in the composer. The user controls when to send. For a failed turn that obtained write access or has an uncertain outcome, retain the original message in the transcript and offer a fresh follow-up after the relevant recovery information.

Preserve the existing recovery paths for an unconfirmed send, a running turn, a saved result, and a failed answer after a confirmed save. Checking the same request uses the original turn. Reuse existing activity confirmations and proposal state to show known results beside the failed reply. A failed answer after a confirmed save can retry its read-only answer. Where an activity save is uncertain, keep the same-request check and direct the person to the saved results or Week before reporting the activity again. A failed question with no relevant activity save gets recovery guidance for the question. Some tools can commit other record changes before a reply fails. If an effect is unconfirmed, tell the person to review the relevant view before sending a new change request. Base the failure UI on the existing turn state and available results. Earlier recovery controls must respect newer turns and revoked access. [Conversation and reply recovery](../../architecture.md#conversation-and-recovery)

If access verification remains unresolved after the first automatic recheck, explain the delay and offer **Check access again** and a link to Week. Keep protected chat content hidden until verification succeeds. Week applies its own record access check. If refreshing routines fails, offer **Retry** in the alert and preserve the current tab and its work. [Current access recheck](../../../web/useConversation.ts) · [Routine refresh](../../../web/App.tsx)

### Deleting one saved item

Review the named saved answer or dated rating before deleting it. The review explains what the removal affects and provides **Cancel** and a specific delete action. A version change invalidates the review and requires a fresh confirmation. On success, announce the removal and focus the remaining list or its heading. On failure, keep the entry and give an in-place recovery path. Use the record's existing deletion operations and version checks. The existing whole-record review remains the model for this decision. [Saved answers](../../../web/SavedFacts.tsx) · [Private ratings](../../../web/LifestyleReview.tsx)

**Phase exit.** A typed plan survives Week → Settings → Week and browsing another week. An updated plan requires review before a stale draft can save. A failed question returns an editable original message. Checking or retrying a turn with a saved activity shows one saved result. The access and routine retry controls recover in place. A keyboard user can open, cancel, and save a plan and can cancel or confirm removal of one saved item with focus in a predictable place.

## Phase 2 · Separate record access from chat permission

### Invitation and record setup

Explain on sign-in that the person needs the Google account that received the invitation. If a signed-in account lacks access, show that account's verified email only in their session, offer **Switch Google account** in the access panel, and direct people with no invitation to the person who invited them. Keep the normal invitation check for each account. [Pilot admission](../../architecture.md#account-access-and-consent)

The first setup screen explains what the coaching record stores, where it is available, and how to delete it. **Start my coaching record** agrees to storage and confirms the time zone. Default to the detected zone, reuse Settings' time-zone suggestions, and explain that the selection sets activity dates, week boundaries, and reminder times. Keep a valid detected zone selectable even if the browser's suggestion list omits it. Invalid input gets an actionable message beside the field.

After starting, open Week unless the person followed a valid link to a specific tab. Preserve that destination through sign-in, setup, and retried submissions. A person who has never enabled chat opens Week by default on later sessions too. They can log, plan, review progress, and manage Settings before making a chat decision. A direct Coach link opens Coach's permission prompt with Week and Settings still available. Record creation takes only the storage decision and a valid time zone, and a retry returns the same active record. If the app cannot present a valid model and provider selection for the notice, Coach explains that chat is unavailable and offers Week. Gateway and prompt failures during a send use the Phase 1 recovery paths.

### Chat consent

When someone with a record opens Coach for the first time, explain what is sent when they chat, the current model and allowed providers, and where to read the routing, retention, and deletion details. Offer **Agree and open chat** and a direct return to Week. An existing valid agreement opens chat. A different model or provider set shows the renewal prompt and preserves access to Week and Settings. Provider order is immaterial. A return to the last accepted selection uses that existing grant. Check the selection again when the person accepts. Existing records and valid permissions carry forward across devices. [Current consent design](../../architecture.md#account-access-and-consent) · [Existing notice](../../../web/Consent.tsx)

Show **Chat permission** in Settings as **Off** for a record without a grant, **On** for a matching grant, or **Review required** for a stale grant. The Settings action for chat permission links to the current notice to enable or renew it. Use the existing individual rating withdrawal to control what a consented chat can use. Chat consent authorizes sending under the current agreement. Before consent, while consent is stale, and after access is revoked, server-side checks prevent sending, continuation, and chat tool writes where the existing rules require chat consent. A change in consent prevents late replies or tool writes from an invalidated turn. Preserve saved outcomes and the transcript where record access permits them. New messages after renewed consent start with fresh model context. A reviewed record save follows the existing record-access rule. A replacement record gets a fresh storage decision and starts with chat off. [Turn ownership and consent](../../architecture.md#turn-ownership-and-consent) · [Reviewed log saves](../../architecture.md#reviewing-a-log-draft)

**Phase exit.** A new invitee can start a record and save an action with chat off. Another tab sees the same record and the same chat permission. One affirmative consent action enables chat for the displayed selection. An existing valid grant carries forward, while a changed selection gates chat again and leaves Week and Settings usable. A wrong-account sign-in offers an in-panel route to switch. Time-zone suggestions and errors work with a keyboard and on a phone.

## Phase 3 · Give goals and private reviews one home each

### Goals in Plan & progress

Move manual goal creation, focus selection, and changes to goal status next to plans in **Plan & progress**. Show ongoing goals independently of whichever week is selected. Coach shows the person's current focus and a **Manage goals** link to the goals section. When there is no focus, use the same link from a short invitation to choose one. A person can follow the link, act, and return to the same conversation. Preserve how existing actions support multiple goals and how a reviewed pause affects selected actions, routines, and reminders. Coach can still propose goal or plan changes for explicit approval. [Goal and plan behavior](../../adr/0004-lifestyle-coaching.md) · [Current goal editor](../../../web/Goals.tsx)

### Private reviews in Settings

Give Settings a clearly labeled **Privacy & sharing** section with saved answers, private lifestyle review and history, and sharing controls. The due reminder in Coach opens that review, and the person can return to Coach. Use the short due message **Your four-week review is ready.** Keep the review optional, with the current six individual ratings, skip behavior, and four-week cadence. Keep an incomplete review open and restorable across tab switches in the same workspace. Keep values after a failed save and clear the draft after an explicit discard, successful save, or the same tab and record boundaries as plan drafts. If someone completes the review from another tab, show the saved review and preserve the stale draft for comparison until the person discards it. Apply the existing review revision rule to prevent a duplicate submission. [Private reviews and conversation access](../../architecture.md#private-reviews-and-conversation-access) · [Selective sharing](../../adr/0005-selective-sharing.md)

Use **Share with this chat** when valid chat consent and a current conversation are available. Explain that Coach can use the rating in a later message in this tab, confirm the change, and offer **Open Coach**. Use **Share with future chats** for the existing persistent permission and **Withdraw sharing** to make a shared rating private. Keep future sharing available as an explicit preference while chat is off. Any future use still requires valid chat consent. Sharing itself sends no message. Keep the rating private by default, allow corrections and withdrawal in Settings, and preserve the existing rules for corrections, earlier messages, and stale context. Keep keyboard focus in the rating row after a change and announce the result. For a control that disappears, focus the row heading or its remaining sharing control. [Current rating controls](../../../web/LifestyleReview.tsx)

**Phase exit.** A user can create and choose a goal focus from Plan & progress, attach it to an action, and see the focus in Coach. The goals section stays consistent across weeks. A due review opened from Coach and one opened from Settings lead to the same editor. The person can switch tabs without losing entries. Sharing, correction, and withdrawal keep focus and yield the expected chat permission in the current and second tab. Reminders and whole-record deletion remain available in Settings.

## Phase 4 · Make everyday actions quicker

### Coach starts and replies

Lead the new conversation with the message composer and one short example of what someone can say. Put all six optional topic starters in a compact **Choose a topic** control beside it. Indicate that a topic fills an editable draft. Preserve the confirmation before replacing typed text. Move the existing library behind the secondary **Browse ideas** action. Align the desktop transcript and composer to a shared reading width so a person's message sits near its reply. [Current chat surface](../../../web/Coach.tsx) · [Current library](../../../web/KnowledgeLibrary.tsx)

Keep a **Write a reply** shortcut visible within the Coach view when a long response puts the composer below the viewport. Keep the final lines, approval controls, and keyboard focus visible when the shortcut is present. Activating it focuses the composer. Preserve the normal conversation reading order and the proposal and log confirmation controls. [Transcript and composer](../../../web/Coach.tsx)

Use short everyday labels for the six topics where people make a choice. Use **Physical activity**, **Nutrition**, **Sleep**, **Stress**, **Social connection**, and **Substance use**. Use **Topic** in forms and **Saved answers** for coaching answers people chose to store. Preserve the meaning and identifiers of the [six pillars and coaching record](../../../GLOSSARY.md) when updating UI copy.

### Plan, log, and reflect

When opening the log, show **Log one action** and **Log a weekly count** together. Keep today's dated entry the default mode and make count reachable before the single-entry inputs. Show topic, action, date, and any commonly used duration field first in the single-entry form. Put strength details, start time, intensity, and notes under **More details**. Show relevant existing or invalid optional values when editing. Keep the current count review and corrections, date rules, planned-action matching, and log confirmation semantics. [Single-entry log](../../../web/ActivityForm.tsx) · [Weekly count](../../../web/WeeklyCountForm.tsx)

For a new plan, show topic, action, and frequency first. Group timing, recurrence, completion criteria, goal connections, hoped-for result, and fallback choices where the person can open them when needed. Show existing settings for edits and open the relevant section for validation feedback. Keep one-time and repeating actions, experiments, and matching semantics available. Label what a change affects when editing an occurrence versus future repeats. [Plan editor](../../../web/PlanEditor.tsx) · [Routine editor](../../../web/RoutineEditor.tsx)

Offer **Reflect with Coach** in an empty self-reflections section. Open Coach with an editable starter for the selected week. Preserve an existing draft and require Send as in other handoffs. When chat permission is absent, show the applicable consent choice before composing can send anything. [Current self-reflections](../../../web/WeekReflections.tsx) · [Coach handoffs](../../../web/App.tsx)

**Phase exit.** At 390 × 844 a person can identify the composer immediately, choose a topic without sending, and reach reply after a long progress answer. A short desktop exchange reads as one conversation. The single-action and weekly-count paths start together. A simple plan and log can finish with basic fields, while older detailed records and advanced plans remain editable. The current or historical Week can start a reflection with the correct week in the draft.

## Constraints and boundaries

- Preserve the coaching guidance, activity accounting, review-before-write rules, and existing model and provider routing behavior. This work changes the experience around those behaviors.
- Use the existing React and Convex app, record access rules, and keyboard and focus conventions. Continue offering account access through the invited Google account. Use existing data operations where they meet the design.
- Keep tab-local personal text in workspace memory until the user saves it through the existing flow. Keep record access and permission enforcement on the server. A visual label alone cannot authorize a request or a write.
- Keep browser back and forward, sharing changes across sessions, task confirmation, and pending or failed states usable at phone and desktop widths. Use real headings, named fields, visible focus, and announced results.
- Use fictional accounts and disposable records for verification under the [data-handling rules](../../../AGENTS.md#data-handling). Use the [local browser suite](../../../CONTRIBUTING.md#check-the-browser-and-coaching-tools) for phase checks and the [hosted verification runbook](../../operations/run-hosted-tests-and-verify-releases.md#verify-a-release-attempt) for release qualification.
- Component boundaries, route representation for sections, disclosure presentation, and specific tests belong to the implementation plans. Each plan should cover the phase's exit checks as well as relevant regressions from earlier phases.

## Critique coverage

The numbers refer to the findings in the app-wide critique.

| Finding                                                      | Phase | Resolution                                                      |
| ------------------------------------------------------------ | ----- | --------------------------------------------------------------- |
| 1. Plan draft lost when switching tabs                       | 1     | Preserve the draft by record, week, and editor target.          |
| 2. A failed Coach reply offers an empty recovery path        | 1     | Distinguish failure and restore the input safely.               |
| 3. Logging requires agreeing to chat processing              | 2     | Create the record separately and ask for chat consent in Coach. |
| 4. A saved answer or rating deletes with one click           | 1     | Confirm the named item and its current version.                 |
| 5. Private review draft lost when switching tabs             | 3     | Restore the unsaved values in the canonical Settings review.    |
| 6. “Discuss this now” leaves the user in Settings            | 3     | Make the permission action explicit and offer Open Coach.       |
| 7. Sharing a rating drops focus                              | 3     | Retain or restore row focus and announce the outcome.           |
| 8. Six choices push the composer down                        | 4     | Lead with the composer and group the starters.                  |
| 9. Topic and saved-answer language sounds clinical           | 4     | Apply everyday labels to the visible choices.                   |
| 10. Basic phone logging exposes too many fields              | 4     | Show core fields first and disclose optional details.           |
| 11. Basic planning exposes too many fields                   | 4     | Group advanced timing, criteria, links, and fallback fields.    |
| 12. Two surfaces open independent private reviews            | 3     | Give Settings the editor and link from Coach.                   |
| 13. The invitation gate leaves account ambiguity             | 2     | Identify the signed-in account and give a direct switch action. |
| 14. Long replies bury the continuation action                | 4     | Keep a reply shortcut reachable while reading.                  |
| 15. First-run time-zone selection needs exact wording        | 2     | Reuse suggestions and guide invalid input.                      |
| 16. Plan editor open and close drop focus                    | 1     | Move focus into the editor and back to the correct place.       |
| 17. Empty self-reflections give no way to start              | 4     | Prefill a week-specific reflection in Coach.                    |
| 18. A receipt-access error can leave Coach waiting           | 1     | Offer explicit recheck and a link to Week.                      |
| 19. A routine refresh failure tells people to reopen the app | 1     | Retry within the current page.                                  |
| 20. Weekly count appears below the single-entry log          | 4     | Make entry modes visible together before input.                 |
| 21. Desktop message pairs sit too far apart                  | 4     | Share a reading width across transcript and composer.           |
| 22. The review reminder strands one word on a phone          | 3     | Use the shorter reminder and verify it at phone width.          |
