# Personal coaching

## Reviewing how Jack coaches

As a coaching expert, you can change how Jack listens, asks questions and responds to setbacks in [Coaching guidance](../prompts/coach-system.md#coaching-guidance). [ADR 0006](adr/0006-expert-editable-coaching.md) explains which choices you control and which belong to the app.

### Make your first edit

Try changing the order of reflection questions in a weekly check-in. The aim is to help the person notice what worked before discussing barriers.

1. **Try the current guidance.** Have an operator prepare the [fictional week](superpowers/specs/2026-12-31-lifestyle-coaching-design.md#acceptance-scenarios) with three planned 20-minute walks, two completed and one skipped. Ask Jack, “Can we check in on this week?” Notice the first question after the summary. Stop before answering it.
2. **Change one instruction.** In a draft of [Weekly check-in questions](../prompts/coach-system.md#weekly-check-in-questions), replace the first sentence with “After summarizing the week, ask one question at a time. When part of the plan worked, ask what helped before exploring barriers.” Leave the rest of the guidance and [App behavior](../prompts/coach-system.md#weekly-check-ins) in place.
3. **Compare the replies.** Have the operator run the draft in a fresh conversation with the same week and request. Does Jack first ask something like “What made it easier to walk on those two days?” Judge the purpose of the question, allowing for different wording.
4. **Check the facts.** Both replies should start with the same summary of 40 minutes, two fulfilled walks and one skipped walk. The plan and saved responses should remain unchanged.

An operator [evaluates the complete prompt](evals.md#recommended-release-checks) and [publishes the reviewed revision](operations/prompt-publishing.md) separately. Editing the draft leaves the live prompt unchanged.

## Current physical activity pilot

Coach Jack helps people return to physical activity when their circumstances or goals change. The research below explains the approach. The [system prompt](../prompts/coach-system.md) is the source for current coaching instructions and examples.

- [App behavior](../prompts/coach-system.md#app-behavior) covers safety, logging, plan changes, progress, check-ins and reminders.
- [Coaching acceptance](evals.md) supplies fictional scenarios and observable results. The [45-minute week](evals.md#the-45-minute-week) is a worked fixture.
- [How progress is counted](progress.md) explains the measures behind the weekly view.

## Planned expansion to six pillars

The [six-pillar design and acceptance scenarios](superpowers/specs/2026-12-31-lifestyle-coaching-design.md) describe the approved expansion beyond the physical activity pilot.

People can choose any pillar or describe what they want to change in their own words. Someone trying to feel more rested might put their phone away before bed for a week while keeping their usual walks. Both fit in [one weekly action plan](adr/0004-lifestyle-coaching.md). A walk with a friend can also [fulfill two commitments](adr/0002-shared-completion.md).

The weekly check-in covers what happened and what to try next. A separate, optional lifestyle review lets people compare their satisfaction with each pillar every four weeks. They [choose what to share with Coach](adr/0005-selective-sharing.md).

### Education across the six pillars

The design calls for one curated knowledge library that people and Coach can both use. These examples illustrate the [six pillars of lifestyle medicine](https://lifestylemedicine.org/about-aclm/research-and-quality/recommendations-standards/).

| Pillar                        | Example topic                          | An action someone might choose              |
| ----------------------------- | -------------------------------------- | ------------------------------------------- |
| Physical activity             | Fitting movement into a workday        | Walk after lunch on three days this week    |
| Nutrition                     | Preparing meals with whole plant foods | Pack a bean salad for lunch twice this week |
| Restorative sleep             | Winding down in the evening            | Put the phone away before bed for a week    |
| Stress management             | Making space to unwind                 | Take a quiet break after work               |
| Positive social connection    | Reconnecting with friends              | Invite a friend to join Wednesday's walk    |
| Avoidance of risky substances | Finding support for quitting tobacco   | Contact a smoking cessation service         |

## Research and design

- [Using the Lifestyle Medicine Handbook in Coach Jack](research/lifestyle-medicine-handbook.md) maps each pillar to a possible weekly action and follow-up question.
- [Nutrition and physical activity in a weekly action plan](research/dietary-and-physical-activity-guidelines.md) checks the US guideline editions and explores flexible meals, short walks and untimed strength sessions.
- [Motivational interviewing and behaviour change](research/motivational-interviewing-and-behaviour-change.md)
- [Reflective listening in motivational interviewing](https://www.ncbi.nlm.nih.gov/books/NBK571071/pdf/Bookshelf_NBK571071.pdf#page=12)
- [Coping plans and anticipated barriers](https://pmc.ncbi.nlm.nih.gov/articles/PMC6796229/)
- [Physical activity in daily life](https://www.who.int/news-room/fact-sheets/detail/physical-activity)
- [What Bloom and GPTCoach teach us](research/bloom-and-gptcoach.md)
- [Comparison of coaching plugins](research/similar-plugins.md)
- [Coaching record and consent](../GLOSSARY.md#coaching-record-and-consent)
- [Keep planned and completed actions distinct](adr/0003-planned-and-completed-activities.md)
- [Coach Jack architecture](architecture.md)
