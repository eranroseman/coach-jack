# Make your first coaching guidance edit

Edit [Coaching guidance](../prompts/coach-system.md#coaching-guidance) so Jack asks what helped before exploring barriers in the weekly check-in. [ADR 0006](adr/0006-expert-editable-coaching.md) defines what coaching experts can edit.

The same section covers all six pillars. You can change how Jack explores a meal someone wants to keep, responds to a shared sleep rating or asks about a setback. Leave [App behavior](../prompts/coach-system.md#app-behavior), both date placeholders and the headings intact. The app controls rating access, approvals and progress. For educational content, compare Jack’s answer with the article in **Coach → Knowledge library**. Keep the reviewed sources there so readers and Jack use the same material.

Ask an operator to test the baseline and draft using the [disposable review procedure](operations/run-hosted-tests-and-verify-releases.md#review-on-the-disposable-deployment). Use the same app revision, model, providers, local date and fictional inputs for both. A coaching expert should read both actual replies during the review windows. Keep only redacted judgments.

In a fictional record set to `America/Chicago`, choose a past Monday–Sunday week. Plan 20-minute walks on Monday, Wednesday, and Friday. Log and match the first two walks. Mark Friday's walk skipped.

1. **Try the current guidance.** In a fresh conversation, ask “Can we check in on [start date] through [end date]?” Use the fictional week's exact dates. Note the first question after the summary.
2. **Change one instruction.** In a draft of [Weekly check-in questions](../prompts/coach-system.md#weekly-check-in-questions), leave the rest of the file unchanged and replace only the first sentence under that heading with “After summarizing the week, ask one question at a time. When part of the plan worked, ask what helped before exploring barriers.”
3. **Compare the replies.** Ask the operator to run the committed draft. Recreate the fictional week on that deployment and repeat the request in a fresh conversation. Look for a first question such as “What made it easier to walk on those two days?” If both replies ask what helped first, record that both met the criterion. That result alone cannot show a change in behavior.
4. **Check the facts.** Both summaries should show 40 minutes, two fulfilled walks, and one skipped walk. After each run, verify the dates and outcomes in **Week**.

Use the [review criteria](operations/run-hosted-tests-and-verify-releases.md#review-a-coaching-change) to assess the complete prompt before [publishing the revision](operations/publish-and-roll-back-coaching-prompts.md).

The guidance draws on [motivational interviewing and behaviour change](research/motivational-interviewing-and-behaviour-change-tools.md) and [studies of Bloom and GPTCoach](research/bloom-and-gptcoach-physical-activity-coaching.md).
