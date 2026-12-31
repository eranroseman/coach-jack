# Lifestyle Coaching Across Six Pillars Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let someone work on any pillar, review a single weekly action plan and choose exactly what Jack can remember.

**Architecture:** Extend the existing Convex record, weekly views and approved change transactions. Coach and Week use the same operations with different projections. Keep private reviews out of weekly answers, recheck access at the model boundary and give readers and Jack one reviewed library.

**Tech Stack:** Node.js 24, TypeScript, React 19, Vite, Convex, Temporal, Zod, AI SDK, Vitest, convex-test and Playwright.

**Spec:** [Approved design and acceptance scenarios](../specs/2026-12-31-lifestyle-coaching-design.md). Read it with the [glossary](../../../GLOSSARY.md) and [ADRs 0002–0006](../../adr/).

## Global Constraints

- Start with new coaching records and one onboarding flow, with no migration of pilot records. Use a fresh disposable target. Keep record consent and time zone confirmation. Do not erase any deployment or remove unrelated release checks.
- Keep the existing navigation. **Coach** owns conversation, intake, goals, private review and library. **Week** owns planning, logging, corrections, routines, experiments and history. **Settings** owns preferences, reminders, saved facts, sharing and deletion.
- One current focus, one weekly action plan, any combination of pillars. A person can skip intake, decline a suggestion or use one pillar indefinitely. Changes to the plan still need agreement.
- Use the record’s local Monday–Sunday weeks. Keep reminders opt-in. Silence leaves an outcome unknown. Never infer minutes from repetitions. Reserve exercise intensity, active days and physical activity totals for movement.
- Each pillar has an optional 1–10 satisfaction rating. Offer the review at intake and every four weeks thereafter. There is no overall health score. Sharing is per rating and independent of consent to continue coaching chat.
- Keep coaching choices in plain language in [Coaching guidance](../../../prompts/coach-system.md#coaching-guidance). Enforce access, consent, approvals and progress in the app. Keep immediate danger, clinical boundaries and unsupervised withdrawal guidance within the [approved safety scope](../specs/2026-12-31-lifestyle-coaching-design.md#education-and-safety).
- Use fictional accounts, disposable records and simulated services. Check model inputs in memory. Keep only redacted outcomes as evidence. Keep source documents, transcripts, credentials, session files and captures out of Git.
- Before changing Convex, read `node_modules/convex/docs/what-to-use-when.md` and the relevant installed guide. Use the [local setup](../../../CONTRIBUTING.md), run `npx convex codegen` against that anonymous target when modules change, and include generated `convex/_generated/api.d.ts` changes with their task.

## Review Focus

1. A second tab withdraws access between SDK steps or during a saved draft’s continuation. Block the next request and stale reply without repeating the save (Task 11).
2. A weekly total is reviewed just before another tab logs the same lunch. Recompute the difference and request fresh agreement (Task 6).
3. A match is added while removal is open. Require a fresh preview even if the completed entry itself is unchanged (Task 5).
4. Monday crosses an ISO week-year with email disabled and two tabs open. Produce exactly one routine occurrence, including after the scheduled job retries (Task 7).
5. Another goal starts supporting an action during a pause preview. Leave the entire old selection unapplied and preserve the shared reminder (Task 8).

---

## File structure and execution order

| Responsibility | Files and boundary |
| --- | --- |
| Shared rules | `convex/domain/actions.ts` owns pillar and measurement types, `outcomes.ts` assesses matches and `weeklyCounts.ts` reconciles reports. |
| Record changes | `convex/goals.ts`, `planChanges.ts`, `activities.ts`, `actionMatches.ts` and `routines.ts` own writes. `proposals.ts` owns review and approval. `weekly.ts` projects facts for each caller. |
| Model access | `convex/coach.ts` owns the SDK boundary, `coachTurns.ts` owns turn identity, `turnAccess.ts` guards access, `lifestyleReviews.ts` owns ratings and `coachingFacts.ts` owns agreed facts. |
| Reader experience | Extend `web/Coach.tsx`, `ThisWeek.tsx` and `Settings.tsx` with focused editors. `convex/domain/library.ts` supplies the same resources to the browser and Coach. |
| Evaluation | `convex/*.test.ts` exercises transactions and model requests, `web/*.test.tsx` checks controls, `e2e/local/` exercises the assembled app. Keep [pilot checks](../../evals.md) alongside the new cases. |

Work in order on one integration branch. Each task’s files are relative to the repository root. Test blocks give the test name and assertions. Arrange the named observations using the operations in that step. In Convex tests reuse `newPilot()` and `startFixtureRecord(alice)` from `convex/test.setup.ts`, freeze Chicago time at `2026-12-20T18:00:00Z` unless specified, and restore timers and mocks. `week` is `2026-W51`, `asOf` is `2026-12-20`. `RecordId`, `PlannedId`, `ActivityId`, `IsoWeek` and `LocalDate` keep their existing meanings. API signatures below describe validated Convex arguments and resolved results.

For every new record-owned table, include a record-first index, enforce `requireActiveRecord`, update `recordChanged` and deletion preview counts on actual changes, and add the table to `recordChildren` for bounded purge in the same task. Exercise wrong-owner denial, stale preview and complete purge in `convex/records.test.ts` for each addition. Use the existing version checks for retries. Do not checkpoint unrelated changes.

### Task 1: Assess the agreed action separately from its outcome

**Files:**

- Create: `convex/domain/actions.ts`
- Modify: `convex/domain/outcomes.ts`, `convex/_generated/api.d.ts`
- Test: `convex/domain/actions.test.ts`, `convex/weekly.test.ts`

**Interfaces:**

- Consumes: `Outcome` and `assessOutcome` in `convex/domain/outcomes.ts`. Keep the existing fallback, intensity and substitution checks.
- Produces: In `actions.ts` export `pillars` as the ordered tuple `movement, nutrition, sleep, stress, connection, substances`, `Pillar` as its element type, `Criteria = {kind:'done'} | {kind:'minutes', minutes:number, intensity?:string} | {kind:'strength', sets:number, reps:number}` and `Report = {minutes?:number|null, intensity?:string, repsBySet?:(number|null)[]}`. In `outcomes.ts` export `assessCriteria(goal:Criteria, actual:Report):Outcome['status']`.

- [ ] **Step 1: Write the failing test.** Name the test `strength needs reported work, not a clock`. Exercise a matching attempt after type and condition checks.

```ts
const strength = {kind:"strength", sets:2, reps:10} as const
expect(assessCriteria(strength,{repsBySet:[10,10]})).toBe("fulfilled")
expect(assessCriteria(strength,{repsBySet:[10]})).toBe("partial")
expect(assessCriteria(strength,{repsBySet:[20,0]})).toBe("partial")
expect(assessCriteria(strength,{repsBySet:[10,null]})).toBe("unknown")
expect(assessCriteria({kind:"minutes",minutes:20},{minutes:null})).toBe("unknown")
expect(assessCriteria({kind:"done"},{})).toBe("fulfilled")
```

- [ ] **Step 2: Verify red.** Run `npm test -- convex/domain/actions.test.ts convex/weekly.test.ts`. Expect failure on the missing assessor.
- [ ] **Step 3: Implement.** Validate positive integer thresholds and nonnegative reported reps. Count qualifying sets individually. An incomplete report is unknown if missing information could change the result. Use the timed branch for existing timed attempts, including fallback duration without intensity. An observation such as waking tired never changes a completed action.
- [ ] **Step 4: Verify green.** Run `npm test -- convex/domain/actions.test.ts convex/weekly.test.ts`. Expect all selected tests to pass.
- [ ] **Step 5: Commit.**

```sh
git add -- convex/domain/actions.ts convex/domain/outcomes.ts convex/_generated/api.d.ts convex/domain/actions.test.ts convex/weekly.test.ts
git commit -m "Assess occurrence, timed and strength commitments independently"
```

### Task 2: Give each goal an identity and let the person choose a focus

**Files:**

- Create: `convex/goals.ts`, `web/Goals.tsx`
- Modify: `convex/schema.ts`, `convex/records.ts`, `convex/_generated/api.d.ts`, `web/Coach.tsx`, `web/Settings.tsx`
- Test: `convex/goals.test.ts`, `convex/records.test.ts`, `web/Coach.test.tsx`

**Interfaces:**

- Consumes: `Pillar`, `RecordId` and the owner checks in `convex/records.ts`.
- Produces: `GoalId = Id<'goals'>`, `Goal = {id:GoalId, words:string, pillar:Pillar, status:'active'|'paused'|'achieved'|'retired', version:number}`. `api.goals.list({recordId}) → {goals:Goal[], focusId:GoalId|null, revision:number}`. `api.goals.create({recordId,words,pillar,revision}) → GoalId` and `api.goals.focus({recordId,id:GoalId|null,revision}) → null`. `Goals({recordId}:{recordId:RecordId}):ReactElement`.

- [ ] **Step 1: Write the failing test.** Name it `changing focus leaves every goal intact`. Create movement and sleep goals in order, using the current revision for each write. Select movement then sleep. Read `state` via `list`. Render Coach and confirm a free-text outcome can be entered before completing intake.

```ts
expect(state.focusId).toBe(sleepId)
expect(state.goals).toEqual(expect.arrayContaining([
  expect.objectContaining({id:walkId,status:"active"}),
  expect.objectContaining({id:sleepId,words:"Wake up feeling rested",status:"active"})
]))
await expect(bob.query(api.goals.list,{recordId})).rejects.toThrow()
```

- [ ] **Step 2: Verify red.** Run `npm test -- convex/goals.test.ts convex/records.test.ts web/Coach.test.tsx`. Expect missing goals API and controls.
- [ ] **Step 3: Implement.** Store exact nonblank wording in `goals` and a nullable focus reference on `records`. Reject stale writes and foreign or inactive focus IDs. Offer the six labels from the [examples](../../coaching.md#education-across-the-six-pillars) and an editable description in Coach. Never create an action or select a focus implicitly. Count and purge goals. Status transitions and pause preview belong to Task 8, replacement of profile goal tools to Task 9.
- [ ] **Step 4: Verify green.** Run `npm test -- convex/goals.test.ts convex/records.test.ts web/Coach.test.tsx`. Expect all selected tests to pass.
- [ ] **Step 5: Commit.**

```sh
git add -- convex/goals.ts web/Goals.tsx convex/schema.ts convex/records.ts convex/_generated/api.d.ts web/Coach.tsx web/Settings.tsx convex/goals.test.ts convex/records.test.ts web/Coach.test.tsx
git commit -m "Support independent lifestyle goals and a chosen focus"
```

### Task 3: Plan and reschedule an action directly in Week

**Files:**

- Create: `convex/planChanges.ts`, `web/PlanEditor.tsx`
- Modify: `convex/schema.ts`, `convex/_generated/api.d.ts`, `convex/domain/outcomes.ts`, `convex/proposals.ts`, `convex/weekly.ts`, `convex/records.ts`, `convex/reminderSchedule.ts`, `web/ThisWeek.tsx`, `web/ProposalCard.tsx`, `web/formatSchedule.ts`
- Test: `convex/proposals.test.ts`, `convex/weekly.test.ts`, `convex/reminders.test.ts`, `web/ThisWeek.test.tsx`, `web/ProposalCard.test.tsx`

**Interfaces:**

- Consumes: `GoalId`, `Criteria`, `PlanChange`, `weekVersion`, `bumpWeeks` and `recomputeDue`. Extract `prepare` and its `Prepared` type from `proposals.ts` without changing proposal freshness checks.
- Produces: `prepare(ctx:QueryCtx,recordId:RecordId,change:PlanChange):Promise<Prepared>` in `planChanges.ts`. `api.planChanges.apply({recordId,change:PlanChange,revision:number}) → null`. Extend `PlannedDraft` with `pillar`, `goalIds:GoalId[]`, `times:number`, `criteria:Criteria`, optional `hopedFor:string` and `fallback?:{condition:string,type:string,criteria:Criteria}`. Keep `type, date, localTime, schedule`. `PlanEditor({recordId,week}:{recordId:RecordId,week:IsoWeek}):ReactElement`.

- [ ] **Step 1: Write the failing test.** Name it `Sunday call moves, floats and returns`. Plan a connection call on Dec 20 at 17:00. Use `reviseActivity` to move to Dec 21, clear the day and then restore the original. Read both weeks via `api.weekly.get` after each mutation and inspect the daily slots with reminders enabled. Capture IDs in `moved`, `floating` and `restored`.

```ts
expect(moved).toEqual({originalMoves:[id],original:[],next:[id]})
expect(floating).toEqual({next:[id],dailySlots:0})
expect(restored).toEqual({originalMoves:[],original:[id],next:[],time:"17:00"})
```

- [ ] **Step 2: Verify red.** Run `npm test -- convex/proposals.test.ts convex/weekly.test.ts convex/reminders.test.ts web/ThisWeek.test.tsx web/ProposalCard.test.tsx`. Expect missing direct plan mutation.
- [ ] **Step 3: Implement.** Share preparation, approval-time validation, write, counters, week invalidation and reminder refresh with `respond`. Validate all goal IDs and require an explicit save in Week. Normalize the existing timed movement inputs to the new criteria at the input boundary. Store one canonical plan shape and update projections, fixture builders and card rendering. Keep the original immutable. A null date retains the latest effective week and disables dated reminders. Require positive `times`, default one. Allow a cue or open day. Show exercise fields only for movement.
- [ ] **Step 4: Verify green.** Run `npm test -- convex/proposals.test.ts convex/weekly.test.ts convex/reminders.test.ts web/ThisWeek.test.tsx web/ProposalCard.test.tsx`. Expect all selected tests to pass.
- [ ] **Step 5: Commit.**

```sh
git add -- convex/planChanges.ts web/PlanEditor.tsx convex/schema.ts convex/_generated/api.d.ts convex/domain/outcomes.ts convex/proposals.ts convex/weekly.ts convex/records.ts convex/reminderSchedule.ts web/ThisWeek.tsx web/ProposalCard.tsx web/formatSchedule.ts convex/proposals.test.ts convex/weekly.test.ts convex/reminders.test.ts web/ThisWeek.test.tsx web/ProposalCard.test.tsx
git commit -m "Use the same weekly plan and rescheduling rules in Week and Coach"
```

### Task 4: Log dated and week-only actions and calculate progress

**Files:**

- Create: `web/ActionFields.tsx`
- Modify: `convex/schema.ts`, `convex/activities.ts`, `convex/weekly.ts`, `convex/coachTurns.ts`, `convex/domain/outcomes.ts`, `convex/planDeclines.ts`, `convex/proposals.ts`, `convex/planChanges.ts`, `convex/coachingFacts.ts`, `convex/records.ts`, `web/ActivityForm.tsx`, `web/ThisWeek.tsx`, `web/Settings.tsx`, `docs/progress.md`
- Test: `convex/activities.test.ts`, `convex/weekly.test.ts`, `web/ActivityForm.test.tsx`, `web/ThisWeek.test.tsx`

**Interfaces:**

- Consumes: `Report`, `Pillar`, `normalizeActivity`, `splitProgressDates`, `readCoachWeek`, `readCheckIn` and `readCoachProgress`.
- Produces: Extend `ActivityDraft` with `Report`, `pillar:Pillar` and `date:LocalDate|null`. Require `week:IsoWeek` when undated. `actionWeek(a:ActivityDraft):IsoWeek` in `activities.ts` derives or validates the week. Persist the week and index `activities.by_record_week_date(recordId,week,date)`. Add `completedCount:number`, `undatedCount:number` and `recorded:boolean` to weekly rows. `ActionFields({value,onChange}:{value:ActivityDraft,onChange:(next:ActivityDraft)=>void}):ReactElement`.

- [ ] **Step 1: Write the failing test.** Name it `undated actions survive pagination without inventing active days`. Log an undated lunch with a private note, an untimed strength session and a five-minute dated walk in W51 without a plan. Read `full` from Week and `progress` for Dec 7–20. Compare an interior date range with no dated entries. Read Coach’s entry projection.

```ts
expect(full).toMatchObject({recorded:true,completedCount:3,undatedCount:1,
  totalActivities:2,activeDays:2,knownMinutes:5,missingDurations:1})
expect(progress.weeks.map(w=>w.recorded)).toEqual([false,true])
expect(interior.completedCount).toBe(0)
expect(JSON.stringify(coachWeek)).not.toContain("private lunch note")
```

- [ ] **Step 2: Verify red.** Run `npm test -- convex/activities.test.ts convex/weekly.test.ts web/ActivityForm.test.tsx web/ThisWeek.test.tsx`. Expect date rejection and missing action totals.
- [ ] **Step 3: Implement.** Date the strength session Dec 15 and the walk Dec 16 in the fixture. Use Dec 17–18 for the interior range. Require valid nonfuture local dates or a nonfuture ISO week. Use the week index for paginated history and projections. Include undated entries only for complete weeks, disclosing excluded unknown dates in partial comparisons. Preserve the 84-date bound, empty rows and full-week plan statuses. Count original plans, assigned actions or logs as recorded. Project only allowed fields to Coach. Keep notes editable in Week. Use `actionWeek` on edits, refusals and links. Update [counting rules](../../progress.md) in this task.
- [ ] **Step 4: Verify green.** Run `npm test -- convex/activities.test.ts convex/weekly.test.ts web/ActivityForm.test.tsx web/ThisWeek.test.tsx`. Expect all selected tests to pass.
- [ ] **Step 5: Commit.**

```sh
git add -- web/ActionFields.tsx convex/schema.ts convex/activities.ts convex/weekly.ts convex/coachTurns.ts convex/domain/outcomes.ts convex/planDeclines.ts convex/proposals.ts convex/planChanges.ts convex/coachingFacts.ts convex/records.ts web/ActivityForm.tsx web/ThisWeek.tsx web/Settings.tsx docs/progress.md convex/activities.test.ts convex/weekly.test.ts web/ActivityForm.test.tsx web/ThisWeek.test.tsx
git commit -m "Count weekly actions separately from physical activity totals"
```

### Task 5: Approve multiple matches and protect corrections and removal

**Files:**

- Create: `convex/actionMatches.ts`, `web/EntryReview.tsx`
- Modify: `convex/schema.ts`, `convex/_generated/api.d.ts`, `convex/domain/outcomes.ts`, `convex/weekly.ts`, `convex/activities.ts`, `convex/planChanges.ts`, `convex/planDeclines.ts`, `convex/proposals.ts`, `convex/coachTurns.ts`, `web/ThisWeek.tsx`, `web/ProposalCard.tsx`, `web/ActivityForm.tsx`
- Test: `convex/activities.test.ts`, `convex/proposals.test.ts`, `convex/weekly.test.ts`, `convex/reminders.test.ts`, `web/ThisWeek.test.tsx`

**Interfaces:**

- Consumes: `actionWeek`, `assessCriteria`, `PlanChange`, `ActivityReceipt`, `ActivityDraft` and existing pair-specific declines.
- Produces: In `actionMatches.ts` expose `forPlan(ctx:QueryCtx,recordId:RecordId,id:PlannedId):Promise<Link[]>` and `forEntry(ctx:QueryCtx,recordId:RecordId,id:ActivityId):Promise<Link[]>` where `Link = Doc<'activityLinks'>`. `Match = {plannedId:PlannedId,version:number,decision:Link['decision']}`. `api.activities.previewRemoval({recordId,activityId}) → {expectedVersion:number,revision:number,affected:{id:PlannedId,type:string}[]}`. Require that revision alongside `expectedVersion` on `remove`. `EntryReview({recordId,activityId}:{recordId:RecordId,activityId:ActivityId}):ReactElement`.

- [ ] **Step 1: Write the failing test.** Name it `another agreement invalidates an open removal preview`. Link a 30-minute walk to its walk plan. Preview removal, approve time together as a second match, and attempt the old removal. Correct to ten minutes, read `summary` and preview again. Cancel, then separately confirm deletion. Test a declined invitation against distinct invite and meetup commitments.

```ts
await expect(oldRemoval).rejects.toThrow("STALE_PREVIEW")
expect(summary).toMatchObject({completedCount:1,knownMinutes:10,counts:{partial:1,fulfilled:1}})
expect(preview.affected.map(x=>x.id).sort()).toEqual([walkId,connectionId].sort())
expect(afterCancel).toEqual(summary)
expect(afterDelete.counts.unknown).toBe(2)
expect([invitation.status,meetup.status]).toEqual(["fulfilled","unknown"])
```

- [ ] **Step 2: Verify red.** Run `npm test -- convex/activities.test.ts convex/proposals.test.ts convex/weekly.test.ts convex/reminders.test.ts web/ThisWeek.test.tsx`. Expect second match rejected or stale removal accepted.
- [ ] **Step 3: Implement.** Replace singular link lookups in both directions with indexed lists and enforce unique record/entry/plan triples. Append only on agreement. Replacement identifies one prior pair. Keep condition approval and substitution fingerprints separate. For a separately approved nonmovement occurrence such as time together, bind the shared decision to the actual action’s pillar, type and week so minutes alone do not invalidate it. Aggregate distinct qualifying links per plan as `fulfilledCount` out of `times`, one status per commitment. Reassess every link and refresh affected original, effective and logged weeks and reminders on edit or removal. Recheck the preview in the write. Preserve unrelated links, refusals, notes and removed receipts. Replace obsolete single-owner test expectations.
- [ ] **Step 4: Verify green.** Run `npm test -- convex/activities.test.ts convex/proposals.test.ts convex/weekly.test.ts convex/reminders.test.ts web/ThisWeek.test.tsx`. Expect all selected tests to pass.
- [ ] **Step 5: Commit.**

```sh
git add -- convex/actionMatches.ts web/EntryReview.tsx convex/schema.ts convex/_generated/api.d.ts convex/domain/outcomes.ts convex/weekly.ts convex/activities.ts convex/planChanges.ts convex/planDeclines.ts convex/proposals.ts convex/coachTurns.ts web/ThisWeek.tsx web/ProposalCard.tsx web/ActivityForm.tsx convex/activities.test.ts convex/proposals.test.ts convex/weekly.test.ts convex/reminders.test.ts web/ThisWeek.test.tsx
git commit -m "Share an entry across approved commitments and recheck deletion previews"
```

### Task 6: Reconcile weekly counts and save an edited batch exactly once

**Files:**

- Create: `convex/domain/weeklyCounts.ts`
- Modify: `convex/activities.ts`, `convex/coachTurns.ts`, `convex/weekly.ts`, `convex/actionMatches.ts`, `convex/_generated/api.d.ts`, `web/ActivityForm.tsx`, `web/ActivityLogDraft.tsx`, `web/ThisWeek.tsx`, `web/useConversation.ts`
- Test: `convex/domain/weeklyCounts.test.ts`, `convex/activities.test.ts`, `convex/coach.test.ts`, `web/Coach.test.tsx`, `web/ActivityForm.test.tsx`

**Interfaces:**

- Consumes: `Match`, `ActivityDraft`, `ActivityReceipt`, `weekVersion`, `ReviewBatch` and `api.coachTurns.confirmActivities`.
- Produces: `additionalCount(known:number,reported:number,mode:'total'|'additional'|'ambiguous'):number|'clarify'`. `ReviewedItem = ActivityDraft & {matches:Match[]}`. `CountBasis = {week:IsoWeek,version:number}`. `saveBatch(ctx:MutationCtx,recordId:RecordId,key:string,items:ReviewedItem[],basis?:CountBasis):Promise<ActivityReceipt[]>` in `activities.ts`. `api.activities.logBatch({recordId,key,items,basis?}) → ActivityReceipt[]`. Keep `log` as the single-entry call to this operation.

- [ ] **Step 1: Write the failing test.** Name it `weekly totals recheck the week before saving`. Log Monday’s lunch, then review two total on one record and two additional on another. In a third run add a lunch in tab B before tab A saves a total. Retry the successful batch after its version changed, and test a stale match in the final row.

```ts
expect(["total","additional","ambiguous"].map(mode =>
  additionalCount(1,2,mode as "total"|"additional"|"ambiguous"))).toEqual([1,2,"clarify"])
expect(additionalCount(0,2,"ambiguous")).toBe(2)
expect([total.completedCount,extra.completedCount]).toEqual([2,3])
expect(extra.activities.filter(a=>a.date!==null)).toHaveLength(1)
await expect(staleCount).rejects.toThrow("COUNT_CHANGED")
expect(replay).toEqual(receipts)
expect([staleBatchWrites,staleCountWrites]).toEqual([0,0])
```

- [ ] **Step 2: Verify red.** Run `npm test -- convex/domain/weeklyCounts.test.ts convex/activities.test.ts convex/coach.test.ts web/Coach.test.tsx web/ActivityForm.test.tsx`. Expect missing reconciliation and batch APIs.
- [ ] **Step 3: Implement.** Resolve overlap by the reviewed action and week, including existing dated and undated occasions. Ask about ambiguous identity or a smaller total, never silently delete. Expand just the difference into editable rows with unknown dates. Snapshot the week version. Accept only selected, versioned matches, allowing repeated planned IDs across distinct entries. Verify the entire batch before writing. Bind ordered rows, selected pairs and basis to the submission, recovering committed receipts before checking current versions. Keep reserved Coach keys private. Refresh reminders once. Expose row editing, removal, independent match choices and one confirmation per actual save. Keep fallback and substitution decisions separately approved.
- [ ] **Step 4: Verify green.** Run `npm test -- convex/domain/weeklyCounts.test.ts convex/activities.test.ts convex/coach.test.ts web/Coach.test.tsx web/ActivityForm.test.tsx`. Expect all selected tests to pass.
- [ ] **Step 5: Commit.**

```sh
git add -- convex/domain/weeklyCounts.ts convex/activities.ts convex/coachTurns.ts convex/weekly.ts convex/actionMatches.ts convex/_generated/api.d.ts web/ActivityForm.tsx web/ActivityLogDraft.tsx web/ThisWeek.tsx web/useConversation.ts convex/domain/weeklyCounts.test.ts convex/activities.test.ts convex/coach.test.ts web/Coach.test.tsx web/ActivityForm.test.tsx
git commit -m "Reconcile weekly totals and share atomic reviewed saves"
```

### Task 7: Continue routines across local weeks and end experiments

**Files:**

- Create: `convex/routines.ts`, `web/RoutineEditor.tsx`
- Modify: `convex/schema.ts`, `convex/_generated/api.d.ts`, `convex/planChanges.ts`, `convex/records.ts`, `convex/weekly.ts`, `convex/reminders.ts`, `convex/reminderSchedule.ts`, `convex/crons.ts`, `web/ThisWeek.tsx`, `web/PlanEditor.tsx`, `web/Settings.tsx`
- Test: `convex/routines.test.ts`, `convex/reminders.test.ts`, `convex/records.test.ts`, `web/ThisWeek.test.tsx`

**Interfaces:**

- Consumes: `PlannedDraft`, `instant`, `localDateAt`, `weekBounds` and the shared plan writer from Task 3.
- Produces: `RoutineId = Id<'routines'>`. `Repeat = {kind:'routine',cue:string,ongoing:boolean} | {kind:'experiment',through:LocalDate,notice:string}` on a planned action. `materialize(ctx:MutationCtx,id:RoutineId,now:number):Promise<PlannedId|null>` and `internal.routines.rollover({now:number}) → number`. `api.routines.update({recordId,id,revision,plan:PlannedDraft|null}) → null` pauses on null. `RoutineEditor({recordId,week}:{recordId:RecordId,week:IsoWeek}):ReactElement`.

- [ ] **Step 1: Write the failing test.** Name it `Monday rollover survives duplicate workers with mail disabled`. Start a Monday walk and a one-week bedtime experiment in Chicago in 2026-W53. Switch focus to sleep. Advance from Jan 3 to Jan 4, 2027 without a check-in. Race two rollovers, refresh twice, then retry. Repeat with daily reminders enabled and a timed routine.

```ts
expect(weekOf("2027-01-04")).toBe("2027-W01")
expect([beforeMidnight,afterMidnight,afterRetry]).toEqual([0,1,1])
expect(next.planned.map(p=>p.type)).toEqual(["Walk"])
expect(originalAfter).toEqual(originalBefore)
expect([disabledSlots,enabledSlots]).toEqual([0,1])
```

- [ ] **Step 2: Verify red.** Run `npm test -- convex/routines.test.ts convex/reminders.test.ts convex/records.test.ts web/ThisWeek.test.tsx`. Expect absent recurrence or duplicate occurrences.
- [ ] **Step 3: Implement.** Store versioned templates and index next local Monday independently of email eligibility. Use a bounded scheduled mutation and an idempotent occurrence key `(recordId,routineId,originalWeek)`. Process due weeks through the current local week, rescheduling unfinished batches. Recompute on zone change. Ensure the current week on app resume and before due reminders are selected. Derive local dates from the agreed weekday or leave a cue flexible. Preserve historical rows and moved occurrences. Carry only designated ongoing routines or an explicitly bounded experiment through its end. Show pause/change controls and the observation prompt at check-in.
- [ ] **Step 4: Verify green.** Run `npm test -- convex/routines.test.ts convex/reminders.test.ts convex/records.test.ts web/ThisWeek.test.tsx`. Expect all selected tests to pass.
- [ ] **Step 5: Commit.**

```sh
git add -- convex/routines.ts web/RoutineEditor.tsx convex/schema.ts convex/_generated/api.d.ts convex/planChanges.ts convex/records.ts convex/weekly.ts convex/reminders.ts convex/reminderSchedule.ts convex/crons.ts web/ThisWeek.tsx web/PlanEditor.tsx web/Settings.tsx convex/routines.test.ts convex/reminders.test.ts convex/records.test.ts web/ThisWeek.test.tsx
git commit -m "Materialize agreed routines and stop bounded experiments on time"
```

### Task 8: Pause only the agreed future actions in one transaction

**Files:**

- Modify: `convex/goals.ts`, `convex/schema.ts`, `convex/planChanges.ts`, `convex/routines.ts`, `convex/weekly.ts`, `convex/reminderSchedule.ts`, `convex/reminders.ts`, `web/Goals.tsx`, `web/ThisWeek.tsx`
- Test: `convex/goals.test.ts`, `convex/reminders.test.ts`, `web/Coach.test.tsx`

**Interfaces:**

- Consumes: `Goal`, `RoutineId`, `PlannedId`, `recomputeDue` and the active record revision.
- Produces: `Pause = {revision:number,actions:PlannedId[],routines:RoutineId[],reminders:string[]}`. `api.goals.previewPause({recordId,id:GoalId}) → Pause`. `api.goals.change({recordId,id:GoalId,status:Goal['status'],revision:number,selected?:Pause}) → null`. Return display labels alongside the preview IDs for review.

- [ ] **Step 1: Write the failing test.** Name it `a new supporting goal invalidates the whole pause`. Prepare a postponed solo walk, an ongoing routine, a Friday walk also serving an active connection goal and an independent weekly invitation. Attach another active goal to the solo walk in a second session. Try the old decision. Repeat the original case with a fresh record and accept only the solo pause.

```ts
await expect(staleDecision).rejects.toThrow("STALE_PREVIEW")
expect(afterConflict).toEqual(beforeConflict)
expect(remaining.map(s=>s.occurrenceId).sort()).toEqual([fridaySlot,weeklySlot].sort())
expect(pastAfter).toEqual(pastBefore)
expect(unchosenRoutine.active).toBe(true)
```

- [ ] **Step 2: Verify red.** Run `npm test -- convex/goals.test.ts convex/reminders.test.ts web/Coach.test.tsx`. Expect missing preview or stale selection changes the plan.
- [ ] **Step 3: Implement.** Preview eligible future actions and templates exclusively supported by this goal, including postponed slots. Recheck revision, local time, ownership and other active goals on confirm. Atomically change status, clear inactive focus, pause only chosen items and invalidate their queued or postponed invitations. Recheck at delivery. Keep unselected commitments and past results, with no new skips. Allow cancellation, pause of the goal alone, reactivation, achievement and retirement. Never implicitly resume a paused routine.
- [ ] **Step 4: Verify green.** Run `npm test -- convex/goals.test.ts convex/reminders.test.ts web/Coach.test.tsx`. Expect all selected tests to pass.
- [ ] **Step 5: Commit.**

```sh
git add -- convex/goals.ts convex/schema.ts convex/planChanges.ts convex/routines.ts convex/weekly.ts convex/reminderSchedule.ts convex/reminders.ts web/Goals.tsx web/ThisWeek.tsx convex/goals.test.ts convex/reminders.test.ts web/Coach.test.tsx
git commit -m "Review goal pauses with shared actions and reminders"
```

### Task 9: Use the same plan and log operations in Coach

**Files:**

- Create: `convex/actionTools.ts`
- Modify: `convex/coach.ts`, `convex/coachTurns.ts`, `convex/coachingFacts.ts`, `convex/schema.ts`, `convex/_generated/api.d.ts`, `convex/proposals.ts`, `convex/planChanges.ts`, `web/Coach.tsx`, `web/ActivityLogDraft.tsx`, `web/ProposalCard.tsx`, `prompts/coach-system.md`, `scripts/hosted-acceptance/convex/acceptanceProjection.ts`, `scripts/hosted-acceptance/convex/acceptanceEvidence.ts`, `scripts/prompt-browser.mts`, `scripts/prompt-record-cases.mts`, `scripts/prompt-evals.mts`
- Test: `convex/coach.test.ts`, `web/Coach.test.tsx`, `scripts/prompt-evals.test.mts`, `scripts/acceptance-staging.test.mts`

**Interfaces:**

- Consumes: `PlannedDraft`, `ReviewedItem`, `CountBasis`, `additionalCount`, `saveBatch`, `EntryReview`, `readCoachWeek` and `readCheckIn`.
- Produces: `actionTools(ctx:ActionCtx,turn:Turn,today:LocalDate,state:DraftState)` in `actionTools.ts` returns the SDK definitions for `readGoals`, `offer` and `draftActivities`. Export `DraftState` from `coach.ts`. Extend `PlanChange` with `{kind:'createGoal',words:string,pillar:Pillar}`. Accept `{activities:ActivityDraft[],plannedIds:PlannedId[][],reads:PendingRead[]}` or `{weekly:{week:IsoWeek,pillar:Pillar,type:string,count:number,mode:'total'|'additional'|'ambiguous'},reads:PendingRead[]}` as draft inputs. Return `ActivityLogDraft` with optional `basis:CountBasis` or `{clarify:true}` or `{alreadyCounted:true}`.

- [ ] **Step 1: Write the failing test.** Name it `Coach and Week agree on a private lunch and a separately accepted fallback`. Use `setup` and `script` from `convex/coach.test.ts`. On fresh records save a Monday bean salad via each route against two lunches. Add a private note in Week. Inspect requests in a new chat. Separately log vegetables and canned beans with unknown dates and approve the late-shift fallback. Ask about an existing save with another draft pending.

```ts
expect([coachLunch,weekLunch]).toEqual([[1,2],[1,2]])
expect(requests.some(body=>body.includes("private lunch note"))).toBe(false)
expect([beforeFallback,afterApproval]).toEqual([1,2])
expect(dinners.activities.map(a=>a.date)).toEqual([null,null])
expect(status.preservesReview).toBe(true)
expect(status.receipts).toEqual([])
```

- [ ] **Step 2: Verify red.** Run `npm test -- convex/coach.test.ts web/Coach.test.tsx scripts/prompt-evals.test.mts scripts/acceptance-staging.test.mts`. Expect nonmovement draft or weekly report rejected.
- [ ] **Step 3: Implement.** Use the same schemas in the SDK and turn validators. Resolve plan IDs and versions server-side. Remove the single `goal` profile topic, load focused goals on request and route goal creation through approval. Retain `beginCoachWork`, date clarification for unclear single outings and read-only status turns. Reuse the Week editor for corrections and deletion from Coach, keeping private notes out of messages. Adapt the resumable-intake case to approve and verify the exact goal. Keep the six-turn assertion. Project new tools with `noInput`, and record only the reviewed row count for undated batches alongside known dates. Keep dated route, receipt and draft-before-save checks. Update App behavior in the prompt.
- [ ] **Step 4: Verify green.** Run `npm test -- convex/coach.test.ts web/Coach.test.tsx scripts/prompt-evals.test.mts scripts/acceptance-staging.test.mts`. Expect all selected tests to pass. Run `npm run verify:acceptance`. Expect the staged tool disclosure and private evidence tests to pass.
- [ ] **Step 5: Commit.**

```sh
git add -- convex/actionTools.ts convex/coach.ts convex/coachTurns.ts convex/coachingFacts.ts convex/schema.ts convex/_generated/api.d.ts convex/proposals.ts convex/planChanges.ts web/Coach.tsx web/ActivityLogDraft.tsx web/ProposalCard.tsx prompts/coach-system.md scripts/hosted-acceptance/convex/acceptanceProjection.ts scripts/hosted-acceptance/convex/acceptanceEvidence.ts scripts/prompt-browser.mts scripts/prompt-record-cases.mts scripts/prompt-evals.mts convex/coach.test.ts web/Coach.test.tsx scripts/prompt-evals.test.mts scripts/acceptance-staging.test.mts
git commit -m "Use shared action operations and explicit approvals in Coach"
```

### Task 10: Offer a private lifestyle review on a four-week cadence

**Files:**

- Create: `convex/lifestyleReviews.ts`, `web/LifestyleReview.tsx`
- Modify: `convex/schema.ts`, `convex/_generated/api.d.ts`, `convex/records.ts`, `web/Coach.tsx`, `web/Settings.tsx`, `web/Consent.tsx`, `scripts/hosted-acceptance/convex/acceptanceEvidence.ts`
- Test: `convex/lifestyleReviews.test.ts`, `convex/records.test.ts`, `web/Coach.test.tsx`, `web/Settings.test.tsx`

**Interfaces:**

- Consumes: `Pillar`, `localDateAt`, `RecordId`, `api.records.start` and the authenticated record’s time zone.
- Produces: `RatingId = Id<'ratings'>`, `Rating = {id:RatingId,pillar:Pillar,value:number,version:number}`, `Review = {date:LocalDate,ratings:Rating[]}`. `api.lifestyleReviews.history({recordId,asOf:LocalDate}) → {due:boolean,reviews:Review[]}`, `submit({recordId,values:Partial<Record<Pillar,number>>,revision:number}) → null`, `edit({recordId,id:RatingId,version:number,value:number|null}) → null`. `LifestyleReview({recordId}:{recordId:RecordId}):ReactElement`.

- [ ] **Step 1: Write the failing test.** Name it `only sleep is rated and weekly check-ins never reset the offer`. Start Dec 20, save sleep 3, complete weekly check-ins, open Jan 16 and Jan 17. Save sleep 7 and correct then delete the earlier value. Repeat with all six skipped. Test rejection of 0, 11 and 2.5.

```ts
expect([atIntake.due,day27.due,day28.due,afterSkip.due]).toEqual([true,false,true,false])
expect(history.reviews.map(r=>r.ratings.map(x=>x.value))).toEqual([[3],[7]])
expect(afterDeletion.reviews[0].ratings).toEqual([])
expect([chatRequests,weeklyAnswersAdded,aggregateScores]).toEqual([0,0,0])
```

- [ ] **Step 2: Verify red.** Run `npm test -- convex/lifestyleReviews.test.ts convex/records.test.ts web/Coach.test.tsx web/Settings.test.tsx`. Expect missing private history and review UI.
- [ ] **Step 3: Implement.** Use `lifestyleReviews` for the local review date including an all-skipped review, `ratings` for supplied values only, unique by review and pillar. Offer at intake then 28 local calendar days after submission or skip. A dismissal leaves the review accessible. Validate dates server-side on writes. Display each pillar’s dated history with blanks, no aggregate or clinical claim. Open outside the chat log. Keep review values out of profile, weekly answers, prompts, notes, evidence and logs. Include review and rating counts in deletion and verify purge without projecting values.
- [ ] **Step 4: Verify green.** Run `npm test -- convex/lifestyleReviews.test.ts convex/records.test.ts web/Coach.test.tsx web/Settings.test.tsx`. Expect all selected tests to pass.
- [ ] **Step 5: Commit.**

```sh
git add -- convex/lifestyleReviews.ts web/LifestyleReview.tsx convex/schema.ts convex/_generated/api.d.ts convex/records.ts web/Coach.tsx web/Settings.tsx web/Consent.tsx scripts/hosted-acceptance/convex/acceptanceEvidence.ts convex/lifestyleReviews.test.ts convex/records.test.ts web/Coach.test.tsx web/Settings.test.tsx
git commit -m "Keep optional satisfaction history outside weekly check-ins"
```

### Task 11: Limit every model request to current rating permissions

**Files:**

- Modify: `convex/lifestyleReviews.ts`, `convex/schema.ts`, `convex/records.ts`, `convex/coach.ts`, `convex/coachTurns.ts`, `convex/turnAccess.ts`, `web/Coach.tsx`, `web/App.tsx`, `web/LifestyleReview.tsx`, `web/Settings.tsx`, `web/useConversation.ts`, `web/Consent.tsx`
- Test: `convex/lifestyleReviews.test.ts`, `convex/coach.test.ts`, `convex/records.test.ts`, `web/Coach.test.tsx`, `web/Settings.test.tsx`

**Interfaces:**

- Consumes: `Rating`, `Turn`, `reading`, `running`, `requireContinuation`, `continuationDigest`, `gatewayOptions` and `useConversation`.
- Produces: `Sharing = {kind:'private'} | {kind:'now',conversationId:string,consentVersion:number} | {kind:'remember'}`. Extend `Rating` with `sharing:Sharing`. `api.lifestyleReviews.share({recordId,id:RatingId,version:number,sharing:Sharing}) → null`. `visibleRatings(ctx:QueryCtx,turn:Turn):Promise<Pick<Rating,'pillar'|'value'>[]>`. Expose `contextVersion:number` on the active record, pin it on each turn and require it on `sendTurn`. `requireContext(record:Doc<'records'>,version:number):void` in `turnAccess.ts`.

- [ ] **Step 1: Write the failing test.** Name it `withdrawal between calls drops echoed text and preserves one save`. Share just sleep 3 in conversation A. Use `scriptGateway(false, …)` with explicit calls, including an earlier assistant echo. Withdraw from tab B between fetches, before a lost send retries, and before `continueAfterSave` on separate fixtures. Inspect every outgoing body in memory. Repeat with Remember this, a newer private rating, consent renewal and deletion.

```ts
expect([nowInA,nowInB,nowAfterRenewal]).toEqual([[3],[],[]])
expect([rememberedInB,newPrivateInB]).toEqual([[3],[]])
expect([laterBodiesWithRating,laterBodiesWithEcho,lateReplies,repeatSaves]).toEqual([0,0,0,0])
expect([historyAfterWithdrawal,historyAfterDelete]).toEqual([1,0])
expect(freshRequest.messages.some(m=>m.content.includes("echo-sentinel"))).toBe(false)
```

- [ ] **Step 2: Verify red.** Run `npm test -- convex/lifestyleReviews.test.ts convex/coach.test.ts convex/records.test.ts web/Coach.test.tsx web/Settings.test.tsx`. Expect missing sharing controls or stale payload replay.
- [ ] **Step 3: Implement.** Offer **Discuss this now**, **Remember this** and withdrawal on individual ratings. Default to private. Scope temporary sharing by record, rating, tab conversation and consent generation. Read only permitted rows at runtime. On permission change, correction or deletion advance the context version and invalidate stale requests. Reset a corrected rating to private. Check immediately before every gateway fetch, tool read/write, continuation and reply delivery. Clear affected model history and cached retry payloads across tabs. Never relabel a stale request with a fresh version. Recover receipts without replay. If the bound continuation is stale, preserve its save and offer a fresh read. Explain that sent messages cannot be recalled.
- [ ] **Step 4: Verify green.** Run `npm test -- convex/lifestyleReviews.test.ts convex/coach.test.ts convex/records.test.ts web/Coach.test.tsx web/Settings.test.tsx`. Expect all selected tests to pass.
- [ ] **Step 5: Commit.**

```sh
git add -- convex/lifestyleReviews.ts convex/schema.ts convex/records.ts convex/coach.ts convex/coachTurns.ts convex/turnAccess.ts web/Coach.tsx web/App.tsx web/LifestyleReview.tsx web/Settings.tsx web/useConversation.ts web/Consent.tsx convex/lifestyleReviews.test.ts convex/coach.test.ts convex/records.test.ts web/Coach.test.tsx web/Settings.test.tsx
git commit -m "Enforce rating permissions across turns, tabs and retries"
```

### Task 12: Require permission to remember a fact and let the owner manage it

**Files:**

- Create: `web/SavedFacts.tsx`
- Modify: `convex/coachingFacts.ts`, `convex/coachTurns.ts`, `convex/coach.ts`, `convex/schema.ts`, `convex/records.ts`, `web/Settings.tsx`, `web/Coach.tsx`, `web/useConversation.ts`, `scripts/prompt-browser.mts`, `scripts/hosted-acceptance/convex/acceptanceEvidence.ts`, `prompts/coach-system.md`
- Test: `convex/coach.test.ts`, `convex/records.test.ts`, `web/Settings.test.tsx`, `web/Coach.test.tsx`, `scripts/prompt-evals.test.mts`

**Interfaces:**

- Consumes: `profileTopics`, `reviewTopics`, `requireContext` and the existing versioned `reflections` operations.
- Produces: `Fact = {topic:string,words:string,version:number}`. `api.coachingFacts.list({recordId}) → Fact[]` and `api.coachingFacts.edit({recordId,topic:string,version:number,words:string|null}) → null`. `api.coachingFacts.confirm({recordId,conversationId,turnId,answers:Record<string,string|null>,version:number}) → null`. `SavedFacts({recordId}:{recordId:RecordId}):ReactElement`.

- [ ] **Step 1: Write the failing test.** Name it `a suggestion alone cannot store a sensitive fact`. Script an unsolicited health answer, decline it, then explicitly confirm a preference. Correct it in Settings, test stale confirmation, and delete it. Use fresh conversations for each read. Verify a rating cannot be copied into saved memory by a tool alone.

```ts
expect(afterDecline).toEqual([])
expect(afterEdit).toEqual({preferences:"Walk at lunch"})
await expect(staleConfirm).rejects.toThrow("STALE_FACT")
expect(afterDelete).toEqual({})
expect(replayedOldWording).toBe(false)
```

- [ ] **Step 2: Verify red.** Run `npm test -- convex/coach.test.ts convex/records.test.ts web/Settings.test.tsx web/Coach.test.tsx scripts/prompt-evals.test.mts`. Expect direct tool save or no Settings editor.
- [ ] **Step 3: Implement.** Make `saveAnswers` prepare a tab-local review of exact wording, including skips. Bind a digest of the offer and expected profile version to the turn. Write only on the owner’s confirmation, once. Cancel without storing the text. Retain selected-topic reads and distinguish skipped answers from deleted facts. Manage individual topics in Settings. Invalidate prior model context after correction or deletion. Keep weekly answers and self-reflections in their own explicit flows and prevent implicit copies of sensitive details. Update scripted and browser intake and motivation cases to click confirmation before snapshot assertions, preserving the original turn counts.
- [ ] **Step 4: Verify green.** Run `npm test -- convex/coach.test.ts convex/records.test.ts web/Settings.test.tsx web/Coach.test.tsx scripts/prompt-evals.test.mts`. Expect all selected tests to pass.
- [ ] **Step 5: Commit.**

```sh
git add -- web/SavedFacts.tsx convex/coachingFacts.ts convex/coachTurns.ts convex/coach.ts convex/schema.ts convex/records.ts web/Settings.tsx web/Coach.tsx web/useConversation.ts scripts/prompt-browser.mts scripts/hosted-acceptance/convex/acceptanceEvidence.ts prompts/coach-system.md convex/coach.test.ts convex/records.test.ts web/Settings.test.tsx web/Coach.test.tsx scripts/prompt-evals.test.mts
git commit -m "Let people control saved coaching facts explicitly"
```
