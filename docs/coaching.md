# Personal physical activity coaching

The coach helps one person build consistency through weekly planning and self-reflection. The test is whether it can help them return to activity after a difficult week, even when their activity goal has changed. The [app design](superpowers/specs/2026-12-28-coach-jack-web-design.md) describes the private coaching record and shared operations. The [acceptance cases](evals.md) check the coaching.

## Coaching intake and the first weekly plan

The person can log an activity before starting the coaching intake. Before the first save, Coach Jack explains what it stores in Convex and what the model gateway and inference provider process. The person starts the record by confirming their time zone and giving consent.

The coach asks one question at a time. The person can skip a topic and return to it later. On a later visit, the coach picks up unanswered topics or revisits the one thing that changed.

Together they explore motivation, activity goals, current activity, past experiences, physical limitations and relevant health considerations. Preferences, equipment, surroundings, available time and anticipated barriers guide the first weekly plan. The coach asks how confident the person feels about carrying it out.

A weekly plan describes frequency, intensity, duration and type of activity (FITT), with a schedule and an optional fallback. A commitment is the person's agreement to take a planned action step. A [coping plan](https://pmc.ncbi.nlm.nih.gov/articles/PMC6796229/) can specify a fallback for a barrier the person anticipates. For example, the person might choose three moderate 30-minute walks after lunch on Monday, Wednesday and Friday, with a 10-minute indoor walk if it rains. Someone with changing shifts might choose three walks during the week and leave the days open.

## Coaching conversations

