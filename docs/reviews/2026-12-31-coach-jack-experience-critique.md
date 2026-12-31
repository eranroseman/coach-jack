# Coach Jack design critique

December 31, 2026 · App-wide review · 22 of 40, acceptable

Keep the three main tabs. Coach should own conversation and contextual handoffs. Week should own planning, logging, and progress. Move manual goal management into Week beside the actions it governs. Settings should own reminders, privacy, and account controls, with one home for private reviews. The most urgent changes are draft preservation, failed-reply recovery, and clearer privacy choices.

Editable starters, weekly activity tracking, and individual rating permissions feel specific to coaching. The quiet visual style suits a private record. The Coach-to-Week log shortcut preserves the conversation draft and returns focus. Week can open an editable planning request in Coach. Whole-record deletion previews affected data, offers cancellation, and reports progress.

## Where the work belongs

| Surface             | Responsibility                                                                                                                                                                                                |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Coach               | Conversation, editable starters, current goal focus, and contextual handoffs. Keep the library as a secondary **Browse ideas** action.                                                                        |
| Week                | Plan, log, and progress. Move goal creation, focus selection, and lifecycle controls here. Put ongoing goals outside the selected-week filter. **Plan & progress** is a clearer label once the scope expands. |
| Settings            | Reminders, time zone, saved answers, private review and history, permissions, and deletion. Give review and sharing a named section that Coach can open directly.                                             |
| Sign-in and consent | Account access and permission choices. Ask for chat permission at its point of use.                                                                                                                           |

A dedicated library surface would make sense if browsing guidance becomes a frequent standalone visit. Today the material can support people inside Coach.

## Fix first

1. **Week loses a plan draft during routine navigation.** Entering an action, checking Settings, and returning to Week erased the draft. Preserve plan drafts by week and action while people move around the app. `web/ThisWeek.tsx:451`, `web/PlanEditor.tsx:47`.
2. **A failed Coach reply leaves the person to start over.** A failed sleep question appeared as ordinary reply text, pointed to Week, and offered an empty reply box. Show a distinct delivery failure and restore the original message as an editable draft. Point to Week when an activity may have been saved. `convex/coach.ts:476`, `web/Coach.tsx:339`.
3. **People who only want to log must agree to AI chat processing.** The first-run action agrees to both storage and model processing. Offer a storage agreement for record creation. Ask for chat permission on entry to chat and show the permission in Settings. `web/Consent.tsx:169`, `web/App.tsx:209`.
4. **One click permanently removes a saved answer or rating.** A deleted rating reappears as unrated with no restoration path in that review. Confirm the specific item or offer undo. `web/LifestyleReview.tsx:66`, `web/SavedFacts.tsx:82`.

## Worth fixing

5. **Private review drafts disappear on tab changes.** Keep unsaved ratings in workspace memory. `web/LifestyleReview.tsx:174`, `web/Settings.tsx:54`.
6. **“Discuss this now” leaves the person in Settings.** The action changes permission for the current chat and waits for a message. Label it **Share with this chat**, confirm the change, and offer **Open Coach**. `web/LifestyleReview.tsx:86`.
7. **Sharing a rating drops keyboard focus.** Keep focus in the rating row and announce the updated status. `web/LifestyleReview.tsx:72`, `web/LifestyleReview.tsx:213`.
8. **The first Coach screen puts the message field behind six equal-weight choices.** Topics take four rows at 390 pixels. Lead with the composer, group the topics, and explain that picking one fills an editable message. `web/Coach.tsx:594`.
9. **Topic and record labels sound clinical.** Use Sleep, Social connection, Substance use, and Topic where appropriate. Describe coaching facts as answers the person chose to save. `convex/domain/actions.ts:12`, `web/Coach.tsx:281`.
10. **A quick phone log makes everyone scroll through optional fields.** Lead with activity, date, and duration. Reveal strength details, start time, intensity, and notes on demand. `web/ActivityForm.tsx:240`, `web/ActionFields.tsx:120`.
11. **A basic plan opens nearly a desktop viewport of form.** Keep action and frequency together. Reveal timing, recurrence, measures, goal links, and fallback options as needed. `web/PlanEditor.tsx:270`.
12. **Coach and Settings each open an independent private review.** Keep one editor, history, and permissions view in Settings. Link directly from Coach. `web/Coach.tsx:684`, `web/Settings.tsx:54`.
13. **The invitation gate leaves account ambiguity unresolved.** Show the signed-in identity at the gate, give a direct switch-account action, and explain how to get invitation help. `web/App.tsx:378`.
14. **Long replies push every continuation control below them.** Keep a reply shortcut reachable while reading. `web/Coach.tsx:418`.
15. **The first-run time-zone field requires a specific spelling.** Reuse the Settings suggestions and describe the effect on activity dates and reminders. `web/Consent.tsx:132`, `web/Settings.tsx:379`.
16. **Opening or cancelling a plan editor drops keyboard focus.** Focus the form when it opens and return focus to its opener on close. `web/PlanEditor.tsx:47`.
17. **Empty self-reflections give no way to start.** Offer **Reflect with Coach** and prefill a request for the visible week. `web/WeekReflections.tsx:269`.
18. **A receipt access error can leave Coach stuck on “Checking access.”** Keep protected material hidden and offer an explicit recheck and a path to Week if verification takes longer. Code-traced. `web/Coach.tsx:208`, `web/useConversation.ts:430`.
19. **Routine refresh recovery tells people to reopen the app.** Offer an in-place retry so tab-local work stays available. Code-traced. `web/App.tsx:81`.
20. **“Log a weekly count” appears after the single-entry form.** Present dated entry and a weekly count together at the start. `web/ActivityForm.tsx:356`.

