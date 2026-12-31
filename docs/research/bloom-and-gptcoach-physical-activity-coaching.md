# What Bloom and GPTCoach teach us about physical activity coaching

The GPTCoach study covered one onboarding conversation. Bloom's study followed plan use over several weeks. Both inform Coach Jack's design. The effect on sustained physical activity remains open.

## How the studies informed Coach Jack

- **Onboarding and check-ins.** Use the person's own reasons to guide the plan and their account of the week to guide reflection. [Coaching guidance](../../prompts/coach-system.md#coaching-guidance)
- **Activity data.** Explain gaps in the saved record. [Logging instructions](../../prompts/coach-system.md#log-completed-activity) · [Progress reporting](../../prompts/coach-system.md#read-progress)
- **Evaluation.** Assess safety, accuracy, and coaching conduct from what happens in each fictional scenario. Bloom tested its safety filters separately from its field study. [Bloom, §§4.2–4.3](https://arxiv.org/html/2510.05449#S4) · [Coaching review](../operations/run-hosted-tests-and-verify-releases.md#review-a-coaching-change)

## GPTCoach and the first conversation

GPTCoach adapted the Active Choices onboarding conversation to explore experience, motivation, and barriers, then turn a goal into an activity plan. Six trained reviewers assessed motivational interviewing in a supervised, single-session study of 16 people who shared three months of HealthKit data. Participants rated comfort sharing concerns at 4.8 out of 5 and advice personalization at 4.6. Reviewers found missed chances to reflect participants' reasons for change. Taking incomplete or incorrect device data at face value could undermine trust. [Jörke et al., CHI 2025, §§4–7](https://hci.stanford.edu/publications/2025/Joerke_GPTCoach.pdf)

## Bloom and the weekly plan

Bloom added weekly check-ins and conversations between reviews. In a four-week randomized field study, 26 people used the full app and 28 used a control app with planning, tracking, fixed reflection questions, and reminders. Participants valued flexible adjustments. Some gave short answers when questions felt repetitive. Plans averaged 3.8 distinct activity types in the full app group and 2.5 in the control. Descriptive survey results showed a larger gain in self-reported satisfaction and stable self-efficacy in both groups. Activity rose in both groups. The between-group analysis had limited power to detect an effect from the AI features. [Jörke et al., CHI 2026, §§5–8](https://arxiv.org/html/2510.05449)

## What the published code does

The review examined selected files in [GPTCoach at e97d960](https://github.com/StanfordHCI/GPTCoach-CHI2025/commit/e97d960664da9096128eed348ba0a8c4478a7901) and [Bloom at 4854ec3](https://github.com/StanfordHCI/Bloom/commit/4854ec37d617e7a873b9129f739df4c0794b844d). The studies and code review provide separate evidence.

- **Corrections.** GPTCoach omits rewound turns from later context. The [corrected-premise case](../../scripts/prompt-record-cases.mts#L430) tests Coach Jack's response when the reason for a proposal changes. [GPTCoach rewind](https://github.com/StanfordHCI/GPTCoach-CHI2025/blob/e97d960664da9096128eed348ba0a8c4478a7901/backend/gpt/messages.py#L205-L226) · [Context filtering](https://github.com/StanfordHCI/GPTCoach-CHI2025/blob/e97d960664da9096128eed348ba0a8c4478a7901/backend/gpt/messages.py#L65-L101)
- **Check-ins and reminders.** Bloom starts check-ins with prior summaries and plan revisions. It schedules a summary at goodbye and checks that a workout is still planned before sending a reminder. Coach Jack saves [confirmed check-in responses](../../prompts/coach-system.md#weekly-check-ins) during the conversation and rechecks [reminder eligibility](../architecture.md#reminders) at delivery. [Bloom check-in opening](https://github.com/StanfordHCI/Bloom/blob/4854ec37d617e7a873b9129f739df4c0794b844d/backend/agents/checkin_chat.py#L54-L62) · [Check-in summary](https://github.com/StanfordHCI/Bloom/blob/4854ec37d617e7a873b9129f739df4c0794b844d/backend/agents/checkin_chat.py#L218-L228) · [Reminder check](https://github.com/StanfordHCI/Bloom/blob/4854ec37d617e7a873b9129f739df4c0794b844d/backend/modules/notification_module.py#L299-L329)
- **Plan credit.** Bloom can match a completed workout to a planned workout of the same type when their times overlap. The paper reports completed duration as a share of planned duration. The progress helper divides completed planned workouts by planned workouts. Plan history divides by every workout in its input. Coach Jack keeps [planned and completed actions distinct](../adr/0003-planned-and-completed-activities.md) and asks for agreement before counting a substitution. [Bloom matching](https://github.com/StanfordHCI/Bloom/blob/4854ec37d617e7a873b9129f739df4c0794b844d/backend/utils/plan_utils.py#L310-L348) · [Paper, §6.4](https://arxiv.org/html/2510.05449#S6.SS4) · [Progress helper](https://github.com/StanfordHCI/Bloom/blob/4854ec37d617e7a873b9129f739df4c0794b844d/frontend/context/plan/computeProgress.ts#L3-L20) · [Plan history](https://github.com/StanfordHCI/Bloom/blob/4854ec37d617e7a873b9129f739df4c0794b844d/backend/modules/plan_module.py#L182-L204)

For other approaches to resuming intake, saving records, or evaluating coaching, see the [coaching plugin comparison](coaching-plugin-comparison.md).

## Source materials

Stanford requires prior written approval to use GPTCoach's Active Choices dialogue prompts or Bloom's prompts and safety taxonomy. Coach Jack's [original guidance](../../prompts/coach-system.md#coaching-guidance) draws on published methods. [GPTCoach license](https://github.com/StanfordHCI/GPTCoach-CHI2025#licensing) · [Bloom license](https://github.com/StanfordHCI/Bloom#licensing)