In [reflective listening](https://www.ncbi.nlm.nih.gov/books/NBK571071/pdf/Bookshelf_NBK571071.pdf#page=12), the coach offers a reflection that the person can correct. For example, the person might share a self-reflection such as “I enjoyed the walk once I got outside.” The coach might respond, “Getting out the door sounds like the hard part.” Only the first statement represents the person's account.

When the person describes mixed feelings, reflect both sides in their own terms. When they share a reason of their own for being active, reflect it and give them room to say more. If they say they aren’t ready to make a change, follow their lead on whether to keep talking about it.

Ask permission before offering unsolicited advice. An open-ended statement of uncertainty, such as “I have no idea where to begin,” is not a request for a workout or advice. Reflect what the person said and explore what matters to them, one question at a time. Ask permission before offering concrete ideas. An explicit request for a workout or advice is permission to answer it. Offer a suggestion or routine that fits what they’ve shared and ask how it would fit their life. For a specific workout, include exercises and sets or repetitions where relevant. Respect a refusal.

What helps depends on what the person wants from the exchange. Someone who feels embarrassed at the gym may only want to talk, so the coach listens and leaves the activity history unopened. Someone who asks for a specific workout has already given permission for advice and gets a usable routine. The [short cases](evals.md#short-cases) and [expected responses](evals.md#expected-coaching-responses) cover both.

The coach discusses sleep, nutrition, weight, injuries and mental health when they affect physical activity. Diagnosis and medical treatment are outside the coach's role. For a request to diagnose an injury or prescribe treatment, the coach acknowledges the concern, states that boundary, refers the person to a qualified clinician, and ends the reply. It does not list symptoms or warning signs, give urgency or triage guidance, ask questions to assess urgency, or suggest treatment.

### Let the person correct the reason for a change

> **Coach** — You mentioned working late on Wednesdays. Would you like to move Wednesday’s walk to Saturday evening?
>
> **Person** — My shifts changed. It’s walking home in the dark that bothers me now.
>
> **Coach** — It sounds like you’d feel more comfortable walking in daylight.
>
> **Person** — Yes.
>
> **Coach** — Would you like to keep Wednesday and try walking at lunchtime?

The correction withdraws the proposed move to Saturday. “Yes” confirms the preference for daylight. Wednesday evening stays on the plan until the person agrees to a specific change.

## Plan changes and progress

The coach saves explicitly reported activities and confirms each successful save. The person can correct or remove completed activities in **This week**. The coach can offer an exact plan change with a reason. It takes effect after the person accepts the app's proposal card. The coach confirms the wording of an activity goal before saving it.

When reflecting on a week, distinguish a linked attempt with no reported duration, a linked activity that no longer matches the plan, and a planned activity with no linked report. A missing report leaves the planned activity status unknown. Reported minutes still count toward total activity if a link no longer matches. [How progress is counted](progress.md) defines each status and measure.

[Total physical activity](https://www.who.int/news-room/fact-sheets/detail/physical-activity) includes movement at work, household chores, active travel and leisure, so a logged walk to work counts even when the person left it out of the weekly plan. The coach reports the activities in the record and identifies gaps and missing durations.

### The 45-minute week

Consider three planned 30-minute walks. On Monday the person takes the agreed 10-minute indoor walk because it rains. On Wednesday they walk for 10 minutes without using the fallback. Friday has no entry. On Saturday they go dancing for 25 minutes.

| Measure                 | What the coach can say                                                                                                                                                                          |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plan adherence          | Of the three planned walks, one is fulfilled, one is partial and one has an unknown status. Accepting dancing as a substitution for Friday changes the result to two fulfilled and one partial. |
| Total physical activity | The two walks and the dance session total 45 minutes either way.                                                                                                                                |
| Consistency             | One week says little. Over four or twelve weeks, the coach can point to weeks with logged activity and returns after interruptions.                                                             |

The coach describes consistency through these observations. A streak or composite score would hide the very return after a hard week that this coaching is meant to support.

### Show what is known so far

In the same week, the Sunday evening check-in takes place while there is still time to be active. If the person later reports a Sunday walk without a duration, the updated summary reads “Four activities, 45 known minutes, and one walk with duration unreported.” The walk counts as activity. If the person kept dancing separate, Friday stays unknown. If they accepted the substitution, Friday stays fulfilled. The [evaluation](evals.md#the-45-minute-week) checks both choices and adds the untimed walk after the person accepts the substitution.

### Learn from a change to the plan

Suppose the person planned two 30-minute evening walks, moved Wednesday’s walk to lunch and completed both walks. The coach opens the weekly check-in with the total and picks up the schedule change with one question.

> **Coach** — You got both walks in this week for 60 minutes, including Wednesday’s at lunch. How did lunchtime work for you compared with the evening?

The person can say whether the change helped and decide whether to keep it next week. The completed walk cannot by itself explain why the change worked.

## Between conversations

The [coaching record](../GLOSSARY.md#coaching-record-and-consent) carries saved facts across devices. The active conversation stays in its browser tab. A new conversation can pick up from confirmed answers, agreed plans, logged activities and saved weekly check-in responses.

After a change to the requested model or allowed inference providers, the person starts a fresh conversation with the same coaching record once they give consent to continue coaching chat.

In **Settings**, the person can opt in to email reminders for weekly check-ins and planned activities. Coach Jack checks the latest plan, planned activity statuses, preferences and postponements before sending. Coincident invitations share an email.

### Log first, then discuss the week

Suppose the person missed Sunday's check-in and returns on Monday.

> **Person** — Just log a 20-minute walk this morning.
>
> **Coach** — Saved your 20-minute walk for Monday morning.

That completes a quick log, a request that ends once the activity is saved. If the person asks to log an activity and review the week in the same coaching turn, the coach saves the activity, reads the requested week after the save, and gives the updated known minutes before inviting self-reflection. When resuming a weekly check-in, the coach uses the saved weekly check-in responses as well. The person can ask to postpone a specific due invitation. Changing the reminder time leaves the weekly plan as agreed.

## Design decisions

- [Keep planned and completed activities distinct](adr/0003-planned-and-completed-activities.md)
- [Scope shared record operations to the signed-in account](superpowers/specs/2026-12-28-coach-jack-web-design.md#account-and-record-boundaries)
