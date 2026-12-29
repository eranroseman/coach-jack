# Reflection Management Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a person find, edit or remove an individual saved reflection in **Week**.

**Architecture:** Add a paginated browser view and versioned writes over the existing reflection table. Use the record access and deletion-revision checks already used for completed activity edits, and gate writes while the source coaching turn is running.

**Tech Stack:** TypeScript, Convex, React, Vitest with convex-test and Happy DOM, and Playwright.

**Spec:** [Plan decisions and self-reflection management](../specs/2026-12-29-record-corrections-design.md#self-reflection-management).

## Global Constraints

- Use fictional accounts and disposable records for development and evaluation.
- Keep coaching data, captured model requests and replies, credentials and browser session files out of Git and review artifacts. Save manual captures and exports containing that data in the ignored `.local/` directory.
- Use the existing TypeScript, Convex, React, Vitest and Playwright stack with no new dependencies.
- Own every read and write through the signed-in person's active coaching record. Keep direct record management available during a pause for renewed model consent.
- Preserve existing records and existing approval behavior. Advance the whole-record deletion preview revision for each effective change.
- Read `node_modules/convex/docs/what-to-use-when.md` and its installed mutation and pagination guides before editing Convex code. In a fresh task checkout, use `CONVEX_AGENT_MODE=anonymous npx convex init` followed by `npx convex codegen --typecheck enable` to generate local bindings.

## Review Focus

1. A reflection from before versioning remains editable with initial version `1` (Task 1).
2. A source turn retries a save. The running-turn write gate prevents an edit or removal from recreating the old wording (Task 1).
3. A removal started in one tab becomes stale after an edit in another tab. The newer text stays saved and the next confirmation shows it (Tasks 1 and 2).
4. The linked completed activity has been removed. The reflection can still be edited or removed (Task 1).
5. A week has more than 20 reflections. Each page remains accessible and changing weeks resets the editor and confirmation (Tasks 1 and 2).

---

## File structure

- `convex/reflections.ts` owns browser reads and writes. `convex/schema.ts`, `convex/coachingFacts.ts` and `convex/records.ts` own the version field, initialization and deletion-preview revision.
- `web/WeekReflections.tsx` owns list, edit and removal controls. `web/ThisWeek.tsx` supplies the active record and selected week.
- `convex/reflections.test.ts`, `web/WeekReflections.test.tsx`, and `docs/evals.md` specify operation and user-facing behavior.

### Task 1. Add versioned, record-scoped reflection operations

**Files:** Create `convex/reflections.ts` and `convex/reflections.test.ts`. Modify `convex/schema.ts`, `convex/coachingFacts.ts`, `convex/records.ts` and `convex/_generated/api.d.ts`.

**Interfaces:** Export `ReflectionView = { id: Id<"reflections">; date: LocalDate; text: string; version: number; editable: boolean; activityLabel?: string }`. Add `api.reflections.listWeek({ recordId, week, paginationOpts }): PaginationResult<ReflectionView>`, `api.reflections.correct({ recordId, reflectionId, expectedVersion, text }): { reflectionId: Id<"reflections">; version: number }` and `api.reflections.remove({ recordId, reflectionId, expectedVersion }): { reflectionId: Id<"reflections">; status: "removed" }`. Use `Id<"reflections">` and `number` for `reflectionId` and `expectedVersion`, and `RecordId`, `IsoWeek`, `PaginationOptions` and `string` for the remaining arguments. Add `{ kind: "reflectionRemoved" }` to the existing record-change union.

- [ ] Add failing tests. Use `newPilot({ initialPrompt: null })`, `startFixtureRecord(alice)`, reserve a turn with consent version `1`, and save a `2026-12-16` reflection with text `"Felt good"`. Finish the turn except for the pending test. Use `t.withIdentity({ subject: aliceId })` for a second session and `bob` for cross-account access. Derive the legacy row by clearing its `version` after the real save so its deletion count is correct.

  ```ts
  // "a legacy reflection can be corrected in place"
  expect(listed).toMatchObject({ id, date: "2026-12-16", version: 1, text: "Felt good" });
  expect(await correct("  Felt better with company.\n", 1)).toEqual({ reflectionId: id, version: 2 });
  expect(updated).toMatchObject({ _id: id, date: saved.date, activityId: saved.activityId, turnId: saved.turnId, text: "  Felt better with company.\n" });
  // "a running source turn protects its write from edit and removal"
  expect(pendingView.editable).toBe(false);
  await expect(correct("Different", 1)).rejects.toThrow("REFLECTION_PENDING");
  await expect(remove(1)).rejects.toThrow("REFLECTION_PENDING");
  // "old confirmations cannot overwrite newer reflection text"
  await expect(removeFromSecondTab(1)).rejects.toThrow("STALE_REFLECTION");
  expect(await confirmWholeRecordDeletion(oldPreview.revision)).toBe("stale");
  // "a removal decrements the count once and preserves other facts"
  expect(afterRemove.counts.coachingFacts).toBe(beforeRemove.counts.coachingFacts - 1);
  expect(afterRemove.revision).toBe(beforeRemove.revision + 1);
  // "week pagination reaches an older reflection with a removed activity"
  expect(first.page).toHaveLength(20);
  expect(next.page).toContainEqual(expect.objectContaining({ id: olderId, editable: true }));
  expect(next.page.find((row) => row.id === olderId)?.activityLabel).toBeUndefined();
  ```

- [ ] Add access and no-op assertions to those fixtures. Bob's list and both writes reject a supplied Alice record ID. Cross-record reflection IDs reject with `STALE_REFLECTION`. Empty or whitespace-only text rejects with `EMPTY_REFLECTION`. Identical text at the current version returns the same version and leaves the deletion preview unchanged. The pending fixture retries the same save before finish and finds one row. A finished source permits a fresh edit. Give the removal fixture a second coaching fact so the count comparison is defined. A repeated remove of the same ID fails stale with the preview unchanged. The removed-link fixture can still edit the older reflection after paging to it.
- [ ] Run `npm test -- convex/reflections.test.ts`. Expect failures for the missing browser functions.
- [ ] Add optional `version` in the schema, set `version: 1` for new tool saves, and use `version ?? 1` for legacy reads and writes. Preserve the existing coach read and save response shapes.
- [ ] Implement `listWeek` using `requireActiveRecord` with the supplied record ID, `weekBounds`, and descending `by_record_date` pagination with the built-in `paginationOptsValidator`. Project an entry label through `entryLabel` only for a live completed entry owned by the record. Derive `editable` from the source turn's `current && state === "running"`; missing or terminal source turns allow edits.
- [ ] Implement both writes in `convex/reflections.ts` using one version and ownership check. Reject a running source server-side. Preserve exact nonblank text and patch only text and version for a changed edit. Route edits through `recordChanged(ctx, record, { kind: "coachingFact", added: false })`. Remove only the reflection and use `reflectionRemoved` to decrement the existing coaching-fact count and bump the record revision in the same transaction. Reuse the existing reflection purge.
- [ ] Regenerate bindings. Run `npm test -- convex/reflections.test.ts convex/coach.test.ts convex/records.test.ts && npm run typecheck`. Expect every test and typecheck to pass.
- [ ] Commit the task files as `Add versioned reflection management operations`.

### Task 2. Manage individual reflections in Week

**Files:** Create `web/WeekReflections.tsx` and `web/WeekReflections.test.tsx`. Modify `web/ThisWeek.tsx`, `web/ThisWeek.css`, `web/ThisWeek.test.tsx` and `docs/evals.md`.

**Interfaces:** Export `WeekReflections({ recordId, week, active }: { recordId: RecordId; week: IsoWeek; active: boolean })`. Consume Task 1's query and mutations. Use `usePaginatedQuery` with `initialNumItems: 20`, skip while inactive and call `loadMore(20)` through **Show more reflections**.

- [ ] Add failing Happy DOM tests using the `act` and mocked Convex hooks pattern from `web/ThisWeek.test.tsx`. Render two dated rows and provide a mock pagination hook. Use the following assertions with the actual inputs and buttons.

  ```tsx
  // "editing a reflection keeps its ID and version"
  expect(correct).toHaveBeenCalledWith({ recordId, reflectionId, expectedVersion: 1, text: "Felt better with company." });
  // "removal requires a fresh confirmation of the visible version"
  expect(remove).not.toHaveBeenCalled(); // After opening and canceling the confirmation.
  expect(remove).not.toHaveBeenCalled(); // After version 2 arrives during a version 1 confirmation.
  expect(remove).toHaveBeenCalledWith({ recordId, reflectionId, expectedVersion: 2 }); // After opening again and confirming.
  // "show more loads the next page and a week change closes the old editor"
  expect(loadMore).toHaveBeenCalledWith(20);
  expect(container.querySelector("textarea")).toBeNull();
  ```

- [ ] Run `npm test -- web/WeekReflections.test.tsx web/ThisWeek.test.tsx`. Expect the missing component and integration to fail.
- [ ] Build the **Reflections** section. Group rows by local date and show the optional entry label. Use an inline accessible textarea labeled **Reflection** with **Save changes** and **Cancel**. Use an inline review with the selected reflection and **Remove reflection** and **Cancel**. Hide actions for a pending row and show **Saving reflection…** while its source turn remains active. Use text rendering for the reflection contents.
- [ ] Bind draft and confirmation to the selected ID and version. Cancel the pending write UI on a newer version, record change or week switch. A server stale response says **This reflection changed. Open it again to review the latest text.** Restore controls after a failed submission and guard duplicate clicks during a write. Reset UI state on record or week change by keying the section from `ThisWeek` with both values.
- [ ] Integrate below completed activities in the selected **Week**. Keep inactive tabs skipped. Extend the parent test mock for `usePaginatedQuery` and verify selecting another week loads that week. Add a fictional hosted case that makes an edit in one session and cancels or refreshes a removal in a second, with the final record-deletion preview counting the removal.
- [ ] Run `npm test -- web/WeekReflections.test.tsx web/ThisWeek.test.tsx convex/reflections.test.ts && npm run verify && npm run verify:acceptance`. Expect every check to pass.
- [ ] Commit the task files as `Manage saved reflections in Week`.
- [ ] Verify the fictional reflection case on the disposable hosted deployment. Inspect the visible row, activity count and whole-record deletion preview, and record redacted results in the existing issue. Release through the existing app workflow when authorized.
