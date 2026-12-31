# How progress is counted

In the physical activity pilot, [Coach and Week](architecture.md#weekly-action-plan-views) show what the person logged and how each planned activity went. [ADR 0003](adr/0003-planned-and-completed-activities.md) explains why the app tracks them separately. The [glossary](../GLOSSARY.md#activity-and-progress) defines the terms.

## Planned action status

The [outcome rules](../convex/domain/outcomes.ts) compare each planned activity's latest agreed details with the completed activity linked to it.

| Status    | When it applies                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------- |
| Fulfilled | The attempt, fallback or substitution meets its agreed criteria below.                            |
| Partial   | The attempt or fallback was shorter than agreed, or the attempt's reported intensity differed.    |
| Skipped   | The person explicitly marked the activity skipped.                                                |
| Unknown   | There is no link, the link no longer matches, or an attempt or fallback has no reported duration. |

- **Attempt at a planned action.** The activity type matches, the duration reaches the agreed minimum and any reported intensity matches the plan.
- **Fallback.** The person confirms the agreed condition applied. The activity matches the fallback type and reaches its minimum duration. Intensity does not affect this match.
- **Substitution.** The accepted entry still has the same date, type, duration, intensity and start time. A substitution can count with no reported duration. Editing a private note preserves the match.

Only a missing or incompatible link calls for follow-up. Linking a walk without its duration settles the follow-up even though the status remains unknown. Correcting the date of an accepted substitution reopens the follow-up.

## Measures

| Measure                 | How the pilot reports it                                                                       |
| ----------------------- | ---------------------------------------------------------------------------------------------- |
| Plan progress           | Count each planned activity once by status in its latest agreed week, even if the day is open. |
| Total physical activity | Count each completed activity once on the date it happened, even without a matching plan.      |
| Active days             | Count each date with at least one completed activity once.                                     |
| Known minutes           | Sum reported durations. Count activities with missing durations separately.                    |
| Consistency             | Describe activity across recorded weeks and returns after gaps.                                |

A [recorded week](../GLOSSARY.md#activity-and-progress) can have a plan and no logged activity, or just one unplanned walk. Moving a planned walk to another week leaves a reschedule in the original week until the walk moves back. A walk moved from week 52 to week 50 and back contributes only to week 52. Correcting the date of a completed activity moves its totals to the corrected date.

The [progress query](../convex/weekly.ts) covers up to 84 consecutive local dates, including empty weeks. Activity totals cover just the requested dates. When requested, `planAdherence` gives status counts for each full Monday–Sunday week that overlaps the range.

See [the 45-minute week](evals.md#the-45-minute-week) for a worked example and [Read progress](../prompts/coach-system.md#read-progress) for how Coach reports a comparison.
