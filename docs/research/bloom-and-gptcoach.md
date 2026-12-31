# What Bloom and GPTCoach teach us about physical activity coaching

**GPTCoach studied the first conversation. Bloom studied how people return to a plan over several weeks.** Together they inform how our coach helps someone choose a weekly action plan and revise it when life changes. Whether an AI coach helps people stay active over the long term remains open (GPTCoach §7, p. 18 and Bloom §8, p. 22).

Section and page numbers refer to the published CHI papers. The [comparison of coaching plugins](similar-plugins.md) covers engineering patterns and testing.

## GPTCoach and the first conversation

Jörke et al., [GPTCoach: Towards LLM-Based Physical Activity Coaching](https://doi.org/10.1145/3706598.3713819), CHI 2025. [Stanford PDF](https://hci.stanford.edu/publications/2025/Joerke_GPTCoach.pdf).

**Approach.** GPTCoach adapted onboarding from Stanford’s Active Choices program. The coach explored past experiences, barriers and motivations before helping the person choose an activity goal and specify frequency, intensity, time and type (FITT). It separately selected the topic, chose a motivational interviewing technique and decided whether wearable data would help (§§4.2 and 4.4, pp. 7–9, Figure 3).

**Study.** Interviews with 12 health professionals and 10 potential coaching recipients informed the design. In a separate evaluation, 16 people each attended one supervised, hour-long session after sharing three months of HealthKit data. Researchers surveyed participants and hired six trained reviewers to assess the conversations for motivational interviewing techniques (§3.1, pp. 4–5 and §5, pp. 9–11).

**Findings and limits.** Participants rated comfort sharing concerns at 4.8 out of 5 on average and personalization of advice at 4.6. Some wanted detailed routines, while others valued flexibility. Data discrepancies could undermine trust when the coach took measurements at face value (§§6.1–6.2, pp. 12–14, Figure 4). Reviewers found that the coach often asked another question or gave information when it could have reflected the person’s reasons for change. The study left sustained behavior change and safe use without supervision untested (§6.4.1, pp. 16–17 and §7, p. 18).

## Bloom and the weekly plan

Jörke et al., [Bloom: Designing for LLM-Augmented Behavior Change Interactions](https://doi.org/10.1145/3772318.3790506), CHI 2026. [Stanford project page](https://stanfordhci.github.io/Bloom/).

**Approach.** Bloom extended GPTCoach with weekly check-ins and conversations between reviews. Its coach, Beebo, used conversation summaries, activity records and the person’s own assessment to revisit the weekly plan. People could reschedule activities or try alternatives. Bloom also displayed progress in a virtual garden and sent reminders (§§3.2–3.4, pp. 6–8).

**Study.** A four-week randomized field study included 54 iPhone and Apple Watch users in the final analysis. The full app group had 26 people. The other 28 still had planning, tracking, reflection questions and reminders, with no chatbot or AI personalization (§§5.1–5.3, pp. 11–12, Table 5 and Figure 5).

**Findings and limits.** Plans in the full app averaged 3.8 distinct activity types, compared with 2.5 in the control (§6.4, p. 18, Figure 8). The full app group reported a larger gain in satisfaction with their activity levels. Self-efficacy stayed flat in both groups. The authors reported survey results descriptively, without significance tests (§6.2, p. 16).

Both groups increased activity relative to baseline. The wearable data did not establish that adding the AI features increased activity or sustained it better than the control. The study had limited power to detect differences and compared several features together (§6.3, pp. 17–18, Table 7 and §8, p. 22).

## How the studies informed Coach Jack

| Research observation                                                                                                            | Our adaptation                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GPTCoach’s reviewers wanted more reflective listening (§6.4.1).                                                                 | [Coaching guidance on listening and advice](../../prompts/coach-system.md#coaching-guidance).                                                                |
| GPTCoach sometimes treated incomplete device data as fact (§6.2.2).                                                             | [Logging](../../prompts/coach-system.md#log-completed-activity) and [progress reporting](../../prompts/coach-system.md#read-progress).                       |
| Bloom users valued flexible adjustments and sometimes gave one-word answers to repetitive questions (§§7.2 and 7.4, pp. 20–22). | [Weekly check-ins](../../prompts/coach-system.md#weekly-check-ins) and [plan proposals](../../prompts/coach-system.md#match-a-saved-entry-or-change-a-plan). |
| Bloom evaluated its safety filters separately from the field study (§§4.2–4.3, pp. 9–10).                                       | We check [coaching safety](../../prompts/coach-system.md#safety) and [answer accuracy](../evals.md#recommended-release-checks) separately.                   |

Our [release checks](../evals.md#recommended-release-checks) assess how Coach Jack responds in specific situations. Whether people stay active over time requires a longer study.

## What the published code does

This is a static review of selected files in [GPTCoach at `e97d960`](https://github.com/StanfordHCI/GPTCoach-CHI2025/commit/e97d960664da9096128eed348ba0a8c4478a7901) and [Bloom at `4854ec3`](https://github.com/StanfordHCI/Bloom/commit/4854ec37d617e7a873b9129f739df4c0794b844d). We did not run the apps or establish which revisions the researchers deployed in the studies.

The [coaching acceptance cases](../evals.md#short-cases) test ideas drawn from this review.

### GPTCoach

GPTCoach [marks a user turn and subsequent replies as rewound](https://github.com/StanfordHCI/GPTCoach-CHI2025/blob/e97d960664da9096128eed348ba0a8c4478a7901/backend/gpt/messages.py#L205-L226) and [filters those messages out of the conversation context](https://github.com/StanfordHCI/GPTCoach-CHI2025/blob/e97d960664da9096128eed348ba0a8c4478a7901/backend/gpt/messages.py#L65-L101). This inspired Coach Jack's [handling of corrections](../../prompts/coach-system.md#coaching-guidance). The app [keeps conversation text in tab memory](../architecture.md#conversation-and-recovery).

The [message handler](https://github.com/StanfordHCI/GPTCoach-CHI2025/blob/e97d960664da9096128eed348ba0a8c4478a7901/backend/gpt/messages.py#L372-L393) selects the next dialogue state and a coaching strategy. If the first reply lacks a tool call, a [second decision](https://github.com/StanfordHCI/GPTCoach-CHI2025/blob/e97d960664da9096128eed348ba0a8c4478a7901/backend/gpt/messages.py#L426-L437) determines whether to request one. In this revision, the [decision function](https://github.com/StanfordHCI/GPTCoach-CHI2025/blob/e97d960664da9096128eed348ba0a8c4478a7901/backend/gpt/messages.py#L274-L308) accepts both yes and no but returns yes for either. The [tool dispatcher](https://github.com/StanfordHCI/GPTCoach-CHI2025/blob/e97d960664da9096128eed348ba0a8c4478a7901/backend/gpt/functions.py#L20-L43) also overrides the requested data source, granularity and date with step count, month and September 16, 2024.

See [Coach Jack's progress reporting instructions](../../prompts/coach-system.md#read-progress) for its approach to requested periods and activity history.

### Bloom

The [check-in opening](https://github.com/StanfordHCI/Bloom/blob/4854ec37d617e7a873b9129f739df4c0794b844d/backend/agents/checkin_chat.py#L54-L62) combines prior conversation summaries with [plan history](https://github.com/StanfordHCI/Bloom/blob/4854ec37d617e7a873b9129f739df4c0794b844d/backend/modules/plan_module.py#L467-L491), including the initial plan, midweek revisions and the latest plan. This informed Coach Jack's [weekly check-in instructions](../../prompts/coach-system.md#weekly-check-ins) and [weekly action plan views](../architecture.md#weekly-action-plan-views).

Bloom schedules its [check-in summary](https://github.com/StanfordHCI/Bloom/blob/4854ec37d617e7a873b9129f739df4c0794b844d/backend/agents/checkin_chat.py#L218-L228) when the conversation reaches goodbye. A person can leave before a review ends, which informed Coach Jack's [quick log instructions](../../prompts/coach-system.md#log-completed-activity).

Bloom’s [workout reminder](https://github.com/StanfordHCI/Bloom/blob/4854ec37d617e7a873b9129f739df4c0794b844d/backend/modules/notification_module.py#L299-L329) reloads the plan and checks that it is active and still contains the workout. A moved walk can still have the same identifier. See [Coach Jack's reminder delivery rules](../architecture.md#reminders).

Bloom [groups potential duplicates](https://github.com/StanfordHCI/Bloom/blob/4854ec37d617e7a873b9129f739df4c0794b844d/backend/utils/plan_utils.py#L207-L232) using time overlap, activity type and duration. Its [plan matching function](https://github.com/StanfordHCI/Bloom/blob/4854ec37d617e7a873b9129f739df4c0794b844d/backend/utils/plan_utils.py#L310-L348) can mark a planned workout complete on a same-type overlap. Coach Jack’s predecessor, the [physical activity plugin](similar-plugins.md#record-keeping-and-imports), checked for duplicate imports separately from plan progress. Importing the same short walk twice still left the planned walk partially complete. See [Coach Jack's saved-entry matching instructions](../../prompts/coach-system.md#match-a-saved-entry-or-change-a-plan).

Bloom uses different measures of completion for different purposes.

| Source                                                                                                                                                                                                                                                                                                         | Calculation                                                                           |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| [Bloom paper](https://doi.org/10.1145/3772318.3790506), §6.4, p. 18                                                                                                                                                                                                                                            | Duration of completed activities divided by duration of planned activities            |
| [Frontend progress helper](https://github.com/StanfordHCI/Bloom/blob/4854ec37d617e7a873b9129f739df4c0794b844d/frontend/context/plan/computeProgress.ts#L3-L20) and [backend utility](https://github.com/StanfordHCI/Bloom/blob/4854ec37d617e7a873b9129f739df4c0794b844d/backend/utils/plan_utils.py#L189-L205) | Completed planned workouts divided by planned workouts                                |
| [Plan history calculation](https://github.com/StanfordHCI/Bloom/blob/4854ec37d617e7a873b9129f739df4c0794b844d/backend/modules/plan_module.py#L182-L204)                                                                                                                                                        | Completed planned workouts divided by all workout entries supplied to the calculation |

For example, with three planned walks, two completed walks and one extra dance session marked unplanned, the two count formulas give 2/3 and 2/4. See [Coach Jack's measures](../progress.md#measures) and the [45-minute acceptance case](../evals.md#the-45-minute-week) for how the app treats extra activity and an agreed substitution.

## Source materials

The [GPTCoach repository](https://github.com/StanfordHCI/GPTCoach-CHI2025#licensing) requires prior written approval to use or adapt its Active Choices dialogue prompts. The [Bloom repository](https://github.com/StanfordHCI/Bloom#licensing) requires approval for its prompts and safety taxonomy. Coach Jack’s authors used the published methods to write original [coaching guidance](../../prompts/coach-system.md#coaching-guidance).
