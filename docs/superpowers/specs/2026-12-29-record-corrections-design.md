# Plan decisions and self-reflection management

Coach Jack carries forward four behaviors identified in the [coaching source audit](https://github.com/eranroseman/coach-jack/issues/8#issuecomment-8184785377). Plan decisions and self-reflection management can ship independently.

## Shared requirements

- Use fictional accounts and disposable records for development and evaluation.
- Keep coaching data, captured model requests and replies, credentials and browser session files out of Git and review artifacts. Save manual captures and exports containing that data in the ignored `.local/` directory.
- Use the existing TypeScript, Convex, React, Vitest and Playwright stack with no new dependencies.
- Own every read and write through the signed-in person's active coaching record. Keep direct record management available while the person decides whether to consent to continue coaching chat.
- Preserve existing records and existing approval behavior. Advance the whole-record deletion preview revision for each effective change.

## Plan decisions

### Remember a declined substitution

Declining a current substitution card or explicitly asking in Coach to keep a specific completed entry separate from a specific planned activity saves a refusal for that exact pair. Asking to see options and letting a card expire leave the decision open. A chat refusal can be saved once the two entries are unambiguous. It leaves a link that is already in force available for a separate, confirmed removal.

The refusal follows the stable IDs across conversations, devices and plan moves. The backend enforces it when making or accepting an ordinary substitution proposal. The coach may see the IDs for live pairs from the week it reads, without any refusal reason or transcript. Older cards become stale when a new refusal changes the affected weeks. Repeated delivery of the same refusal changes nothing. Deleting either entry or the entire record removes the corresponding refusal data.

The person can explicitly ask the coach to reconsider a known pair. The resulting fresh card identifies both entries and the effect of counting one for the other. **Reconsider and count** applies the substitution and clears the refusal in one transaction. Declining or leaving the card open keeps the refusal. Re-check the refusal and all affected weeks at acceptance.

Carry forward unambiguous decisions from previously declined substitution cards. Use only cards with live entries, intact week versions, and a pair that is currently separate. Old stale or ambiguous history stays historical.

### Reverse a skip or remove a link

An **Undo skip** card restores the same skipped planned activity to active, preserving dates, schedule and plan history. The planned activity status is unknown until an activity is credited. The app re-evaluates reminder eligibility under the existing scheduling rules.

A **Remove link** card names the current planned and completed activities. Accepting it removes that exact association and returns the planned activity status to unknown. Both entries stay saved. The completed activity's ID, minutes and count stay the same, including when it was logged in a different week.

Use the current proposal confirmation and stale-card flow for all three changes. A client must identify the new kind of change it reviewed to accept it. A confirmation from an earlier app bundle or from a stale review cannot modify the record.

### Prompt layout

Give `prompts/coach-system.md` the H1 **Coach Jack system prompt** and the H2 **Operating instructions** before the opening instructions. Separate the opening topics into paragraphs with blank lines. Keep the date placeholders, instruction order, and later heading levels.

## Self-reflection management

Show date-grouped self-reflections in **Week** for the selected week. List all self-reflections through pagination. Show the linked entry label when the entry still exists in the record. A self-reflection whose linked activity was removed remains editable.

**Edit** changes the text in place, keeping the same self-reflection ID, date, provenance and activity link. Save exact nonblank wording. **Remove** shows the selected self-reflection and requires a separate confirmation. Cancel leaves it intact. Removal deletes only the selected self-reflection and decreases the coaching-fact count by one. An older edit or removal cannot overwrite a more recent change.

Keep self-reflection text in the browser's direct record view for this flow. The existing coach can continue to save and read self-reflections on request. An entry is read-only until its source coaching turn finishes or expires so a retried save cannot recreate old wording. The initial version for existing rows is `1`.

## Release verification

Verify plan decisions with two independent signed-in sessions on a disposable deployment, including an older card and a new conversation. Verify self-reflections in **Week**, including cancel, a stale confirmation and the revised whole-record deletion preview. Evaluate the exact app and revised prompt together through the [prompt publishing workflow](2026-12-28-coaching-prompt-publishing-design.md) where the tool contract changes.
