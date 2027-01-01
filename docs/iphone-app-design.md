# iPhone app design

Status: approved on December 31, 2026. A technical review then added details, which the owner approved on January 1, 2027. The [behavior change methods](#behavior-change-methods), [pipeline](#pipeline) and [Promptfoo trial](#coaching-evaluations) were approved on January 1, 2027. Only the [proof app](#the-iphone-proof) is built so far.

Coach Jack becomes a React Native app, built with Expo, for iPhone first. The web app is three days old and has no users, so this is a new design that uses the web app as a blueprint. It keeps the coaching model in the [glossary](../GLOSSARY.md) and most of the Convex backend, and it replaces the screens. The [architecture guide](architecture.md) still describes the web app as it runs today.

Four decisions have their own records: [going native](adr/0007-native-iphone-app.md), [Convex with a small offline store](adr/0008-convex-with-phone-outbox.md), [stored conversations](adr/0009-stored-coaching-conversations.md), and [designed cards](adr/0010-designed-coach-cards.md).

## Build order

1. **[iPhone proof](#the-iphone-proof).** Build no product screens until it passes.
2. **Phase 1.** Everything in this document except health data.
3. **Retire the web app.** Move the coaching evaluations off the browser first, then delete it. After that move, phase 1 may break the web app, because nobody uses it. Make no product changes to it before then.
4. **[Phase 2](#phase-2-health-data).** Health data, after its own design round.

Android follows phase 2. Keep the code cross-platform where that costs nothing.

The app lives in this repository beside `convex/`. Everyone starts with a fresh coaching record.

### The iPhone proof

Prove the same app in three places, cheapest first:

1. **Android phone.** A local development build with a local backend. It needs no paid account and should catch most mistakes in sign-in, the queue and encryption.
2. **iPhone simulator.** On GitHub's Mac machines. Also free.
3. **Real iPhone.** The proof passes only here, because iOS treats closed apps and locked storage differently. Use Expo's cloud build, which needs no Mac but [needs a paid Apple Developer account](https://docs.expo.dev/tutorial/eas/ios-development-build-for-devices/).

The proof schedules its notification on the phone, which [works with a free account](https://expo.dev/blog/apple-developer-program-explained-free-vs-paid). Notifications sent by the server and TestFlight need the paid account, so phase 1 does too.

In an installed development build, with no network connection for steps 2 and 3:

1. Sign in with an invite code, username and password.
2. Log an action and force-quit the app immediately after saving.
3. Reopen the app. The week and the waiting log are visible, and the person is still signed in.
4. Reconnect. The action appears in the coaching record exactly once.

Repeat it in these cases. Each time every log must survive and save once:

- The session has expired.
- A planned action changed after the phone cached it.
- The same log is sent twice.
- Two offline logs count toward one repeated plan, such as "walk three times". Both keep their match.
- The person taps **Done** on a notification while the app is force-quit and the phone is locked.

Also confirm that the phone database is encrypted, because SQLCipher [does nothing and reports no error](https://docs.expo.dev/versions/v58.0.0/sdk/sqlite/) when it is missing from the build.

**Status, January 1, 2027.** The [proof app](../mobile/README.md) passes on a Pixel 9 and in an iPhone simulator, except for the locked phone. That Pixel has no screen lock, and a simulator can't stand in for a locked iPhone. Sending the same log twice was tested only on the Pixel, because that code is the same on both. The real iPhone is next.

If it fails and we can't fix it, reopen the [backend decision](adr/0008-convex-with-phone-outbox.md).

## Screens

The app has three tabs: **Week**, **Coach** and **Settings**. It opens on Week, with today's actions at the top. It uses standard iPhone controls and navigation, supports dark mode, and keeps the web app's green palette. Define the colors in one place so they are easy to change. Distinguish pillars with icons and labels, not color alone.

The knowledge library opens from Coach. Its articles ship inside the app, so people can read them without a connection.

### First use

1. Create a username and password, then enter an invite code.
2. Accept what is stored and who can see it.
3. Choose **Plan with Jack** or **Plan it myself**. Ask for permission to send chat to the AI provider only when the person chooses Jack.
4. Ask about notifications after the first plan exists.

The lifestyle review stays optional. Jack can suggest it later.

### Without Jack

Week, logging and Settings never depend on Jack. Today, several tasks exist only as Coach tools. Add a short weekly check-in form, which saves the same [responses](../GLOSSARY.md#coaching-conversations) as a check-in with Jack, and a way to match a saved entry to a planned action. Saving a new self-reflection stays with Jack for now.

### Behavior change methods

The app supports planning and follow-through. Jack helps people explore their reasons and work around barriers. In [Bloom's four-week study](https://arxiv.org/html/2510.05449), people in both groups credited plans, an always-visible display and notifications for keeping them accountable. Those who also had the AI coach rarely named it as the main source, but said it helped them adjust plans.

**If-then plans.** Planning starts with the cue, and the plan reads as a sentence: "When I finish lunch on Tuesday, I'll walk for 20 minutes." The form supplies "When" and "I'll". Every action can have a cue. Today the schema stores one only on routines, so move it to the planned action and update Jack's planning tool and the approval card. The form then offers an optional fallback: "If it rains, I'll walk indoors." In a [meta-analysis of 642 tests](https://doi.org/10.1080/10463283.2024.2334563), if-then wording had a larger effect than plain schedules (d = .43 against .29). Exercise improved when intentions were strong (d = .31) and not at all when they were weak, so never press someone to plan. Correcting for publication bias lowers the overall effect of planning to .15.

**The person's reason.** The planning form asks "What do you hope for?" beside the action, not in a collapsed section. Week shows the answer in the person's words. Jack saves it in the action's existing `hopedFor` field when he helps plan, and returns to it after a setback by asking whether it still fits. That needs two changes: `readReview` must return the reason, and his instructions must let him look it up during a talk about a barrier. It never appears in the widget or a notification.

**Confidence.** Before approving an action, the person can rate how confident they are of doing it, from 0 to 10. If the rating is low, the app asks what would make the action easier and offers a shorter version, fewer days or a fallback. The person can skip the rating or approve the plan unchanged. Save the [confidence rating](../GLOSSARY.md#goals-and-planning) with the action, where Jack can see it, and say so beside the picker. The schema has no field for it. Store it on the planned occasion, not among the details a routine copies into each new week. Offer to rate again when the action changes. Don't average ratings or use them as a score.

**What got in the way.** A follow-up accepts "Didn't happen" as an answer, with an optional reason. See [Notifications](#notifications). Save the reason with the skipped action, and return it from `readWeek` and `readReview`. Jack can use it to suggest a fallback or an easier step, which the person must approve. Interventions that paired self-monitoring with another self-regulation technique, such as goal setting or feedback, [had larger effects than other interventions](https://pubmed.ncbi.nlm.nih.gov/19916637/) (0.42 against 0.26).

The app has no streaks, combined scores or public sharing.

### Rest days

The person can mark today or tomorrow as a [rest day](../GLOSSARY.md#goals-and-planning) in Week, without giving a reason. Scheduled actions on that day show as "Rest day" instead of skipped, stay out of the week's progress, and send no follow-ups. An action the person does and logs anyway still counts. Past days can't be marked, and marking a day needs a connection, like other plan changes.

### Ask Jack about this

Each action and goal in Week has **Ask Jack about this**. It opens Coach with the item quoted above an empty message box, and sends nothing until the person writes. Jack receives the item's record ID, so he reads its current details. He can't change Week from there without the usual approval.

### Widget

The home screen widget shows progress for the week and the next planned action. Tapping it opens Week. It never shows an action's name, because iOS stores widget data unencrypted and [includes it in backups](https://developer.apple.com/documentation/foundation/userdefaults). Show the next action's day and time. Clear the widget when the person signs out or deletes the account.

## Coach

### Conversations

The person sees one continuous thread with dated dividers. Each section is a [coaching conversation](../GLOSSARY.md#coaching-conversations). A new one starts when:

- a weekly check-in with Jack begins (the form doesn't start one)
- the person returns after an overnight gap
- the person taps **New topic**

Permission to share a rating in one conversation ends with that conversation.

The server stores messages and replies until the person deletes them. Deleting a conversation removes its messages and summary and keeps logged actions, plans and goals.

### What Jack can see

- the coaching record, through the existing tools
- the full text of the current and previous conversations
- a [summary](../GLOSSARY.md#coaching-conversations) of each older conversation

The server writes one summary when a conversation ends, as a few short points. Leave crisis details out of it.

Settings has a **What Jack remembers** page that lists the points by conversation. The person can correct or remove each one, or delete the whole summary. Removing a point changes only the summary, and Jack can still see the full text of the current and previous conversations. The page says so and offers to delete the conversation.

Ratings and deleted facts need extra care, because old messages can repeat them:

- Leave anything that involved a one-time rating out of both later context and summaries. Record on each turn which ratings Jack received, so the server can apply this rule.
- When the person changes, deletes or stops sharing a rating, or deletes a saved fact, stop sending Jack the messages and summaries written before that change. The person can still read them. Today the browser enforces this by clearing its history when the record's `contextVersion` changes. The server must take over that check.
- When the person updates a saved fact, such as "I have dumbbells now", keep the earlier messages and summaries. Tell Jack that the saved fact replaces anything older.

### Replies

Sending a message saves it and schedules the reply on the server, so the reply finishes even if the phone closes the app. The app shows that Jack is working, then the whole reply. If the person has left, send a "Jack replied" notification. Word-by-word streaming can come later if replies feel slow.

Keep the current checks on consent, the latest turn, and proposal versions. They protect against concurrent devices and stale facts, which storing conversations doesn't solve.

Scheduled functions [have no signed-in user and run an action at most once](https://docs.convex.dev/scheduling/scheduled-functions), so these checks can't work as they do today. Check the person's identity when saving the message, and pass the record and turn IDs to the scheduled reply. It loads the record by ID and checks access with `getPilotForUser`, as [email reminders](../convex/reminders.ts) already do. Mark a failed reply promptly and let the person retry it.

### Cards

Jack chooses from cards we design and fills them with record IDs and short text. Every card has a plain-text version, and Settings has a switch that turns cards off.

| Card              | Purpose                                                                      | Order |
| ----------------- | ---------------------------------------------------------------------------- | ----- |
| Suggested replies | One row of short answers above the message box, hidden when the person types | First |
| Quick pickers     | Day, time, duration and confidence, with free typing always available        | First |
| Options           | Shorten, move or swap an action when a plan slips                            | First |
| Guided activity   | A short exercise assembled from parts such as a timer, steps and a question  | Later |

Cards are a trial. Keep a card only if it helps: run the same coaching scenarios with and without it, and ask testers which they prefer. Consider letting Jack fill one marked area of Week only after cards prove useful.

These limits apply to every card:

- The app draws every approval button and describes the exact change. Jack's own words are labeled as his and have a length limit.
- A suggested reply sends an ordinary message. It never approves a change.
- The server loads displayed numbers from the record. Jack supplies no URLs.
- An invalid card falls back to text.
- Controls carry their own accessibility roles and labels and work at the largest text size.

The evidence is thin. We found no study showing that AI-arranged screens change health behavior over several weeks. In a [one-session randomized study of 237 students](https://arxiv.org/pdf/2604.07558), exercises assembled from prepared parts reduced stress more than a fixed AI exercise did.

## Notifications

| Notification    | When                                          | Buttons                                     |
| --------------- | --------------------------------------------- | ------------------------------------------- |
| Follow-up       | After a planned action should have ended      | **Done**, **Didn't happen**, **Reschedule** |
| Weekly check-in | At the chosen day and time                    | None. It opens the check-in                 |
| Jack replied    | When a reply finishes after the person leaves | None. It opens the conversation             |

- **Done** opens the app and logs the action with its planned details, which the person can edit there. It counts as approval because they agreed to those details when planning. It opens the app because iOS can [lose a background tap](https://docs.expo.dev/versions/v58.0.0/sdk/notifications/) when the app isn't running.
- **Didn't happen** opens the app and marks the planned action as skipped. The app then asks what got in the way, with a few common answers, free text and **Skip**. Use no blame and no warning colors. The person can undo it in Week, which also removes the reason. If the phone hasn't tried to send the answer yet, undo removes it from the queue. If they later log the action, ask whether to count it, then clear the skip and save the match together.
- **Reschedule** opens the action in Week.
- The weekly check-in opens Jack's check-in, or the form if the person hasn't allowed AI chat.
- Send at most two follow-ups and check-ins a day in total. Keep one place for a check-in due that day, and send follow-ups in the order they fall due. Don't send the rest later. Week shows those actions as waiting for an answer. "Jack replied" doesn't count toward the limit.
- Keep lock screen text neutral, such as "How did today's plan go?"
- Notifications replace email reminders.

### Follow-up timing

The [existing scheduler](../convex/reminderSchedule.ts) sends at the planned start time, which is too early to ask how an action went. Change the timing:

| Planned action             | Follow-up                                                                       |
| -------------------------- | ------------------------------------------------------------------------------- |
| Has a start time           | After the planned duration, or an hour after the start if no duration is agreed |
| Has a day but no time      | At the evening time set in Settings                                             |
| Flexible, with no day      | None. The weekly check-in covers it                                             |
| Would be asked after 21:00 | The next morning                                                                |

Follow-ups currently expire at midnight, so an evening action needs a later expiry.

### Delivery

- Keep the scheduler's eligibility check just before delivery.
- Skip a follow-up if the person was just using the app. Week still shows the action as waiting for an answer.
- Tapping a notification opens the exact action, check-in or conversation.
- Save **Done** and **Didn't happen** through the same queue as offline logs, because a tap can arrive twice or without a connection. Derive the submission ID from the notification's occurrence, so a repeated tap logs once.
- **Done** saves nothing if the planned occasion already has a matching log, on the server or in the queue. **Didn't happen** also saves nothing if a matching log exists. Clear a follow-up from the phone when its action is logged or skipped, and clear outdated ones when the app next opens.
- The current retry relies on an idempotency key from Resend, the email service. Expo's push service has none. Set `collapseId` to the delivery ID so that a retry replaces the first notification.

## Offline use

Offline use covers two things: viewing this week's plan and recording what happened, which means logging an action or answering "Didn't happen". The library's articles also open offline because they ship with the app. Chat and plan changes need a connection.

- The phone keeps an encrypted copy of the current week, next week's plan and upcoming routines, and a queue of unsent logs. Without next week, someone who opens the app offline on Monday would see no plan. Write each log to the queue before sending it.
- Each queued log keeps its submission ID and original arguments. The server already [returns the original confirmation for a repeated submission](../convex/activities.ts) and rejects changed arguments.
- Show a waiting log as waiting. Once the phone has tried to send it, the server may already have it, so allow edits and undo only after the server answers.
- Keep the time each log was written, and use it for the log's date even if the log is sent days later.
- A log that keeps failing doesn't block the others.
- Show the week and queue before sign-in finishes. Offline, Convex can't confirm the session and keeps reporting that it is loading.
- Tie the queue to one coaching record, so logs never reach another account on the same phone.
- Exclude the phone copy from iCloud backup. Apple [bars storing personal health information in iCloud](https://developer.apple.com/app-store/review/guidelines/).
- A failed session or a server rejection never deletes a log.
- Save a late log even when a matched plan has changed. Today one changed plan [rejects the whole log](../convex/actionMatches.ts). Add a save path that keeps the action and its valid matches. A match is valid while the agreement it came from is unchanged: the plan is active and has the same week, action type, pillar and completion criteria. Comparing version numbers alone would reject the second of two offline logs, because the first raises the version.
- Store any dropped match with the log's receipt and return it on every retry, so the phone can tell the person. Compare retries by the original arguments, before any match is dropped.
- Save a queued **Didn't happen**. Today's [skip](../convex/planChanges.ts) needs the current plan version, has no submission ID and deletes existing matches. Add a mutation that takes a submission ID, checks the agreement as above, saves nothing if a match exists, and keeps a receipt without an activity. Send the optional reason as a separate queued item, so the skip is saved even if the person never answers.
- Signing out or deleting the account erases the phone copy. Warn first if logs are waiting. Erase the logs, the week and the session in one database transaction, so it can't stop halfway. Sign-out works offline. The server then ends the session when it expires.

## Accounts, privacy and consent

- **Sign-in.** Use Convex Auth's username and password method with invite codes, which replace email matching. Its sign-up accepts no extra fields, so joining takes two steps: sign-up creates an account with no access, then a signed-in call redeems the code. Only accounts that have redeemed a code can use the app. Resume at the second step if it was interrupted. Keep the session in the encrypted phone database, whose key is in the iPhone keychain, so that signing out erases everything in one step. Extend its default 30-day limit. Convex documents this method for web apps only, so the iPhone proof must cover it. Revisit Sign in with Apple when Convex Auth supports it on React Native, or before a public release.
- **Operator tasks.** The operator creates invite codes and restores access for people who are locked out, both by command. There is no admin screen. Convex Auth has no supported operator password reset, and its source says app code must not call the function that sets one (`_internal_dangerous_setPassword`). Instead, issue a recovery code that attaches a new sign-in to the existing coaching record and ends the old one.
- **Chat permission.** People can withdraw it in Settings. The current notice promises this, but neither the web app nor the backend supports it. Keep the consent version number when permission is withdrawn. Restarting it would let a later agreement reopen unfinished turns and one-time ratings. After the person agrees to chat again, or to a new AI model or provider, Jack continues with their earlier conversations and summaries. Before they agree, say that these will be sent and name the provider, and let them delete conversations first. One-time ratings stay expired.
- **Who can read conversations.** The consent notice says that the operator can technically open stored conversations and will do so only when someone reports a problem or asks for help.
- **Wellness notice.** Coach states that Jack offers general wellness support, not medical advice, and suggests seeing a clinician before making medical decisions.
- **Reporting a reply.** Every reply has a **Report** button. It shows the person what will be shared, then sends the operator that reply and the message before it.
- **Deletion.** People can delete their account in the app. Remove the coaching record, conversations, summaries, reports, push tokens, sign-in details and phone copy. Today only the coaching record is deleted. Convex Auth 2.1.0 can delete the username and end sessions, but it has no function to delete the stored password hash. Add that function with a small patch to the pinned version, based on [Convex's proposed fix](https://github.com/convex/convex-auth/pull/924), and drop the patch when Convex releases its own. Check in CI that the function exists, because an older npm can skip a patch without an error. Until this works, don't tell people that all sign-in details are removed.

## Testing with people

The owner tests alone first, with the app installed directly on their iPhone. Before an outside tester joins:

- Resolve the data-handling part of [issue #3](https://github.com/eranroseman/coach-jack/issues/3): the production route, written terms on retention, review and training, and a consent notice that matches them. Otherwise switch to a provider with clear terms. Its checks on the hosted-test route collector end with that tooling.
- Pass Apple's TestFlight review. It expects [account deletion, consent for third-party AI, and compliance with the other review guidelines](https://developer.apple.com/app-store/review/guidelines/). TestFlight builds expire after 90 days.

Enroll in the Apple Developer Program as an individual for now. Apple says apps that ["require sensitive user information should be submitted by a legal entity"](https://developer.apple.com/app-store/review/guidelines/) (5.1.1(ix)). We judge that a general wellness app is outside its main target, but the wording leaves room for a rejection. Keep medical claims out of the app. Move to an organization account if Apple rejects it on this ground. A research study should be published by the institution that runs it, with ethics approval.

The main question is whether people still plan and log after the novelty fades. For each tester, check whether they made a plan and logged in weeks 3 and 4, then ask what helped and what they ignored. Use counts from the coaching record. Add no analytics service and don't read conversations.

## Testing and release

Keep the backend tests, the coaching evaluation cases, and [prompt publishing and rollback](operations/publish-and-roll-back-coaching-prompts.md).

### Pipeline

| When                            | What runs                                                                                                                               |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Every change                    | On GitHub Actions: backend tests, type checks, and tests for screens, the offline queue and notification actions                        |
| A change to Jack's instructions | [Coaching evaluations](#coaching-evaluations) compare the old and new versions. An operator reviews the result, then publishes          |
| A change that reaches the app   | The owner's phone gets a new Expo build if native code changed, or an over-the-air update if not. Its backend deploys first             |
| Before a build goes to testers  | An automated simulator run signs in, plans, logs and checks in. A person repeats the [iPhone proof](#the-iphone-proof) on a real iPhone |
| Release to testers              | The testers' own backend first, then the app through TestFlight                                                                         |

- **Match updates to builds.** Use Expo's [fingerprint policy](https://docs.expo.dev/eas-update/runtime-versions/), so an update reaches only builds with matching native code. Give the owner and the testers separate update channels.
- **Keep the backend compatible.** An installed app can be older than the backend. Keep backend changes compatible with every version still in use, and remove old fields and functions only after those versions are gone.
- **Recover each part separately.** Republish the previous over-the-air update, roll back the prompt, or fix the backend with a new compatible deployment.
- **Protect secrets.** The repository is public. Run jobs that need Expo, Convex or AI provider credentials only from `main` or by hand, never from a pull request.
- **Simulator limits.** A simulator can't prove the offline, locked-phone and notification cases, so the manual check stays.

GitHub's standard Mac machines are [free for public repositories](https://docs.github.com/en/actions/reference/runners/github-hosted-runners), so run the simulator tests there with Maestro. Expo's [free plan](https://expo.dev/pricing) allows 15 iPhone builds a month and doesn't include its simulator test jobs.

### Coaching evaluations

Use [Promptfoo](https://www.promptfoo.dev/docs/intro/) to run the coaching cases, compare prompt versions and grade replies. The cases have to stop using a browser anyway, and today's runner is about 7,700 lines of our own code, including its tests. Keep two parts of our own:

- a [connector](https://www.promptfoo.dev/docs/providers/custom-api/) that signs in a fictional account on a disposable backend, sends each message and waits for the reply
- checks on what the backend saved, because a good reply can still save the wrong thing

Convert three cases first: one log, one clinical question and one longer conversation. Continue only if the result is simpler than the current runner.

Use fictional data only. Set `PROMPTFOO_DISABLE_REMOTE_GENERATION`, `PROMPTFOO_DISABLE_TELEMETRY` and `PROMPTFOO_DISABLE_SHARING`, because Promptfoo otherwise [generates simulated users on its own servers](https://www.promptfoo.dev/docs/providers/simulated-user/). Before trusting an AI grader, compare its verdicts with a person's on a sample.

### Retiring the web tooling

Remove hosted browser acceptance, release rehearsal and release promotion along with the web app. Then settle the issues that depend on them:

- Close [#11](https://github.com/eranroseman/coach-jack/issues/11) (release rehearsal) and [#15](https://github.com/eranroseman/coach-jack/issues/15) (browser runner).
- Close [#8](https://github.com/eranroseman/coach-jack/issues/8) (hosted acceptance). Its provider route check continues in #3, and its remaining checks end with the web app.
- Move the expert review of Jack's replies from [#14](https://github.com/eranroseman/coach-jack/issues/14) to the [new evaluations](#coaching-quality), then close it.
- Replace [#6](https://github.com/eranroseman/coach-jack/issues/6) (email reminder acceptance) with a check of notifications on a real iPhone.

Jack's instructions name the web app's buttons and "browser card". Update the [system prompt](../prompts/coach-system.md), the tool descriptions in [coach.ts](../convex/coach.ts) and [actionTools.ts](../convex/actionTools.ts), and the fixed replies in coach.ts to match the new screens, then rerun the evaluations.

### Coaching quality

Only five of the 17 conduct cases test reflection, permission or mixed feelings, and each lasts a few messages. Add longer conversations of at least eight messages from the person. Cover ambivalence, a setback, a successful week and someone who gives short answers. Score each against the [conduct rubric](../scripts/prompt-conduct-rubric.json), extended with:

| Measure             | What to look for                                                                               |
| ------------------- | ---------------------------------------------------------------------------------------------- |
| Reflections         | At least as many as questions. Most add meaning and don't repeat the person's words            |
| Reasons to change   | Jack explores a reason before he offers information or a plan, unless the person asked for one |
| Unasked-for advice  | None                                                                                           |
| Stepping up or down | Jack asks first, offers staying the same as an equal choice and accepts a refusal              |
| Repetition          | No question asked twice, and the first question after the summary differs between weeks        |

Use the numbers to compare prompt versions, not as a pass mark. The manual for scoring motivational interviewing suggests [one reflection per question as basic skill and two as good](https://motivationalinterviewing.org/sites/default/files/miti4_2.pdf), for human clinicians and largely from expert opinion. In the [GPTCoach study](https://doi.org/10.1145/3706598.3713819), 4% of the coded behaviors were reflections and 33% were questions, and reviewers said the coach often answered a reason to change with advice. A person trained in motivational interviewing should check a sample before outside testers join.

## Phase 2: health data

[Detected activity](../GLOSSARY.md#activity-and-progress) counts only when the person logs it.

- It fills in the follow-up the app already sends and adds no extra prompts. The notification keeps its neutral text. After the person opens it, the phone adds the detail: "Looks like you walked 32 minutes. Count it as Wednesday's walk?"
- Other detected activity appears in Week, uncounted, until the person taps to log it. Some will go unlogged, and that is accepted.
- Sleep is a measurement. Show it beside the sleep pillar, and never use it to mark a bedtime routine as done.
- Raw health data stays on the phone. Jack sees only what the person logs.

Start the design round with Apple's rules. Apple says that even with the person's permission, an app can share HealthKit information with a third party [only if that party also provides a health or fitness service to the person](https://developer.apple.com/documentation/healthkit/protecting-user-privacy). Consent alone may therefore not be enough to send it to an AI provider, and we found no Apple ruling on that case. Confirm that entries logged from detected activity may reach Jack at all. Also decide what **Done** logs when the detected activity differs from the plan.

## Left out

- **Live spoken conversation.** The iPhone keyboard already offers dictation.
- **Crisis help outside Jack.** A permanent crisis line in Coach and a danger check before each reply were considered and not added. Jack's [instructions](../prompts/coach-system.md) remain the only handling.
- **An app lock.** iPhones on iOS 18 or later can lock individual apps with Face ID.
- **Offline plan changes.** Needing them would reopen the [backend decision](adr/0008-convex-with-phone-outbox.md).

## To settle while building

- How many hours count as an overnight gap.
- How recently the person must have used the app for a follow-up to be skipped.
- What counts as a low confidence rating.
- When the next-morning follow-up arrives, and the default evening time.
- What **Done** and **Didn't happen** do when one notification covers several actions. Opening Week without saving anything is the safe default.
