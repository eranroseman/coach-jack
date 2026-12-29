# Plan Decisions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let people undo a skip, remove a plan link, and carry a declined substitution across chats until they explicitly reconsider it.

**Architecture:** Extend the existing proposal transaction for the three confirmed changes. Store refusal decisions by exact pair, reuse the current affected-week version checks, and expose only relevant pair IDs to the coach.

**Tech Stack:** TypeScript, Convex, React, Zod, Vitest with convex-test, and Playwright.

**Spec:** [Plan decisions and reflection management](../specs/2026-12-29-record-corrections-design.md#plan-decisions).

## Global Constraints

- Use fictional accounts and disposable records for development and evaluation.
- Keep coaching data, captured model requests and replies, credentials and browser session files out of Git and review artifacts. Save manual captures and exports containing that data in the ignored `.local/` directory.
- Use the existing TypeScript, Convex, React, Vitest and Playwright stack with no new dependencies.
- Own every read and write through the signed-in person's active coaching record. Keep direct record management available during a pause for renewed model consent.
- Preserve existing records and existing approval behavior. Advance the whole-record deletion preview revision for each effective change.
- Read `node_modules/convex/docs/what-to-use-when.md` and its installed mutation, index and pagination guides before editing Convex code. In a fresh task checkout, use `CONVEX_AGENT_MODE=anonymous npx convex init` followed by `npx convex codegen --typecheck enable` when changes need regenerated bindings.

## Review Focus

1. A second tab replaces the linked entry after review. Accepting the old unlink card preserves the new link (Task 1).
2. A browser tab running an older bundle accepts a new action without its review kind. The server preserves the plan (Task 1).
3. Two tabs have cards for the same pair or the same refusal is retried. The refusal persists once and the competing card becomes stale (Task 2).
4. A person cancels or rejects a reconsideration. The exact refusal persists and any competing reconsideration becomes stale after rejection (Task 3).
5. A historical decline refers to changed facts or a removed entry. The migration leaves that history alone (Task 4).

---

## File structure

- `convex/schema.ts`, `convex/proposals.ts`, `convex/coach.ts` and `web/ProposalCard.tsx` own the new change variants, approvals and display.
- `convex/planDeclines.ts` owns refusal storage, the scoped chat mutation and legacy backfill. `convex/weekly.ts` projects live pairs into the selected coach week. `convex/activities.ts` and `convex/records.ts` own removal and purge.
- `prompts/coach-system.md` governs selecting a tool from the person's request. `docs/evals.md` defines the hosted cases for this contract.

### Task 1. Undo skips and remove links through a confirmed card

**Files:** Modify `convex/schema.ts`, `convex/proposals.ts`, `convex/coach.ts`, `web/ProposalCard.tsx` and `prompts/coach-system.md`. Test in `convex/proposals.test.ts` and `web/ProposalCard.test.tsx`.

**Interfaces:** Extend `PlanChange` with `{ kind: "unskipActivity"; plannedId: PlannedId }` and `{ kind: "unlinkActivity"; plannedId: PlannedId; activityId: ActivityId }`. Extend `api.proposals.respond` with optional `reviewedKind: "unskipActivity" | "unlinkActivity"`. Keep its existing `ProposalReceipt` return. Task 3 extends the same `reviewedKind` validator.

- [ ] Add failing tests using `setup()` in `convex/proposals.test.ts`. Reserve fresh turns with `advance` after applying a prior card. Pass `reviewedKind` for affirmative actions in the new cases, leaving the legacy helper behavior for old kinds. For replacement, reserve a separate `conversationId` with sequence `1`; advancing the original conversation would retire its card instead of exercising a stale one.

  ```ts
  // "undo skip restores the same planned activity"
  expect(restored).toMatchObject({ id: fridayId, date: "2026-12-18", outcome: { status: "unknown", reason: "no_link" } });
  expect(afterSkipRevision.state).toBe("skipped");
  expect(restoredRevision).toMatchObject({ state: "active", version: afterSkipRevision.version + 1 });
  // "unlink preserves the completed entry and weekly total"
  expect(weekAfter).toMatchObject({ totalActivities: 3, knownMinutes: 45, counts: { fulfilled: 1, partial: 1, unknown: 1 } });
  expect(weekAfter.activities.find(({ id }) => id === danceId)).toEqual(danceBefore);
  // "an old unlink review preserves a replacement link"
  expect(oldUnlinkReceipt.state).toBe("stale");
  expect(currentFriday.outcome.activityId).toBe(replacementId);
  // "a client must review the new kind before accepting"
  await expect(acceptWithoutReviewedKind(unskip)).rejects.toThrow("PROPOSAL_REVIEW_REQUIRED");
  expect((await summary()).counts.skipped).toBe(1);
  ```

- [ ] Add failing card tests. Render both kinds with fixture review lines for **Planned** and, for unlinking, **Currently linked to Entry #3**. Assert exact sentences `Restore this planned activity. Its outcome will be unknown.` and `Remove this link. The completed activity and its minutes stay saved.` Assert Accept submits the card's exact `reviewedKind`.
- [ ] Add a cross-week unlink test. Move Friday's planned item to December 28 (`2026-W53`) and approve a substitution using a 25-minute activity on December 26 (`2026-W52`). On unlink, assert that the `2026-W51`, `2026-W52` and `2026-W53` versions each advance by one, the completed week still shows 25 minutes, and the moved activity in `2026-W53` has outcome `{ status: "unknown", reason: "no_link" }`.
- [ ] Run `npm test -- convex/proposals.test.ts web/ProposalCard.test.tsx`. Expect the new variants and review checks to fail.
- [ ] Extend the stored change validator and Zod tool schema. In `prepare`, allow unskip for a currently skipped row, append the active plan revision with unchanged effective fields, and leave the outcome unlinked. Allow unlink on an active row only if the requested completed ID is the current link. Delete only that link. Use `INVALID_UNSKIP` and `STALE_ACTIVITY_LINK` for invalid proposals. Keep original, effective and any completed-entry weeks in the existing version snapshot. Reuse `respond` to bump those weeks and recompute reminders. Keep the current linked entry in `view` for review.
- [ ] Require `reviewedKind` equal to the stored kind on Accept for these variants. Raise `PROPOSAL_REVIEW_REQUIRED` before any apply. Let existing kinds accept through the current API. Add the tested copy and include `reviewedKind` in new card submissions.
- [ ] Format the opening of `prompts/coach-system.md`. Start with `# Coach Jack system prompt`, a blank line, `## Operating instructions`, and another blank line before `You are Coach Jack.` Add a blank line between the opening topics in their existing order: identity and record consent, safety and tool boundaries, logging and receipts, profile answers and reflections, progress and plan changes, weekly check-ins, and reminders. Keep both template placeholders and the heading levels from `## Onboarding and the first weekly plan` onward.
- [ ] In the system prompt, route explicit undo and unlink requests through one `offer` using stored IDs. Ask which entry if ambiguous. Tell the person the completed activity remains in the record after unlink.
- [ ] Inspect `git diff -- prompts/coach-system.md`. Expect one H1 at the top, the opening H2, paragraph breaks, and the undo and unlink guidance from this task. Run `npm test -- convex/domain/coachPrompt.test.ts` and expect the template renderer tests to pass.
- [ ] Run `npm test -- convex/proposals.test.ts convex/reminders.test.ts web/ProposalCard.test.tsx && npm run typecheck`. Expect every test and typecheck to pass.
- [ ] Commit the task files as `Support confirmed skip reversal and activity unlinking`.

### Task 2. Save exact substitution refusals from cards and Coach

**Files:** Create `convex/planDeclines.ts`. Modify `convex/schema.ts`, `convex/records.ts`, `convex/activities.ts`, `convex/proposals.ts`, `convex/weekly.ts`, `convex/coach.ts`, `convex/_generated/api.d.ts` and `prompts/coach-system.md`. Test in `convex/proposals.test.ts` and `convex/coach.test.ts`.

**Interfaces:** Add `declinedSubstitutions` with fields `recordId`, `plannedId`, `activityId` and `sourceTurnId: Id<"coachTurns">`. Index by `by_record_planned_activity` over record, planned and completed IDs and `by_record_activity` over record and completed ID. Define `SubstitutionPair = { plannedId: PlannedId; activityId: ActivityId }`. Export `currentDecline(ctx: QueryCtx, recordId: RecordId, pair: SubstitutionPair): Promise<Doc<"declinedSubstitutions"> | null>` and `rememberDecline(ctx: MutationCtx, recordId: RecordId, pair: SubstitutionPair, sourceTurnId: Id<"coachTurns">): Promise<"declined" | "unchanged" | "alreadyLinked">`. Add `internal.planDeclines.decline({ ...turnFields, plannedId, activityId })` with that result and expose it to the coach as `declineSubstitution({ plannedId, activityId })`. Add `declinedSubstitutions: Array<SubstitutionPair & { declineId: Id<"declinedSubstitutions"> }>` to the internal coach week response. Add `{ kind: "substitutionDecision" }` to the existing record-change union for revision-only writes from explicit chat refusals and backfill.

- [ ] Add failing tests with the 45-minute fixture. Reserve two conversation IDs under the same account and make competing Friday/dance cards. For the typed path, send a scripted model call through the mock in `convex/coach.test.ts`, followed by a scoped read in a new conversation. In the cleanup tests remove the dance, remove Friday through its card, or delete the record in separate fixtures.

  ```ts
  // "a declined substitution persists across tabs and blocks old cards"
  expect(otherReceipt.state).toBe("stale");
  expect(freshWeek.declinedSubstitutions).toEqual([{ plannedId: fridayId, activityId: danceId, declineId }]);
  await expect(offerFromNewTurn(link)).rejects.toThrow("SUBSTITUTION_DECLINED");
  expect((await summary()).knownMinutes).toBe(45);
  // "an exact typed refusal is idempotent and leaves an already-linked pair intact"
  expect(await sendDecline()).toBe("declined");
  expect(await retrySameTurn()).toBe("unchanged");
  expect(await previewAfterRetry()).toEqual(previewAfterFirstWrite);
  expect(await declineAlreadyLinked()).toBe("alreadyLinked");
  // "retired and stale declines leave no refusal"
  expect(livePairCount).toBe(0);
  // "removing either entry or the record clears its refusals"
  expect(remainingPairRows).toHaveLength(0);
  ```

- [ ] Extend the cross-tab fixture to move the planned Friday walk to another week. Verify the original coach week omits the moved pair, the destination week exposes the same refusal ID and pair, and no minute totals change.
- [ ] Run `npm test -- convex/proposals.test.ts convex/coach.test.ts`. Expect failures for the missing table, tool and persistence.
- [ ] Implement the pair write. Validate the active record's two existing entries. A link already in force for the requested pair returns `alreadyLinked`, including an incompatible link. Use `sourceTurnId` to recognize an exact retry. Insert or refresh one row for a distinct refusal and bump the planned item's original and effective weeks and the completed entry's week. Use `running` for the chat mutation and advance the record revision only on a new refusal. For browser Decline of a substitution, check current turn and week freshness before calling the same helper in `respond`. Let the existing close transaction advance the record revision once. An ordinary substitution offer throws `SUBSTITUTION_DECLINED` when refused. An outstanding ordinary card closes as `stale` if its pair is now refused, including when the refusal came from a backfill and week versions still match.
- [ ] Remove associated pair rows through the planned and completed indexes when either entry is removed, and include the record index prefix in whole-record purge. Project only live refusal IDs for the requested effective week through `readCoachWeek` and its validator. Keep reason and reaction text out of the table and projection.
- [ ] Wire `declineSubstitution` into `convex/coach.ts` and prompt. Call it only after an explicit refusal of a specific pair. Clarify a missing target and leave an already-linked pair in place until the person approves unlinking. Explain success only after the tool confirms it.
- [ ] Regenerate bindings. Run `npm test -- convex/proposals.test.ts convex/coach.test.ts convex/activities.test.ts convex/records.test.ts && npm run typecheck`. Expect every test and typecheck to pass.
- [ ] Commit the task files as `Persist exact substitution refusals across conversations`.

### Task 3. Reconsider an exact refusal with a fresh confirmation

**Files:** Modify `convex/schema.ts`, `convex/proposals.ts`, `convex/coach.ts`, `web/ProposalCard.tsx`, `prompts/coach-system.md` and `docs/evals.md`. Test in `convex/proposals.test.ts` and `web/ProposalCard.test.tsx`.

**Interfaces:** Add `{ kind: "reconsiderSubstitution"; plannedId: PlannedId; activityId: ActivityId; declineId: Id<"declinedSubstitutions"> }` to the stored change and tool schema. Add `"reconsiderSubstitution"` to `reviewedKind`. Consume Task 2's exact-pair read and refusal lookup. The approval control is labeled **Reconsider and count**.

- [ ] Add failing backend and card tests. Start with an exact Friday/dance refusal. Ask again in a fresh conversation and reserve another tab for a competing card. For a wrong ID, use a real refusal from another pair. Render the same case on the card with the planned and completed review lines.

  ```ts
  // "reconsideration applies only the exact current refusal on approval"
  await expect(offerReconsideration(wrongId)).rejects.toThrow("STALE_SUBSTITUTION_DECLINE");
  expect(refusalsBeforeAccept).toHaveLength(1);
  expect(accepted.state).toBe("applied");
  expect(fridayAfter.outcome).toEqual({ status: "fulfilled", activityId: danceId });
  expect(refusalsAfterAccept).toHaveLength(0);
  expect((await summary()).knownMinutes).toBe(45);
  // "declining reconsideration preserves the refusal and stales competing cards"
  expect(refusalsAfterDecline.map(({ _id }) => _id)).toEqual([declineId]);
  expect(otherCardReceipt.state).toBe("stale");
  ```

- [ ] Run `npm test -- convex/proposals.test.ts web/ProposalCard.test.tsx`. Expect missing-kind and button failures.
- [ ] Implement the change using the existing substitution preparation and review lines. Validate `declineId` against the current exact pair in `prepare`, and delete it inside the accepted link write. Retain the refusal while a card is open. For a fresh decline, use Task 2's shared refusal write to invalidate competing cards. Require the reviewed kind for Accept. Render the tested affirmative label and the existing planned and completed context.
- [ ] Add prompt guidance to use reconsideration only after an explicit request to revisit that exact pairing and a scoped week read. Add fictional evaluation cases in `docs/evals.md` for cross-tab refusal, stale acceptance, reconsideration, unskip and unlink. Keep their observed weeks and original activity totals in the assertions.
- [ ] Run `npm test -- convex/proposals.test.ts convex/coach.test.ts web/ProposalCard.test.tsx && npm run typecheck`. Expect every test and typecheck to pass.
- [ ] Commit the task files as `Confirm reconsideration of a declined substitution`.

### Task 4. Carry forward eligible old declines and verify the release

**Files:** Modify `convex/planDeclines.ts` and `docs/coach-jack-pilot.md`. Test in `convex/proposals.test.ts`.

**Interfaces:** Add `internal.planDeclines.backfill({ paginationOpts, dryRun }: { paginationOpts: PaginationOptions; dryRun: boolean })` returning `{ continueCursor: string; isDone: boolean; eligible: number; inserted: number }`. Use a maximum batch of `25` historical proposals. Reuse Task 2's exact index and Task 3's freshness check at acceptance.

- [ ] Add the failing backfill test. Seed two declined substitution cards for one live unchanged pair, one declined card with old week versions and one card for a deleted entry. Run dry, apply, and replay from the start. Assert that dry-run writes zero, only one pair row is inserted, replay inserts zero, and the stale and deleted pairs remain absent. If multiple legacy rows qualify for the same pair, use the first encountered intact declined card as the source.
- [ ] Run `npm test -- convex/proposals.test.ts -t "backfill"`. Expect the missing backfill function to fail.
- [ ] Implement the internal paginated migration. Check stored state, exact pair ownership, active record, live entries, current week versions and the absence of a link for that pair. Use `findTurn(ctx, proposal)` from `convex/turnAccess.ts` to resolve the source turn and skip missing turns or existing refusal rows. Keep historic proposals unchanged. Read the current record for each inserted refusal before advancing its revision. Keep week versions steady during the batch so other intact legacy rows remain eligible. Ordinary acceptance still consults the refusal. Verify the current pair guard and a fresh version snapshot when accepting reconsideration.
- [ ] Document the dry-run-first command `npx convex run planDeclines:backfill '{"paginationOpts":{"numItems":25,"cursor":null},"dryRun":true}' --deployment "$decision_deployment"` and continuation with `continueCursor`. Specify the authorized disposable target for rehearsal and the existing release authorization for any live run. Pin the new prompt to its compatible app commit.
- [ ] Run `npm test -- convex/proposals.test.ts && npm run verify && npm run verify:acceptance`. Expect every check to pass.
- [ ] Commit the task files as `Carry forward intact declined substitution decisions`.
- [ ] Run the existing hosted acceptance workflow for the exact merged app and prompt commit, then run the new fictional cases on its disposable deployment using independent sessions. Record case decisions and cleanup in the existing issue. When authorized, release through the existing app and prompt publishing workflow with the verified target and matching attestation.