## Polish

21. **Desktop message pairs sit far apart.** Give user and assistant messages and the composer a shared, narrower column. `web/Coach.css:44`.
22. **The review reminder strands “available.” on its own line on a phone.** Use “Your four-week review is ready” in Coach and Settings. `web/LifestyleReview.tsx:167`.

## How different visitors fare

- A first-time participant can edit a starter confidently. The dense opening and bundled agreement make the next step harder to judge.
- A keyboard user gets labeled controls and visible focus. The plan editor and rating updates lose their place.
- Someone interrupted on a phone can return to a Coach draft after logging. Moving among tabs can erase a Week plan or a private review.

## Design health

| Measure                       | Score | What would raise it                                              |
| ----------------------------- | ----: | ---------------------------------------------------------------- |
| You can tell what’s happening |     3 | Announce rating changes and explain the access recheck.          |
| Speaks the visitor’s language |     2 | Use literal sharing labels and everyday topic names.             |
| Easy to undo and get out      |     2 | Preserve drafts and separate chat permission.                    |
| Consistent                    |     2 | Give private review one home and restore plan-editor focus.      |
| Prevents mistakes             |     2 | Protect permanent removals and guide time-zone selection.        |
| Nothing to remember           |     3 | Make reflection and weekly-count starting points visible.        |
| Fast for people who come back |     2 | Shorten routine logs and keep reply within reach.                |
| Nothing unnecessary           |     2 | Lead with the composer and disclose advanced plan fields.        |
| Helps recover from errors     |     2 | Restore failed messages and retry routine refresh in place.      |
| Help when it’s needed         |     2 | Give account-switch guidance and an action in empty reflections. |

## Worth thinking about

- What should someone see immediately after Coach gains permission to use a private rating?
- During an interrupted planning session, which work should the tab remember until the person finishes?
- For a returning participant with thirty seconds, is the main job to log an action, review today’s plan, or talk to Coach?

## Reference

- Stable target `web/App.tsx`, slug `web-app-tsx`. Ignore file absent.
- Independent design and browser evidence reviews ran against a disposable loopback preview with fictional accounts and scripted replies. The design review finished before the detector findings entered synthesis. Review included sign-in, initial consent, Coach empty, successful, failed and long replies, Week logging and planning, and Settings. Live Google OAuth and provider behavior are unverified.
- Source detector scanned 22 non-test TSX files with no findings. Live overlay verified primary states at 390 × 844 and 1280 × 800. It confirmed one mobile line-break issue shared by Coach and Settings. An overlay annotation caused a false text-occlusion warning in the mobile reply sample. A separate browser walkthrough covered the reply. Authenticated alignment checks used matched local DOM captures because the standalone CLI reached sign-in. Valid alignment and optical runs found zero candidates.
- Overlay and app servers were stopped, the fixture backend was stopped, and the temporary records and captures were removed.
- Finding numbers 1–4 are P1, 5–20 are P2, and 21–22 are P3. Heuristic assignments in that order are 3, 9, 3, 5, 3, 2, 1, 8, 2, 7, 8, 4, 10, 7, 5, 4, 6, 1, 9, 6, 8, 8. Scores in heuristic order are 3, 2, 2, 2, 2, 3, 2, 2, 2, 2.
