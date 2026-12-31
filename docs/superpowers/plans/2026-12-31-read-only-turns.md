# Read-only Coaching Turns Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep an activity log draft or pending proposal available until Coach receives permission to begin new work in that conversation.

**Architecture:** The coaching turn module reserves every fresh turn read-only. The existing grant transaction checks the latest running turn and consent before it supersedes a review and grants access together. Test fixtures use both real mutations, and tests of the transition call them separately.

**Tech Stack:** Node.js 24, TypeScript, Convex, convex-test, Vitest.

**Spec:** [Turn reservation](../specs/2026-12-31-coach-and-acceptance-design.md#turn-reservation)

## Global Constraints

- Use Node.js 24 and the existing lockfile.
- Use fictional accounts and disposable records.
- Keep coaching data, captured model requests and replies, credentials and browser session files out of Git and review artifacts.
- Keep the existing access checks, independent release verification and cleanup requirements. No live deployment, production data, new provider binding or prompt change is needed to verify these changes.
- Read `node_modules/convex/docs/what-to-use-when.md` first, then `testing/convex-test.mdx` and `functions/mutation-functions.mdx` under that directory before writing Convex code.

## Review Focus

- **F1** A duplicate send while Coach waits for permission leaves the turn read-only and the earlier proposal available.
- **F2** A new reservation after consent renewal leaves a proposal open. A successful grant closes it and invalidates the deletion preview exactly once.
- **F3** A later send overtakes a delayed grant. The earlier activity log draft remains available to save.
- **F4** Consent changes between reservation and grant. Coach loses access while the person can still save the earlier draft.
- **F5** An intervening reservation preserves an eligible read after Save activity. A later grant ends that access while preserving the activity log confirmation.

---

## File map

Line numbers refer to `433e393`. Work from the repository root. Use the existing [conversation and recovery rules](../../architecture.md#conversation-and-recovery).

| File                         | Responsibility                                                          |
| ---------------------------- | ----------------------------------------------------------------------- |
| `convex/test.setup.ts`       | Shared fixture for turns that need write access                         |
| `convex/activities.test.ts`  | Reviewed batches, proposals and retries after a newer grant             |
| `convex/coach.test.ts`       | Access races, activity log drafts, continued reads and recovery         |
| `convex/proposals.test.ts`   | Pending and superseded proposals, duplicate sends and deletion previews |
| `convex/records.test.ts`     | Consent checks and changes to the coaching record                       |
| `convex/reflections.test.ts` | Saving self-reflections                                                 |
| `convex/reminders.test.ts`   | Postponements and changes to planned activities                         |
| `convex/weekly.test.ts`      | Plan changes and read-only progress                                     |
| `convex/coachTurns.ts`       | Reservation, grant and recovery                                         |
| `convex/coach.ts`            | The only production caller of reservation                               |

### Task 1: Exercise the real grant in write fixtures

**Files:**

- Modify: `convex/test.setup.ts`
- Test: `convex/activities.test.ts`, `convex/coach.test.ts`, `convex/proposals.test.ts`, `convex/records.test.ts`, `convex/reflections.test.ts`, `convex/reminders.test.ts`, `convex/weekly.test.ts`

**Interfaces:**

- Consumes: `reserve(args: Turn & { consentVersion: number, sequence: number, reviewSnapshotId?: string, readOnly?: true }): Promise<FunctionReturnType<typeof internal.coachTurns.reserve>>` and `grantWork(turn: Turn): Promise<null>` through the actor's `mutation`. Both mutations live in `internal.coachTurns`. Use `Turn` from `./turnAccess`.
- Produces: `startFixtureWork(actor: Awaited<ReturnType<typeof newPilot>>["alice"], args: Omit<FunctionArgs<typeof internal.coachTurns.reserve>, "readOnly">): Promise<FunctionReturnType<typeof internal.coachTurns.reserve>>` in `convex/test.setup.ts`. Import both function types from `convex/server`.

- [ ] **Step 1: Write the failing test**

In `convex/proposals.test.ts`, add `readOnly: true` to the existing `advance` reservation in `setup`. Exercise a fresh write followed by recovery. Keep the existing sequence map.

```ts
test("a duplicate running send recovers without another grant", async () => {
  const { alice, advance, turn, offer, link } = await setup();
  const proposal = await offer(link);
  await alice.mutation(internal.coachTurns.finish, { ...turn, failed: false });
  await alice.mutation(internal.coachTurns.reserve, {
    ...turn,
    turnId: "second",
    sequence: 2,
    consentVersion: 1,
    readOnly: true,
  });
  await expect(advance("second")).resolves.toEqual({
    state: "running",
    result: { receipts: [], preservesReview: true },
  });
  await expect(offer(link, "second")).rejects.toThrow("STALE_TURN");
  await expect(
    alice.query(api.coachTurns.receipt, turn),
  ).resolves.toMatchObject({ proposal });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run `npm test -- convex/proposals.test.ts -t "a duplicate running send"`. Expect F1 to fail with `STALE_TURN` on the first offer because setup has yet to obtain a grant.

- [ ] **Step 3: Implement the shared fixture**

Export `startFixtureWork` with the signature above. Reserve with `{ ...args, readOnly: true }`. For a fresh response only (`!("result" in reservation)`), await `grantWork` with exactly `recordId`, `conversationId` and `turnId`. Return the unchanged reservation in both branches. Propagate failures. Use this fixture in `advance`, moving the flag from its arguments into the fixture. Keep the explicit flag in F1 until Task 2.

- [ ] **Step 4: Migrate the remaining write setups**

Replace the indicated reservation calls with `startFixtureWork(actor, args)` using each existing actor and argument object. Preserve the reservation return value wherever observed.

| Test file under `convex/` | Calls to migrate                                                       | Calls to keep explicit                                                          |
| ------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `activities.test.ts`      | All six, including the later turn at 497                               | Keep the original batch retry assertions                                        |
| `coach.test.ts`           | 1770, 2078, 2095, 2129, 2148, 2164, 2255, 2562, 2674, 2731, 2796, 2841 | 1900 reads reminders. Task 2 handles 1580 and 2777                              |
| `proposals.test.ts`       | 245, 732, 756, 949, 1045, 1112, 1408, 1474                             | Leave validation, recovery and legacy probes direct. Task 2 handles 399 and 406 |
| `records.test.ts`         | 158                                                                    | Consent probes at 93, 133, 147                                                  |
| `reflections.test.ts`     | All three                                                              | Keep reflection assertions intact                                               |
| `reminders.test.ts`       | 69, 466                                                                | 422 tests an older turn losing access                                           |
| `weekly.test.ts`          | 113, 511                                                               | 653 only reads progress                                                         |

- [ ] **Step 5: Run tests to verify they pass**

Run `npm test -- convex/` and `npm run typecheck`. Expect all Convex tests to pass, including F1 and the existing failed and completed duplicate cases, with zero type errors.

- [ ] **Step 6: Commit**

```bash
git add convex/test.setup.ts convex/{activities,coach,proposals,records,reflections,reminders,weekly}.test.ts
git commit -m "Exercise real coaching turn grants in write fixtures"
```

### Task 2: Make read-only reservation unconditional

**Files:**

- Modify: `convex/coachTurns.ts`, `convex/coach.ts`, `convex/test.setup.ts`
- Test: `convex/proposals.test.ts`, `convex/coach.test.ts`

**Interfaces:**

- Consumes: Task 1's `startFixtureWork` for the prior turn and the existing `grantWork(turn: Turn): Promise<null>` mutation for the transition under test.
- Produces: `reserve(args: Turn & { consentVersion: number, sequence: number, reviewSnapshotId?: string }): Promise<FunctionReturnType<typeof internal.coachTurns.reserve>>` with its current validated response union. The fixture now takes `FunctionArgs<typeof internal.coachTurns.reserve>` directly. Public actions and stored rows retain their existing shapes.

- [ ] **Step 1: Pin proposal retirement to a single grant**

Extend `renewal keeps an offer until the next authorized turn in its conversation` in `convex/proposals.test.ts` (F2). After the other conversation's reservation, call `await alice.mutation(internal.coachTurns.grantWork, { ...turn, turnId: fresh.turnId, conversationId: "other" })` to exercise isolation. Replace the final reservation and retirement assertion with this sequence after the existing check of the prior proposal.

```ts
const next = { ...turn, turnId: fresh.turnId };
const preview = () => alice.query(api.records.previewDeletion, { recordId });
const before = await preview();
await alice.mutation(internal.coachTurns.reserve, fresh);
expect(await preview()).toEqual(before);
await expect(alice.query(api.coachTurns.receipt, turn)).resolves.toMatchObject({
  proposal,
});
await expect(offer(link, next.turnId)).rejects.toThrow("STALE_TURN");
await expect(
  alice.mutation(internal.coachTurns.grantWork, next),
).resolves.toBeNull();
expect((await preview()).revision).toBe(before.revision + 1);
await expect(
  alice.mutation(internal.coachTurns.reserve, fresh),
).resolves.toEqual({ state: "running", result: { receipts: [] } });
await expect(respond(proposal)).resolves.toMatchObject({ state: "retired" });
await expect(
  alice.mutation(internal.coachTurns.grantWork, next),
).rejects.toThrow("TURN_CLOSED");
expect((await preview()).revision).toBe(before.revision + 1);
```

- [ ] **Step 2: Pin both refused grants to a usable prior draft**

In `convex/coach.test.ts`, use its `setup`, `walk` and automatic environment cleanup (F3, F4).

```ts
test.each(["STALE_TURN", "CONSENT_REQUIRED"])(
  "a refused grant preserves the earlier draft (%s)",
  async (reason) => {
    const { alice, turn } = await setup();
    await startFixtureWork(alice, { ...turn, sequence: 1, consentVersion: 1 });
    await alice.mutation(internal.coachTurns.finish, {
      ...turn,
      failed: false,
      draftOffered: true,
    });
    const next = { ...turn, turnId: "second" };
    await alice.mutation(internal.coachTurns.reserve, {
      ...next,
      sequence: 2,
      consentVersion: 1,
    });
    if (reason === "STALE_TURN") {
      await alice.mutation(internal.coachTurns.reserve, {
        ...turn,
        turnId: "third",
        sequence: 3,
        consentVersion: 1,
      });
    } else {
      vi.stubEnv("COACH_MODEL", "changed-model");
    }
    await expect(
      alice.mutation(internal.coachTurns.grantWork, next),
    ).rejects.toThrow(reason);
    await expect(
      alice.mutation(api.coachTurns.confirmActivities, {
        ...turn,
        activities: [walk],
      }),
    ).resolves.toEqual([{ activityId: expect.any(String), status: "saved" }]);
  },
);
```

- [ ] **Step 3: Pin the lifetime of a continued read**

In `continuations bind the indexed reads and retry only unfinished reads in an attempt` (F5), keep the direct second reservation and replace its final assertions with the following. Reuse the existing `args`, `resume` and `saved`.

```ts
await expect(
  alice.query(internal.coachTurns.continuationAccess, args),
).resolves.toMatchObject({ sequence: 1 });
await alice.mutation(internal.coachTurns.grantWork, {
  ...turn,
  turnId: "next",
});
await expect(resume()).rejects.toThrow("STALE_TURN");
expect((await alice.query(api.coachTurns.receipt, turn))?.receipts).toEqual(
  saved,
);
```

- [ ] **Step 4: Run tests to verify they fail**

Run `npm test -- convex/coach.test.ts convex/proposals.test.ts -t 'renewal keeps|a refused grant|continuations bind'`. Expect premature retirement, stale draft saves and lost continuation access. The current shortcut can also reject an explicit grant with `TURN_CLOSED`.

- [ ] **Step 5: Remove the shortcut from reservation and its callers**

In `convex/coachTurns.ts`, remove the `readOnly` argument and destructuring, remove retirement from `reserve` and insert fresh rows with `current: false`, `readOnly: true`. Keep the review lookup for acknowledged weekly check-in responses, the existing duplicate branch, date clarification and prompt pinning. Keep `grantWork` as the sole transaction that retires the prior review and grants access. Drop the explicit flag from `sendTurn`, `startFixtureWork` and F1 and simplify the fixture type. Keep the optional stored field in `convex/schema.ts` for older and already granted turns.

- [ ] **Step 6: Align existing race and recovery tests**

In `convex/coach.test.ts`, rename the test at 183 to `a new grant supersedes an unanswered draft and identical later outings stay distinct`. In the race at 1580, after reserving the newer turn explicitly call `await alice.mutation(internal.coachTurns.grantWork, { ...turn, turnId: "newer" })` before releasing the older reply. Keep the `STALE_TURN` and `retired` assertions. Keep the tests at 2076 and 2093 for older completed turns and the direct legacy insertion in `convex/proposals.test.ts`.

- [ ] **Step 7: Run tests to verify they pass**

Repeat Step 4 and expect four passing cases. Run `npm run verify` and expect formatting, lint, tests, type checking and build to exit successfully. Run `git diff --check` and expect no output.

- [ ] **Step 8: Commit**

```bash
git add convex/coachTurns.ts convex/coach.ts convex/test.setup.ts convex/proposals.test.ts convex/coach.test.ts
git commit -m "Reserve every coaching turn read-only until work is granted"
```
