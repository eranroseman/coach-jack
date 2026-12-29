# How progress is counted

These definitions describe the data shown in **Week** and available to Coach. For how Coach presents it in chat, see [Read progress](../prompts/coach-system.md#read-progress).

## Planned activity status

| Status    | When it applies                                                                     |
| --------- | ----------------------------------------------------------------------------------- |
| Fulfilled | An attempt, fallback or substitution meets its agreed criteria below.               |
| Partial   | The person did some of it, such as a shorter walk or one at a different intensity.  |
| Skipped   | The person said they skipped it.                                                    |
| Unknown   | See the [conditions that produce an unknown outcome](../convex/domain/outcomes.ts). |

An ordinary attempt fulfills the plan when it matches the planned activity type, reaches the planned duration and matches the planned intensity if intensity was reported. An agreed fallback fulfills the plan when its condition applies and the attempt matches the fallback’s activity type and meets its duration threshold. An accepted substitution fulfills the plan while the accepted activity details stay unchanged, even if minutes were unreported.

Plan adherence assigns an activity to its latest agreed week, even when its day is flexible. After a move across weeks, the source week shows a reschedule.

Reporting a walk without its duration can settle a planned activity follow-up even when the status is still unknown. Correcting an accepted substitution can reopen the follow-up.

## Measures

| Measure                 | What it counts                                                                                                                |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Plan adherence          | The planned activity statuses above for the week's agreed plan.                                                               |
| Total physical activity | Every completed activity in the record by the date it happened, planned or not. Each counts once.                             |
| Active days             | Days with at least one completed activity.                                                                                    |
| Known minutes           | The sum of reported durations. Activities without a duration are counted separately.                                          |
| Consistency             | See [Consistency](../GLOSSARY.md#activity-and-progress) and [how Coach reports it](../prompts/coach-system.md#read-progress). |

A week counts as a week with plans or logged activity if it has an original weekly plan, a planned activity currently assigned to it or a completed activity dated to it after any corrections. For example, a walk moved from week 52 to week 50 and then back contributes only to week 52.

## Reminder preferences

In **Settings**, confirm your time zone, choose **Weekly check-in** or **Planned activities**, and save your preferences. The weekly check-in preference starts at Sunday at 6 PM in the record’s time zone. A planned activity needs a date and either a planned time or a configured fallback reminder time. If the fallback is blank, only activities with a planned date and time receive reminders. See the [app’s delivery rules](architecture.md#reminders).
