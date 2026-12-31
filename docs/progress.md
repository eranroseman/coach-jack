# How progress is counted

[Coach and Week](architecture.md#weekly-action-plan-views) show what the person logged and how each planned activity went. [ADR 0003](adr/0003-planned-and-completed-activities.md) explains why the app tracks them separately. The [glossary](../GLOSSARY.md#activity-and-progress) defines the terms.

## Planned action status

The [outcome rules](../convex/domain/outcomes.ts) compare each planned activity's latest agreed details with the completed activity linked to it.

| Status    | When it applies                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------- |
| Fulfilled | The attempt, fallback or substitution meets its agreed criteria below.                            |
| Partial   | The attempt or fallback fell short of a target, or fewer occasions are confirmed than planned.    |
| Skipped   | The person explicitly marked the activity skipped.                                                |
| Unknown   | There is no link, it no longer matches, or the report lacks details needed to judge the target. |

- **Attempt at a planned action.** The pillar and action match. For a simple action, doing it is enough. For a timed action, the duration reaches the agreed minimum and any reported intensity matches. For strength training, count sets that reach the agreed repetitions. Two sets of ten qualify for a two-by-ten target. One set of twenty falls short.
- **Fallback.** The person confirms the agreed condition applied. The action meets the agreed fallback criteria.
- **Substitution.** The accepted entry still has the same pillar, date or week, type, repetitions, duration, intensity and start time. A substitution can count with no reported duration. Editing a private note preserves the match.

Only a missing or incompatible link calls for follow-up. Linking a walk without its duration settles the follow-up even though the status remains unknown. Correcting the date of an accepted substitution reopens the follow-up.

## Measures

| Measure                 | How Coach and Week report it                                                                       |
| ----------------------- | ---------------------------------------------------------------------------------------------- |
| Plan progress           | Count each planned activity once by status in its latest agreed week, even if the day is open. |
| Completed actions       | Count every logged action once across all pillars, including actions with only a week.         |
| Total physical activity | Count movement entries once each, including untimed and undated sessions.                     |
| Active days             | Count each known date with at least one movement entry once.                                     |
| Known minutes           | Sum movement minutes. Count missing movement durations separately. Never infer time from reps.                    |
| Consistency             | Describe activity across recorded weeks and returns after gaps.                                |

A [recorded week](../GLOSSARY.md#activity-and-progress) has an original plan, an action assigned to it, or a logged action. Even a single unplanned lunch counts. Moving a planned walk to another week leaves a reschedule in the original week until the walk moves back. A walk moved from week 52 to week 50 and back contributes only to week 52. Correcting the date of a completed activity moves its totals to the corrected date.

The [progress query](../convex/weekly.ts) covers up to 84 consecutive local dates, including empty weeks. A full Monday–Sunday week includes actions with no known date. For a partial week, count only entries dated inside the range and disclose how many undated actions were excluded. The recorded flag still describes the whole week. When requested, `planAdherence` gives status counts for each full Monday–Sunday week that overlaps the range.

See [the 45-minute week](evals.md#the-45-minute-week) for a worked example and [Read progress](../prompts/coach-system.md#read-progress) for how Coach reports a comparison.
