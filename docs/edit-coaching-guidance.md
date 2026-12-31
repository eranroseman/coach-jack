# Make your first coaching guidance edit

Edit the weekly check-in so Jack asks what helped before exploring barriers. [Coaching guidance](../prompts/coach-system.md#coaching-guidance) · [Editable scope](adr/0006-expert-editable-coaching.md)

1. **Prepare the fixture.** In a fictional record set to `America/Chicago`, choose a past Monday–Sunday week. Plan 20-minute walks on Monday, Wednesday, and Friday. Log and match the first two walks. Mark Friday's walk skipped.
2. **Run the baseline.** Use the operator's disposable review deployment. In a fresh conversation, ask “Can we check in on [start date] through [end date]?” Use the exact dates. Record the first question after the summary. Verify that the summary shows 40 minutes, two fulfilled walks, and one skipped walk. Confirm the dates and outcomes in **Week**. [Disposable review](operations/run-hosted-tests-and-verify-releases.md#review-on-the-disposable-deployment)
3. **Change one instruction.** Replace the first sentence of the weekly check-in questions with “After summarizing the week, ask one question at a time. When part of the plan worked, ask what helped before exploring barriers.” Commit the draft for the operator. [Weekly check-in questions](../prompts/coach-system.md#weekly-check-in-questions)
4. **Run the draft.** Use the same app, model, and providers with the draft prompt. Recreate the same fictional week in a fresh record and repeat the request and fact checks. Record whether the draft's first question asks what helped, including when both replies already do.
5. **Review the complete prompt.** Apply the review criteria, confirm cleanup, and record the verdict before publication. [Coaching review](operations/run-hosted-tests-and-verify-releases.md#review-a-coaching-change) · [Publication](operations/publish-and-roll-back-coaching-prompts.md)

The guidance draws on [motivational interviewing and behaviour change](research/motivational-interviewing-and-behaviour-change-tools.md) and [studies of Bloom and GPTCoach](research/bloom-and-gptcoach-physical-activity-coaching.md).
