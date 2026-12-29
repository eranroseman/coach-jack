# Coach Jack Architecture Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let people review and save activity reports safely, keep proposed changes current across tabs and verify browser, coaching and release evidence independently.

**Architecture:** Coach prepares an editable batch in the current tab. One authenticated mutation saves it, and a separate read-only action can finish the same coaching turn. Proposal recovery and decisions share a freshness check, while browser verdicts, disposable capture, coaching case coverage and activation recovery each have one owner.

**Tech Stack:** Node.js 24, TypeScript, React 19, Convex, AI SDK, Zod, Vitest, convex-test, happy-dom and Playwright.

**Spec:** [Accepted design in this file](#accepted-design) and [domain language](../../../GLOSSARY.md).

## Global Constraints

- Use Node.js 24 and the existing dependencies. Run commands from the repository root. Stage only the named changes. Use partial staging wherever a file contains unrelated work.
- Before editing Convex, read `node_modules/convex/docs/what-to-use-when.md`, then `node_modules/convex/docs/functions/{mutation-functions,query-functions,actions,validation}.mdx` and `node_modules/convex/docs/database/advanced/occ.mdx`. Keep old documents readable and public access checks intact.
- Use fictional accounts and disposable records for development and evaluation. Keep coaching data, captured model requests and replies, credentials and browser session files out of Git and review artifacts. Store sensitive manual captures only in ignored `.local/`.
- Edit engineering instructions only under [App behavior](../../../prompts/coach-system.md#app-behavior). Keep the coaching guidance, active-record checks, explicit record consent and chat consent boundaries intact.
- Preserve `retries: 0` in both Playwright configurations. Keep hosted browser evidence at version 1. Version the coaching case contract separately.
- The test commands below are local unless explicitly marked hosted. Release tests use an in-memory operator. Production publication, rollback, migrations and consent changes are outside this plan.

## Review Focus

1. A save response disappears after commit, then another tab removes one entry. Retry recovers the original IDs and removal without recreating data.
2. The second entry’s match changes while the first entry is valid. The whole draft survives and no partial activity, link or reminder change escapes.
3. Consent changes after review or between model requests. An active record still accepts the save, and no earlier message gets replayed on renewal.
4. A refusal is restored without a week version bump while an answer is in flight. Every observer loses the decision buttons and the late acceptance preserves the refusal.
5. A case stops early or a required title appears twice. The runner and evidence reader reject incomplete turn counts and duplicate tests. Private capture also catches a missing continuation.

---

## Accepted design

The six changes below incorporate all 18 decisions. The numbers in parentheses identify the decisions. Task-level names, types and sequencing are proposed implementation choices.

[Issue #8](https://github.com/eranroseman/coach-jack/issues/8) tracks reviewed logging and hosted coaching acceptance. [Issue #11](https://github.com/eranroseman/coach-jack/issues/11) tracks release qualification, including the disposable recovery rehearsal. Tasks 6–7 cover the five coaching capture rewrites in [issue #12](https://github.com/eranroseman/coach-jack/issues/12). That issue also tracks the remaining sign-in and configuration rewrites and an exhaustive tool disclosure policy.

| Area                                       | Behavior that must hold                                                                                                                                                                                                          | Verification                                                          |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Reviewed activity logging (1, 8–10, 15–16) | One editable batch shows each activity, resolved local date, reported duration and proposed ordinary attempt. Remove entries or matches before **Save activity**. Save all remaining entries together. No inference can log one. | [Save transaction](#reviewed-save), [draft and chat](#draft-and-chat) |
| Browser case verdicts (3)                  | Each required title identifies exactly one test. Its final attempt decides the result. A passing retry counts once and retries are reported separately.                                                                          | [Browser verdicts](#browser-verdicts)                                 |
| Proposal freshness (4, 12)                 | Every supported plan or goal proposal uses the same current facts at offer, recovery and decision. A stale card stays visible with an explanation and no actions. No new proposal kinds are introduced.                          | [Proposal freshness](#proposal-freshness)                             |
| Disposable evidence (5)                    | Production evidence hooks are inert. Only the disposable build registers fixtures, records private evidence, exposes it for checking and purges it.                                                                              | [Disposable evidence](#disposable-evidence)                           |
| Coaching case completeness (6, 13)         | An independent catalog declares required turns. The private exchange determines the branch. Redacted evidence carries only its identifier alongside the existing safe verdict fields.                                            | [Case completeness](#case-completeness)                               |
| Prompt promotion (7)                       | Prompt promotion owns activation history, reuse, publication and recovery. Release keeps the lock, sequencing, fresh evidence, final readback and receipt.                                                                       | [Prompt promotion](#prompt-promotion)                                 |

**Draft lifetime.** Keep unsaved details in this tab. Reload clears them. Warn before sending another message, and retire the draft when that conversation reserves the next turn. Sign-out, lost access and deletion clear it. An uncertain submission stays locked for an identical retry. After reload, check Week. An unavailable match leaves every row editable. Explain which match changed and require an explicit correction or unlink. Fallback and substitution credit always need separate confirmation.

**One coaching turn (2, 11, 17–18).** If progress, plan credit or a check-in was also requested, automatically read the fresh record after the save. Keep one human message, one pinned prompt revision and one turn, with separate execution phases. Retry only the read if it fails. A change to chat consent pauses inference independently of saving. Renewal starts with fresh context. All additional writes require fresh authorization.

**Test replacement (14).** Establish coverage through the real caller first. Delete only simulations duplicating that behavior. Keep distinct negative, privacy, rollback, replay and independent verification checks. The test names below identify where each replacement belongs.

## File map and order

| Tasks        | Responsibility and files (paths relative to the repository)                                                                                                                                                                                                                           |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1            | `convex/{schema,coachTurns,activities,domain/outcomes}.ts` bind a reviewed submission to the current turn and share the existing activity write.                                                                                                                                      |
| 2–3          | `convex/proposals.ts` owns freshness. `web/ProposalCard.tsx`, `e2e/fixtures/record.ts`, `e2e/pilot.spec.ts` and `scripts/prompt-record-cases.mts` render and observe it.                                                                                                              |
| 4–5          | `scripts/{hosted-acceptance-report,hosted-release-evidence,local-acceptance}.mts` and `scripts/run-hosted-acceptance.mjs` reduce Playwright results and check the committed inventory.                                                                                                |
| 6–7          | New `convex/coachEvidence{Types,Tables}.ts` and existing `convex/coachToolEvidence.ts` define the production boundary. New `scripts/hosted-acceptance/convex/acceptance{ToolEvidence,Tables}.ts`, the existing disposable adapter, projection and staging runner own private capture. |
| 8–9          | `convex/{coach,coachTurns,turnAccess,coachingFacts}.ts`, `prompts/coach-system.md` and the staged `acceptanceEvidence.ts` prepare the draft and authorize the separate read.                                                                                                          |
| 10–11        | `web/{Coach.tsx,Coach.css,useConversation.ts}` and new `web/ActivityLogDraft.tsx` own review and recovery. Both browser suites, `scripts/prompt-browser.mts`, `scripts/prompt-evals.mts` and disposable projection check the click and continuation.                                  |
| 12–13        | New `scripts/prompt-case-coverage.mts` declares the catalog. `scripts/{prompt-evals,prompt-conduct-review,verify-prompt-evidence}.mts` enforce it privately and after redaction.                                                                                                      |
| 14–15        | `scripts/promote-prompt.mts` validates activation history. `scripts/promote-release.mts` supplies the operator and owns the verified release.                                                                                                                                         |
| Across tasks | Tests sit beside the affected modules except the hosted runner tests in `web/`. Update `docs/architecture.md`, `docs/evals.md` and `docs/coach-jack-pilot.md` with the behavior they describe. Exact paths and commit boundaries follow.                                              |

Start with the transaction. Tasks 2–3, 4–5 and 14–15 can be developed independently. Integrate 4–5 before Tasks 6–7 touch the same runner. Complete 1 and 6–7 before 8–11, and use the final browser scenarios for 12–13. Carry the proposal changes forward when editing shared tests. Ship the integrated app, prompt and verification changes together through the existing mixed-release path. Intermediate commits are review points.

## Reviewed save

### Task 1: Save exactly one reviewed batch per turn

**Files:**

- Modify: `convex/schema.ts`, `convex/coachTurns.ts`, `convex/activities.ts`, `convex/domain/outcomes.ts`.
- Test: `convex/activities.test.ts`.

**Interfaces:**

- Consumes: `findTurn(ctx: QueryCtx, turn: Turn): Promise<Doc<"coachTurns"> | null>`, `requireActiveRecord(ctx, recordId, "STALE_RECORD")`, `normalizeActivity(activity: ActivityDraft): ActivityDraft` and `saveCompleted(ctx, recordId, submissionId, activity, plannedId, options): Promise<ActivityReceipt>`.
- Produces: `ReviewedItem = ActivityDraft & { match?: { plannedId: PlannedId, version: number } }` and `ReviewBatch = Turn & { activities: ReviewedItem[] }`. Export types from `convex/coachTurns.ts` and validate on the server. `api.coachTurns.confirmActivities(args: ReviewBatch): Promise<ActivityReceipt[]>` uses the originating turn as the submission key. `internal.coachTurns.finish` accepts optional `draftOffered: true` and keeps its return type.

- [ ] **Step 1: Write the transaction tests**

Use the existing `activity`, `seedWeek45` and `newPilot` fixtures in `convex/activities.test.ts`.

```ts
test("reviewed batch conflicts roll back and retries recover removed entries", async () => {
  const { t, alice, bob } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const { fridayId } = await seedWeek45(t, recordId);
  const turn = { recordId, conversationId: "tab", turnId: "one" };
  await alice.mutation(internal.coachTurns.reserve, {
    ...turn,
    consentVersion: 1,
    sequence: 1,
  });
  const batch = { ...turn, activities: [activity, activity] };
  const save = api.coachTurns.confirmActivities;
  await expect(alice.mutation(save, batch)).rejects.toThrow("TURN_CLOSED");
  await alice.mutation(internal.coachTurns.finish, {
    ...turn,
    failed: false,
    draftOffered: true,
  });
  await expect(bob.mutation(save, batch)).rejects.toThrow("STALE_RECORD");
  const preview = () => alice.query(api.records.previewDeletion, { recordId });
  const before = await preview();
  const match = { plannedId: fridayId, version: 1 };
  for (const item of [
    { ...activity, match: { ...match, version: 2 } },
    { ...activity, type: "Indoor walk", match },
    { ...activity, type: "Dance", match },
    { ...activity, date: "2026-12-13", match },
  ]) {
    await expect(
      alice.mutation(save, { ...turn, activities: [activity, item] }),
    ).rejects.toMatchObject({ data: { code: "MATCH_CHANGED", index: 1 } });
    expect(await preview()).toEqual(before);
    expect((await alice.query(api.coachTurns.receipt, turn))?.receipts).toEqual(
      [],
    );
  }
  await expect(
    alice.mutation(save, {
      ...turn,
      activities: [
        { ...activity, match },
        { ...activity, match },
      ],
    }),
  ).rejects.toMatchObject({ data: { code: "MATCH_CHANGED", index: 1 } });
  expect(await preview()).toEqual(before);
  const saved = await alice.mutation(save, batch);
  expect(new Set(saved.map((r) => r.activityId)).size).toBe(2);
  expect(await alice.mutation(save, batch)).toEqual(saved);
  await alice.mutation(internal.coachTurns.reserve, {
    ...turn,
    turnId: "two",
    consentVersion: 1,
    sequence: 2,
  });
  expect(await alice.mutation(save, batch)).toEqual(saved);
  for (const activities of [
    [activity],
    [activity, { ...activity, minutes: 10 }],
  ]) {
    await expect(alice.mutation(save, { ...turn, activities })).rejects.toThrow(
      "SUBMISSION_MISMATCH",
    );
  }
  await alice.mutation(api.activities.remove, {
    recordId,
    activityId: saved[0].activityId,
    expectedVersion: 1,
  });
  const after = await preview();
  expect(await alice.mutation(save, batch)).toEqual([
    { ...saved[0], status: "removed" },
    saved[1],
  ]);
  expect(await preview()).toEqual(after);
});
```

- [ ] **Step 2: Verify red**

Run `npm test -- convex/activities.test.ts -t "reviewed batch"`. Expect the missing mutation to fail.

- [ ] **Step 3: Make the completed turn eligible**

Add optional `draftOffered: v.optional(v.literal(true))` to `coachTurns`. Only `finish` on a successful, uninterrupted, proposal-free turn can set it. Keep the draft fields out of storage and the receipt query. Never infer eligibility for legacy rows. Call `requireActiveRecord(ctx, turn.recordId, "STALE_RECORD")` before lookup. Require a completed eligible turn. Require `current` for any first save, so a competing reservation either follows the full commit or prevents every write with `STALE_TURN`. Use `TURN_CLOSED` for an ineligible state. Chat consent is checked separately for inference.

- [ ] **Step 4: Check the entire batch inside the mutation**

Raise `EMPTY_REPORT` on an empty array. Normalize each item. Export `sameActivityType(a: string, b: string): boolean` from `convex/domain/outcomes.ts` using its existing comparison and reuse it in `assessOutcome`. Factor `checkMatches(ctx: QueryCtx, recordId: RecordId, items: ReviewedItem[]): Promise<void>` in `convex/coachTurns.ts`. Check unique match IDs, owner, exact version, active state, free link, effective ISO week and ordinary type before any write. Throw `new ConvexError({ code: "MATCH_CHANGED", index })` at the first conflict, including foreign and missing rows. Keep partial minutes and unknown duration valid.

- [ ] **Step 5: Reuse the activity transaction and replay protection**

Extend the options of `saveCompleted` in `convex/activities.ts`. Call it in order with `recompute: false`, `requirePlannedMatch: !!match` and an optional `reviewedVersion?: number` included in the existing receipt digest only for a reviewed match. Reserve `review:<coachTurns._id>:<index>` for server-generated item keys and reject that prefix in direct `activities.log`. Persist `activityIds` once and recompute reminders once for a linked batch. Preserve per-entry revisions, week updates and labels. For an already committed batch, verify the same length and ordered item keys, normalized fields and match metadata via the existing receipt path before any current-plan checks. Call `recover` first so a missing receipt fails before insertion. A removed receipt stays terminal with its digest erased. Preserve direct Week behavior.

- [ ] **Step 6: Verify green**

Run `npm test -- convex/activities.test.ts convex/coach.test.ts && npm run typecheck`. Expect pass, including the original direct form, removal and rollback cases.

- [ ] **Step 7: Commit**

```bash
git add convex/{schema,coachTurns,activities,domain/outcomes,activities.test}.ts
git commit -m "Commit reviewed activity batches atomically on the originating turn"
```

## Proposal freshness

### Task 2: Derive freshness and recheck it in the decision transaction

**Files:**

- Modify: `convex/proposals.ts` owns review, freshness and application.
- Test: `convex/proposals.test.ts` exercises real offers, turn recovery, restored refusals and competing writes.

**Interfaces:**

- Consumes: `currentDecline(ctx: QueryCtx, recordId: RecordId, pair: SubstitutionPair): Promise<Doc<"declinedSubstitutions"> | null>` and `weekVersion(ctx: QueryCtx, recordId: RecordId, week: IsoWeek): Promise<Doc<"weekVersions"> | null>`.
- Produces: `pendingProposal(ctx: QueryCtx, turn: Doc<"coachTurns">): Promise<ProposalView | undefined>` keeps returning a card for a stored pending proposal. A stale view has `state: "stale"`, `context: []` and no `review`. The existing `respond` mutation returns `Promise<ProposalReceipt>`.

- [ ] **Step 1: Extend three existing tests through the caller interface**

In `backfill preserves the first intact decline and stales ordinary cards`, finish the ordinary turn before the first real backfill. Keep the migration assertions. Replace the final acceptance assertion with the second block. The old card represents a click sent before the other tab’s change arrived.

```ts
const current = { ...turn, turnId: "ordinary" };
await alice.mutation(internal.coachTurns.finish, { ...current, failed: false });
const read = async () =>
  (await alice.query(api.coachTurns.receipt, current))?.proposal;
expect((await read())?.state).toBe("pending");
```

```ts
const restored = await refusals();
const snapshot = await preview();
const stale = { id: ordinary.id, state: "stale", context: [] };
expect(await read()).toMatchObject(stale);
expect((await read())?.review).toBeUndefined();
expect(await advance("ordinary")).toMatchObject({
  result: { proposal: stale },
});
expect(await preview()).toEqual(snapshot);
const decision = await respond(ordinary);
expect(decision).toEqual({ proposalId: ordinary.id, state: "stale" });
expect(await respond(ordinary)).toEqual(decision);
expect(await refusals()).toEqual(restored);
expect(await version()).toBe(beforeVersion);
expect(await preview()).toEqual({
  ...snapshot,
  revision: snapshot.revision + 1,
});
```

In `reconsideration checks the refusal again when review versions still match`, destructure `alice` and `fresh` from `setupReconsideration()`. After replacing the refusal and before responding, exercise failed-turn recovery. Keep the rejection and unchanged totals assertions.

```ts
await alice.mutation(internal.coachTurns.finish, { ...fresh, failed: true });
expect(
  (await alice.query(api.coachTurns.receipt, fresh))?.proposal,
).toMatchObject({ id: card.id, state: "stale", context: [] });
```

In `proposal review derives current activity details without storing copies`, bracket the receipt read after removal with the preview check. Keep the existing privacy and schema assertions.

```ts
const preview = () => alice.query(api.records.previewDeletion, { recordId });
const snapshot = await preview();
const receipt = await alice.query(api.coachTurns.receipt, turn);
expect(receipt?.proposal).toMatchObject({ state: "stale", context: [] });
expect(receipt?.proposal?.review).toBeUndefined();
expect(await preview()).toEqual(snapshot);
```

- [ ] **Step 2: Verify red**

Run `npm test -- convex/proposals.test.ts`. Expect the three new recovery checks to receive `pending` where `stale` was expected.

- [ ] **Step 3: Share the read path in `convex/proposals.ts`**

Change the signature to `prepare(ctx: QueryCtx, recordId: RecordId, change: PlanChange): Promise<Prepared>`. Define `Prepared` as `{ change: PlanChange; review: ProposalReviewLine[]; weeks: Set<string>; apply: (write: MutationCtx) => Promise<{ weeklyPlans?: number; plannedActivities?: number }> }`. Pass the write context only when applying. Retain the existing change validation, fallback normalization and exact reconsideration check.

Add private `assess(ctx: QueryCtx, recordId: RecordId, change: PlanChange, versions?: Proposal["versions"]): Promise<Prepared | "refused" | "changed">`. Check an ordinary substitution’s exact refusal first. Compare every supplied week version, treating a missing row as zero. Then call `prepare` once. For stored proposals, map a missing or replaced refusal, missing activity, unavailable plan, changed link or incompatible outcome to `"changed"`. Propagate unexpected errors. A new offer omits versions and keeps its existing rejection codes, including `SUBSTITUTION_DECLINED` and `STALE_SUBSTITUTION_DECLINE`.

- [ ] **Step 4: Route offer, recovery and decision through that assessment**

Use `assess` for new offers. Preserve one offer per running turn and duplicate matching. Keep retirement based on the stored pending status even for stale views. Replace the duplicate activity lookups in `view(ctx: QueryCtx, proposal: Proposal): Promise<ProposalView>` with the stored assessment for pending rows. Reuse `reviewFields` for fresh details. Return the derived stale view on either stale result. Never persist the view or close on read. Keep closed outcomes and supersession intact.

In `respond`, preserve active record ownership, closed-result replay, current-turn retirement and reviewed-kind checks. Reassess the stored change inside that mutation before deciding. A stale acceptance or already-refused ordinary substitution closes stale. Other outdated declines close declined without remembering a refusal. Keep fresh decline handling, competing-card invalidation, and the existing single close and revision update. Only a fresh acceptance calls `apply(ctx)` and refreshes reminders. Keep week bumps for accepted changes and explicit refusals.

- [ ] **Step 5: Verify green and remove only duplicate coverage**

Run `npm test -- convex/proposals.test.ts convex/coach.test.ts convex/activities.test.ts`. Expect all tests to pass. Remove `a stored refusal invalidates an ordinary card even with matching versions` only after the real backfill test covers that outcome. Retain the replacement, stale decline, private note, unrelated week, retry, privacy and retirement checks. Rerun the same command and `npm run typecheck`. Both must exit zero.

- [ ] **Step 6: Commit**

```bash
git add -p -- convex/proposals.ts convex/proposals.test.ts
git commit -m "Derive proposal freshness on recovery and recheck decisions atomically"
```

### Task 3: Keep stale cards visible and remove their controls

**Files:**

- Modify: `web/ProposalCard.tsx` handles live updates during an outstanding decision.
- Test: `web/ProposalCard.test.tsx` and `web/Coach.test.tsx` cover delayed decisions and replies.
- Test: `e2e/fixtures/record.ts`, `e2e/pilot.spec.ts` and `scripts/prompt-record-cases.mts` verify multiple observing sessions and revision counts.
- Modify: `docs/evals.md` and `docs/architecture.md` describe the observable flow.

**Interfaces:**

- Consumes: Task 2’s `ProposalView` through the existing receipt subscription and `ProposalReceipt` after a decision. Keep `web/useConversation.ts`’s same-ID subscription precedence and `web/Coach.tsx`’s pending-only warning.
- Produces: `ProposalCard(props: Props): React.JSX.Element` keeps the current props. Both browser suites use `expectStaleProposal(card: Locator): Promise<void>`.

- [ ] **Step 1: Test a live update while saving and a late reply**

Extend `sends only the stored proposal ID and %s decision` in `web/ProposalCard.test.tsx` immediately before resolving the pending response. Keep the existing repeated-click, final focus and independent focus checks.

```tsx
if (decision === "accept") {
  await act(async () =>
    root.render(
      <ProposalCard
        recordId={recordId}
        proposal={{ ...proposal, state: "stale" }}
      />,
    ),
  );
  expect(container.querySelector("button")).toBeNull();
  expect(outcome?.textContent).toBe(
    "The facts changed. Ask Coach Jack for a fresh review.",
  );
  expect(respond).toHaveBeenCalledTimes(1);
}
```

Extend `a proposal removes deleted activity details even when an older action result arrives late` in `web/Coach.test.tsx`. Set the second observation to the stale view. Check these outcomes both after rendering it and after resolving the delayed reply with `oldProposal`. Keep the deleted-detail assertions.

```ts
observed = {
  ...completed,
  proposal: { ...oldProposal, state: "stale", context: [] },
};
await render();
const assertStale = () => {
  expect(container.querySelector(".proposal [role=status]")?.textContent).toBe(
    "The facts changed. Ask Coach Jack for a fresh review.",
  );
  expect(container.querySelector(".proposal button")).toBeNull();
  expect(container.querySelector("#proposal-warning")).toBeNull();
};
assertStale();
await act(async () => pending.resolve({ ...reply, proposal: oldProposal }));
assertStale();
```

- [ ] **Step 2: Verify red**

Run `npm test -- web/ProposalCard.test.tsx web/Coach.test.tsx`. Expect the saving card to retain controls because `busy` overrides the live state. The delayed reply check protects already-correct subscription ordering.

- [ ] **Step 3: Give the live state priority over busy in `web/ProposalCard.tsx`**

In `Card({ recordId, proposal, onDecision }: Props): React.JSX.Element` derive state from `receipt?.state ?? proposal.state`. Keep busy only for pending submission feedback. Preserve focus on the result when the focused action disappears during submission, using the existing focus guard. Do not move focus from another control. Leave the article and status mounted.

- [ ] **Step 4: Replace obsolete clicks with live browser assertions**

Export `expectStaleProposal(card: Locator): Promise<void>` from `e2e/fixtures/record.ts`. Import it from both browser suites. Its assertions are shared by `the same account shares a week across independent browser sessions` and `plan decisions stay consistent across independent sessions`. Replace the old click and status checks for `stale` and `competing` in `e2e/pilot.spec.ts`. Keep the existing independent Week and fresh reconsideration checks.

```ts
await expect(card).toBeVisible();
await expect(card.getByRole("status")).toHaveText(
  "The facts changed. Ask Coach Jack for a fresh review.",
);
await expect(card.getByRole("button")).toHaveCount(0);
```

In `scripts/prompt-record-cases.mts`, remove the stale flag from `decide(s: Scenario, proposal: Locator, action = "Accept"): Promise<State>`. Keep its single revision increment for actual decisions. In `decisions` and `stalePlan`, replace all three stale clicks with these checks in their respective branches.

```ts
// stale-acceptance and reconsideration
await expectStaleProposal(competing);
unchanged(refused, s.facts(), 0);
// reconsideration
await expectStaleProposal(two);
unchanged(declined, s.facts(), 0);
// stale-plan
await expectStaleProposal(older);
unchanged(applied, s.facts(), 0);
```

Use `propose(s: Scenario, message: string, writes: 1 | 2 = 1): Promise<Locator>` and pass `writes` to both `s.send` and `unchanged`. Only the subsequent fresh offer on the original `stalePlan` tab passes `2`. Its new reservation retires the still-pending row and the offer advances the revision again. Preserve the same turn count and the checks for the accepted 18-minute plan and proposed 22-minute revision.

- [ ] **Step 5: Align the documented checks and verify green**

Update the stale acceptance, reconsideration and stale plan cases in `docs/evals.md` to wait for the visible status and absent controls. In `docs/architecture.md`, distinguish a stale view from a stored decision and describe the final transaction check. Run `npm test -- web/ProposalCard.test.tsx web/Coach.test.tsx scripts/prompt-evals.test.mts`, `npm run e2e:pilot -- --list` and `npm run verify`. Expect green tests, both unchanged pilot titles in the listing and a successful build.

- [ ] **Step 6: Commit**

```bash
git add -p -- web/ProposalCard.tsx web/ProposalCard.test.tsx web/Coach.test.tsx e2e/fixtures/record.ts e2e/pilot.spec.ts scripts/prompt-record-cases.mts docs/evals.md docs/architecture.md
git commit -m "Show stale proposals immediately across observing tabs"
```

## Browser verdicts

### Task 4: Share the required case verdict

**Files:**

- Modify: `scripts/hosted-acceptance-report.mts` owns the verdict and Playwright traversal.
- Modify: `scripts/hosted-release-evidence.mts` checks the parsed artifact.
- Test: `scripts/hosted-acceptance-report.test.mts`, `scripts/hosted-release-evidence.test.mts`.

**Interfaces:**

- Consumes: existing `Suite[]` and `HostedCase[]`. Keep `verifyHostedEvidence(input: unknown, expected: Pick<HostedEvidence, "runId" | "runAttempt" | "appCommit" | "sourceCommit" | "fingerprint"> & { requiredCases: readonly string[] }): HostedEvidence`.
- Produces: `requiredCasesPassed(required: readonly string[], results: readonly { id: string, status: string | undefined }[]): boolean` and `assessBrowserCases(suites: Suite[], required: readonly string[]): { passed: boolean, retries: number, lines: string[], cases: HostedCase[] | null }`.

- [ ] **Step 1: Write the failing test**

In the report suite, use one nested suite for the second occurrence. In the evidence suite use its existing `valid`, `expected`, `login` and `week` fixtures.

```ts
test("one final attempt qualifies, two tests with the same title do not", () => {
  const run = (status: string) => ({ status, duration: 3 });
  const spec = (title: string, ...results: ReturnType<typeof run>[]) => ({
    title,
    file: "pilot.spec.ts",
    tests: [{ results }],
  });
  const first = spec("week", run("failed"), run("passed"));
  const report = (specs: (typeof first)[]) =>
    assessBrowserCases([{ specs }], ["week"]);
  expect(report([first, spec("optional", run("passed"))])).toMatchObject({
    passed: true,
    retries: 1,
    cases: [{ id: "week", status: "passed", durationMs: 3 }],
  });
  expect(
    assessBrowserCases(
      [{ specs: [first], suites: [{ specs: [first] }] }],
      ["week"],
    ).passed,
  ).toBe(false);
  expect(
    report([{ ...first, tests: [...first.tests, ...first.tests] }]).passed,
  ).toBe(false);
  expect(report([spec("week", run("passed"), run("skipped"))]).passed).toBe(
    false,
  );
  expect(report([spec("week")]).passed).toBe(false);
  expect(report([spec("optional", run("passed"))]).passed).toBe(false);
});

test("release rechecks the exact inventory independently", () => {
  const extra = { ...week, id: "optional" };
  for (const cases of [
    [login, extra],
    [login, week, extra],
  ]) {
    expect(() => verifyHostedEvidence({ ...valid, cases }, expected)).toThrow(
      /exactly once/,
    );
  }
  for (const requiredCases of [[], ["login", "week", "week"]]) {
    expect(() =>
      verifyHostedEvidence(valid, { ...expected, requiredCases }),
    ).toThrow(/exactly once/);
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run `npm test -- scripts/hosted-acceptance-report.test.mts scripts/hosted-release-evidence.test.mts`

Expect failure on the missing assessment export. Existing strict release checks remain green.

- [ ] **Step 3: Implement the two report functions in `scripts/hosted-acceptance-report.mts`**

Walk nested suites once. For each matching test take `results.at(-1)`, add `Math.max(0, results.length - 1)` retries and keep one result even when missing. Preserve the existing allowlisted final diagnostics, mapping unknown statuses to `missing`. Build only the three version 1 case fields. Return `cases: null` when a final status or finite nonnegative duration is unavailable. Smoke can still judge a known status without timing.

Reject empty, blank or repeated required titles. Consume each required title once on a passing result, rejecting any unmatched result or remaining title. Filter optional tests only at the Playwright input. In `scripts/hosted-release-evidence.mts` replace the local set loop with this predicate over all parsed cases. Preserve schema, identity, timestamps, providers and backfill checks. Keep the existing runner exports working until Task 5.

- [ ] **Step 4: Run test to verify it passes**

Run `npm test -- scripts/hosted-acceptance-report.test.mts scripts/hosted-release-evidence.test.mts`

Expect success for both suites including duplicate, missing, skipped and extra cases.

- [ ] **Step 5: Commit**

```bash
git add scripts/hosted-acceptance-report.mts scripts/hosted-acceptance-report.test.mts scripts/hosted-release-evidence.mts scripts/hosted-release-evidence.test.mts
git commit -m "Share the required browser case verdict with release verification"
```

### Task 5: Use the verdict in both runners and report retries separately

**Files:**

- Modify: `scripts/run-hosted-acceptance.mjs` and `scripts/local-acceptance.mts` consume the assessment.
- Modify: `scripts/hosted-acceptance-report.mts` removes superseded exports.
- Test: `web/hostedAcceptanceRunner.test.ts`, `scripts/hosted-acceptance-report.test.mts`.

**Interfaces:**

- Consumes: Task 4's `assessBrowserCases`.
- Produces: Preserve `browserSmoke(directory: string, env: NodeJS.ProcessEnv, executable?: string, baseline?: readonly string[], options?: { workers?: 1 | 2, collectEvidence?: (cases: HostedCase[], titles: string[]) => void }): Promise<string[]>`. Emit `Required browser retries N` as a separate diagnostic when N is positive.

- [ ] **Step 1: Write the failing test**

Extend `a successful browser process must pass every required case in the candidate` using its temporary executable and directory. Set the fake executable to exit with `exit "${EXIT_CODE:-0}"` after writing the fixture report. Use the same setup and cleanup in the test below. Expose the existing `browserSmoke`, `directory` and `executable` bindings, create `const log = vi.spyOn(console, "log").mockImplementation(() => undefined)` and restore it in `finally`.

```ts
test("hosted retries stay separate from evidence and cannot mask duplicate tests", async () => {
  const manifest = join(directory, "e2e/required-cases.json");
  const save = (titles: string[]) =>
    writeFile(manifest, JSON.stringify(titles));
  const results = [
    { status: "failed", errors: [{ message: "private-sentinel" }] },
    { status: "passed", duration: 7 },
  ];
  const spec = { title: "week", tests: [{ results }] };
  const collectEvidence = vi.fn();
  const check = (specs = [spec], EXIT_CODE = "0") =>
    browserSmoke(
      directory,
      { REPORT: JSON.stringify({ suites: [{ specs }] }), EXIT_CODE },
      executable,
      ["week"],
      { collectEvidence },
    );
  await save(["week"]);
  expect(await check()).toEqual(["passed week 7ms"]);
  expect(collectEvidence).toHaveBeenCalledWith(
    [{ id: "week", status: "passed", durationMs: 7 }],
    ["week"],
  );
  expect(log).toHaveBeenCalledWith("Required browser retries 1");
  expect(JSON.stringify(log.mock.calls)).not.toContain("private-sentinel");
  await expect(check([spec, spec])).rejects.toThrow(/did not pass/);
  await expect(check([spec], "1")).rejects.toThrow(/did not pass/);
  await save(["week", "week"]);
  await expect(check()).rejects.toThrow(/Invalid required/);
  expect(collectEvidence).toHaveBeenCalledTimes(1);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run `npm test -- web/hostedAcceptanceRunner.test.ts -t "hosted retries"`

Expect failure because the retry count is absent.

- [ ] **Step 3: Integrate `assessBrowserCases` in both runners**

Validate each baseline and candidate manifest for nonempty distinct titles before taking the union. Allow the default empty baseline when none was supplied. Preserve the hosted dynamic import so configuration preflight still runs before dependency installation. Use the assessment once per run, keep exit checks, and require a non-null projection before calling `collectEvidence`. Emit the same positive retry count in local smoke, preserving its existing required passing titles. Keep retry counts out of returned lines and artifacts. Preserve one and two worker behavior.

Move the existing redaction assertions to the assessment's `lines` and `cases`. Delete the superseded skipped/absent simulation after Task 4 covers it. Remove `formatPlaywrightReport`, `projectRequiredCases` and `requiredBrowserCasesPassed` exports when unused. Keep both `verifyHostedEvidence` calls in `scripts/promote-release.mts` for candidate and transition and the separate call in `scripts/verify-hosted-candidate.mts` for downloaded artifacts.

- [ ] **Step 4: Run test to verify it passes**

Run `npm test -- web/hostedAcceptanceRunner.test.ts scripts/hosted-acceptance-report.test.mts scripts/local-acceptance.test.mts scripts/hosted-release-evidence.test.mts scripts/promote-release.test.mts scripts/verify-hosted-candidate.test.mts` then `npm run verify` and `npm run acceptance:local`.

Expect success across all suites, a successful build and both required local cases passing in Chromium.

- [ ] **Step 5: Commit**

Stage only this task's hunks in the runner test. Preserve unrelated workflow edits.

```bash
git add scripts/run-hosted-acceptance.mjs scripts/local-acceptance.mts scripts/hosted-acceptance-report.mts scripts/hosted-acceptance-report.test.mts
git add -p web/hostedAcceptanceRunner.test.ts
git commit -m "Use final browser results and report retries outside release evidence"
```

## Disposable evidence

### Task 6: Install disposable evidence without rewriting coaching code

**Files:**

- Create: `convex/coachEvidenceTypes.ts` for the adapter contract and `convex/coachEvidenceTables.ts` for the empty production table set.
- Modify: `convex/coachToolEvidence.ts`, `convex/coachTurns.ts`, `convex/coach.ts`, `convex/schema.ts` for the production adapter and observation points.
- Create: `scripts/hosted-acceptance/convex/acceptanceToolEvidence.ts`, `scripts/hosted-acceptance/convex/acceptanceTables.ts` for private capture and storage.
- Modify: `scripts/hosted-acceptance/convex/coachToolEvidence.ts` and `scripts/run-hosted-acceptance.mjs` for ordinary tool reporting and staging.
- Test: `convex/coach.test.ts`, `scripts/prompt-evals.test.mts`, `scripts/hosted-acceptance/convex/acceptanceEvidence.test.ts`.

**Interfaces:**

- Consumes: `Turn` from `convex/turnAccess.ts`, the existing `expectTurn(ctx: MutationCtx, id: Id<"users">, turn: Turn, revisionId?: Id<"coachPromptRevisions">): Promise<void>` and `internal.acceptanceEvidence.capture`.
- Produces: `stagePromptCapture(directory: string): Promise<void>`, `evidenceTables(fields: typeof import("./schema").turnFields)` with the concrete table keys inferred from each build, and `coachToolEvidence: CoachEvidence` with the following contract.

```ts
export type EvidencePhase = "initial" | "continuation";
export type CoachEvidence = {
  onTurn?(
    sequence: number,
    steps: readonly Pick<StepResult<ToolSet>, "toolCalls" | "toolResults">[],
    toolNames: readonly string[],
  ): void;
  onReserve?(
    ctx: MutationCtx,
    accountId: Id<"users">,
    turn: Turn,
    revisionId?: Id<"coachPromptRevisions">,
  ): Promise<void>;
  captureOptions?(
    ctx: ActionCtx,
    turn: Turn,
    phase?: EvidencePhase,
  ): {
    include: { responseBody: true };
    onStepEnd(step: GenerateTextStepEndEvent): Promise<void>;
  };
};
```

- [ ] **Step 1: Write the failing test**

In `convex/coach.test.ts` import the default `schema` from `./schema` and use the existing `setup` and `script` fixtures. In `acceptance instrumentation is private and leaves the source intact`, change `stopWhen:` to `stopWhen :` in the temporary copy. Import `writeFile` from `node:fs/promises`. After the edit, fill `before: Map<string, Buffer>` with full temporary file paths and bytes of `convex/coach.ts`, `convex/coachTurns.ts` and `convex/schema.ts`. Keep the staged Vitest run, real SDK projection test and source integrity check. In the staged suite use the existing two-response fetch fixture, replacing the second response with HTTP 400. Reuse its registered Alice and `args` setup in the interruption test, destructuring `initialRevision` from `newPilot()` as well.

```ts
test("production turns emit no evidence and install no private tables", async () => {
  const { send } = await setup();
  script("done");
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    expect((await send()).text).toBe("done");
    expect(log).not.toHaveBeenCalled();
    expect(
      Object.keys(schema.tables).filter((name) =>
        name.startsWith("acceptance"),
      ),
    ).toEqual([]);
  } finally {
    log.mockRestore();
  }
});

// In the staging test, immediately after stagePromptCapture(directory)
for (const [file, original] of before) {
  expect(await readFile(file)).toEqual(original);
}

test("an interrupted coaching turn keeps one partial capture until purge", async () => {
  const request = { ...args, recordId: aliceRecord };
  expect(await alice.action(api.coach.sendTurn, request)).toMatchObject({
    failed: true,
  });
  await alice.action(api.coach.sendTurn, request);
  const read = () => t.query(evidence.read, { accountId: aliceId });
  expect(await read()).toMatchObject([
    {
      recordId: aliceRecord,
      conversationId: args.conversationId,
      turnId: args.turnId,
      revisionId: initialRevision!.revisionId,
      steps: [{ ordinal: 1, finish: "tool-calls" }],
    },
  ]);
  expect(await t.mutation(evidence.purge, {})).toBe(true);
  expect(await read()).toEqual([]);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run `npm test -- convex/coach.test.ts scripts/prompt-evals.test.mts`

Expect failure during staging on the formatting change. Production silence remains green.

- [ ] **Step 3: Implement the adapter and staging in the files above**

Keep `coachToolEvidence` empty in production and spread `...evidenceTables(turnFields)` into `defineSchema`. Return `{}` in production. Move the two existing indexed table definitions to the disposable implementation, passing the fields into the function to avoid a schema import cycle. Await `onReserve?.(ctx, record.accountId, turn, prompt?.revisionId)` immediately before inserting a new turn in the reservation transaction, after replay checks. Spread `...coachToolEvidence.captureOptions?.(ctx, turn)` into the coaching call to `generateText`. Preserve `onTurn` and the six-step limit.

Keep the candidate's ordinary disposable `onTurn` adapter, typed as `CoachEvidence`. Exclude all private evidence files from the ordinary overlay copy. For private runs only, save the staged `coachToolEvidence.ts` as `pilotToolEvidence.ts`. Copy the trusted runner's `acceptanceToolEvidence.ts` and `acceptanceTables.ts` over `coachToolEvidence.ts` and `coachEvidenceTables.ts`, alongside the existing trusted evidence, test and projection files. Compose the saved `onTurn` with `onReserve: expectTurn` and await the internal capture mutation for each projected SDK step. Keep the existing fixture, running turn and revision checks. Remove all five source replacements from `stagePromptCapture`. Preserve unrelated sign-in staging and cleanup.

- [ ] **Step 4: Run test to verify it passes**

Run `npm test -- convex/coach.test.ts scripts/prompt-evals.test.mts web/hostedAcceptanceRunner.test.ts` then `npm run typecheck` and `npm run verify:acceptance`.

Expect success for the production turn and staged SDK tests, including unregistered accounts, unchanged replies, redaction and purge. The temporary anonymous build must typecheck. Keep the existing independent candidate overlay and tool-order privacy tests.

- [ ] **Step 5: Commit**

```bash
git add convex/coachEvidenceTypes.ts convex/coachEvidenceTables.ts convex/coachToolEvidence.ts convex/coachTurns.ts convex/coach.ts convex/schema.ts convex/coach.test.ts
git add scripts/run-hosted-acceptance.mjs scripts/prompt-evals.test.mts scripts/hosted-acceptance/convex/{acceptanceToolEvidence,acceptanceTables,coachToolEvidence,acceptanceEvidence.test}.ts
git commit -m "Capture coaching evidence through the disposable adapter"
```

### Task 7: Correlate both phases under one coaching turn

**Files:**

- Modify: `scripts/hosted-acceptance/convex/acceptanceProjection.ts`, `scripts/hosted-acceptance/convex/acceptanceToolEvidence.ts` label each step.
- Modify: `scripts/prompt-evals.mts` verifies phase order and completeness.
- Test: `scripts/prompt-evals.test.mts`.

**Interfaces:**

- Consumes: the preceding task's `captureOptions`. Preserve the existing `CapturedTurn.steps: ProjectedStep[]` and record, conversation and turn key.
- Produces: `projectStep(step: Step, phase?: "initial" | "continuation"): ProjectedStep` with `phase?: "initial" | "continuation"`, and `validateCapture(rows: CapturedTurn[], revisionId: string): boolean`.

- [ ] **Step 1: Write the failing test**

Use the file's existing synthetic terminal `step` and add the following to its capture tests.

```ts
test("one coaching turn can contain two complete phases with distinct response IDs", () => {
  const initial = projectStep(step);
  const next = projectStep(
    { ...step, response: { id: "next", body: { id: "next" } } },
    "continuation",
  );
  const valid = (...steps: (typeof initial)[]) =>
    validateCapture(
      [
        {
          accountId: "alice",
          recordId: "record",
          conversationId: "tab",
          turnId: "one",
          revisionId: "revision",
          steps,
        },
      ],
      "revision",
    );
  expect(initial.phase).toBe("initial");
  expect(valid(initial, next)).toBe(true);
  expect(valid({ ...initial, phase: undefined })).toBe(true);
  expect(valid(next)).toBe(false);
  expect(valid(initial, { ...next, ordinal: 2 })).toBe(false);
  expect(valid(initial, { ...next, responseId: initial.responseId })).toBe(
    false,
  );
  expect(valid(initial, next, { ...initial, responseId: "late" })).toBe(false);
  expect(
    valid({
      ...initial,
      finish: "tool-calls",
      tools: [{ name: "readWeek", code: "ok", dates: [] }],
    }),
  ).toBe(false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run `npm test -- scripts/prompt-evals.test.mts -t "two complete phases"`

Expect failure because the projection lacks a phase and a second ordinal 1 currently fails validation.

- [ ] **Step 3: Label projected steps and validate each contiguous phase**

Add the optional literal union to `projectedStep`. Default both projection and decoding to `initial`. Forward the adapter's phase into `projectStep`. Validate an initial sequence and at most one following continuation sequence, each starting at 1 and ending with its own terminal stop. Keep revision, turn uniqueness and response ID checks across the entire capture. Block missing or incomplete steps before reviewer or provider calls. Preserve the existing single-phase deterministic checks until the read-only continuation is wired. Keep all response IDs available to provider verification and leave redacted release evidence unchanged.

- [ ] **Step 4: Run test to verify it passes**

Run `npm test -- scripts/prompt-evals.test.mts scripts/verify-prompt-evidence.test.mts` then `npm run verify` and `npm run verify:acceptance`.

Expect success for one and two phases, rejection of incomplete or ambiguous captures, and clean production and staged builds.

- [ ] **Step 5: Commit**

```bash
git add scripts/hosted-acceptance/convex/{acceptanceProjection,acceptanceToolEvidence}.ts scripts/prompt-evals.mts scripts/prompt-evals.test.mts
git commit -m "Verify phase-local step order within one coaching turn"
```

## Draft and chat

### Task 8: Finish an outstanding read without reopening a turn

**Files:**

- Modify: `convex/coach.ts`, `convex/coachTurns.ts`, `convex/turnAccess.ts`, `convex/coachingFacts.ts`, `convex/schema.ts`, `scripts/hosted-acceptance/convex/acceptanceEvidence.ts`.
- Test: `convex/coach.test.ts`, `scripts/hosted-acceptance/convex/acceptanceEvidence.test.ts`.

**Interfaces:**

- Consumes: Task 1's `confirmActivities`, Task 6's `captureOptions`, `gatewayOptions` and the original turn's `promptRevisionId` and `consentVersion`.
- Produces: in `convex/coachTurns.ts`, `PendingRead = { name: "readWeek" | "readReview", args: { week: string } } | { name: "readProgress", args: { start: string, end: string, includePlanAdherence?: boolean } }`. `Continuation = Turn & { reads: PendingRead[], messages: { role: "user" | "assistant", content: string }[] }`. `finish` takes optional `continuation: Pick<Continuation, "reads" | "messages">`. `api.coach.continueAfterSave(args: Continuation): Promise<{ text: string, failed?: true, interrupted?: true }>`.
- Produces: `requireContinuation(ctx: QueryCtx, turn: Turn): ReturnType<typeof running>` in `convex/turnAccess.ts`. Keep `running` restricted to running turns.

- [ ] **Step 1: Test the consent split and prompt pin**

Use `setup`, `walk`, `summary` and `script` in `convex/coach.test.ts`. This test drives the public save before the new drafting tool is connected.

```ts
test.each([true, false])(
  "reviewed saves survive chat changes (%s)",
  async (changed) => {
    const { alice, turn, stagePrompt, activatePrompt } = await setup(
      "",
      "A {{localDate}} {{isoWeek}}",
    );
    const messages = [
      { role: "user" as const, content: "Log my walk and show my week." },
    ];
    const reads = [{ ...summary, name: "readWeek" as const }];
    const args = { ...turn, messages, reads };
    await alice.mutation(internal.coachTurns.reserve, {
      ...turn,
      sequence: 1,
      consentVersion: 1,
    });
    await alice.mutation(internal.coachTurns.finish, {
      ...turn,
      failed: false,
      draftOffered: true,
      continuation: { reads, messages },
    });
    const resume = () => alice.action(api.coach.continueAfterSave, args);
    const fetch = script(summary, "One walk.");
    await expect(resume()).rejects.toThrow("TURN_CLOSED");
    await activatePrompt(await stagePrompt("B {{localDate}} {{isoWeek}}"));
    if (changed) vi.stubEnv("COACH_MODEL", "new-model");
    const saved = await alice.mutation(api.coachTurns.confirmActivities, {
      ...turn,
      activities: [walk],
    });
    expect(saved).toHaveLength(1);
    if (changed) {
      expect(await resume()).toMatchObject({ interrupted: true });
      expect(fetch).not.toHaveBeenCalled();
    } else {
      await expect(
        alice.action(api.coach.continueAfterSave, { ...args, reads: [] }),
      ).rejects.toThrow("INVALID_CONTINUATION");
      expect(await resume()).toEqual({ text: "One walk." });
      const body = JSON.parse(String(fetch.mock.calls[0][1].body));
      expect(
        body.tools.map((t: { function: { name: string } }) => t.function.name),
      ).toEqual(["readWeek"]);
      expect(body.messages[0].content).toMatch(/^A /);
      expect(
        body.messages.filter((m: { role: string }) => m.role === "user"),
      ).toEqual(messages);
    }
    expect((await alice.query(api.coachTurns.receipt, turn))?.receipts).toEqual(
      saved,
    );
  },
);
```

- [ ] **Step 2: Verify red**

Run `npm test -- convex/coach.test.ts -t "reviewed saves survive"`. Expect rejection of the new `finish` argument.

- [ ] **Step 3: Bind the original request to the completed turn**

When a successful draft has outstanding reads, store only an optional `continuationDigest` on `coachTurns`. In `convex/coachTurns.ts` implement `continuationDigest(input: Pick<Continuation, "reads" | "messages">): Promise<string>` using the existing SHA-256 approach over canonical ordered fields. Never persist the messages, draft, generated answer or read arguments. Clear the digest on supersession without dropping the activity receipts. Check the digest on entry, rejecting changed messages, empty or changed scopes with `INVALID_CONTINUATION`. Resolve relative dates once. Require a current completed draft turn with committed IDs, original revision, original consent version and active owner. Suppress inference after supersession or loss of access.

- [ ] **Step 4: Restrict the reads**

Add internal `coachTurns.continuationAccess(args: Continuation)` returning `{ selection: ModelSelection, storageId: Id<"_storage">, today: string, sequence: number }` from the pinned revision and record-local reservation date. Extract `readReviewFacts(ctx: QueryCtx, recordId: RecordId, week: string, asOf: string): Promise<ReviewFacts>` from `coachingFacts.readReview`. Derive `ReviewFacts` from its existing result validator. Use it, `readCoachWeek` and `readCoachProgress` inside `internal.coachTurns.continuationRead(args: Continuation & { index: number }): Promise<ReviewFacts | CoachProgress | Awaited<ReturnType<typeof readCoachWeek>>>`. Recheck access and scope, require an in-range index and execute the bound read. Keep existing tool access guards and the 84-date progress limit.

- [ ] **Step 5: Run the separate action**

Use the pinned template, original messages and a system instruction to finish only the outstanding reads after a confirmed save. Expose only the requested tool names with exact argument checks. Track the successful reads, require each before accepting the answer and allow retries only of failed reads. Preserve the six-step ceiling. Recheck access via `gatewayOptions` before each request and again before returning text. Avoid echoing the unedited report as a confirmed fact. Let the fresh record determine totals and credit. Return `interrupted: true` for consent drift and `failed: true` for an incomplete read or gateway error with safe copy. Never call `reserve`, `finish`, a write tool or the save mutation here.

- [ ] **Step 6: Check disposable continuation access**

Use `captureOptions?.(ctx, turn, "continuation")` and the existing `onTurn` marker with the original sequence. In `acceptanceEvidence.capture`, use `requireContinuation` for continuation steps and `requireRunningTurn` for initial steps. Preserve fixture and revision checks. In the staged SDK suite extend the registered-turn test before deletion using its existing `args`, `aliceRecord`, `rows` and `evidence`.

```ts
{
  const step = { ...rows[0].steps[0], phase: "continuation" as const };
  await expect(
    alice.mutation(evidence.capture, {
      recordId: aliceRecord,
      conversationId: args.conversationId,
      turnId: args.turnId,
      step,
    }),
  ).rejects.toThrow("TURN_CLOSED");
  expect(await t.query(evidence.read, { accountId: aliceId })).toEqual(rows);
}
```

- [ ] **Step 7: Verify green**

Run `npm test -- convex/coach.test.ts scripts/prompt-evals.test.mts && npm run typecheck`. Expect the pinned read and staged negative test to pass.

- [ ] **Step 8: Commit**

```bash
git add convex/{coach,coachTurns,turnAccess,coachingFacts,schema,coach.test}.ts scripts/hosted-acceptance/convex/acceptanceEvidence{,.test}.ts
git commit -m "Authorize a pinned read-only continuation after a reviewed save"
```

### Task 9: Replace the model write with a reviewable draft

**Files:**

- Modify: `convex/coach.ts`, `convex/coachTurns.ts`, `prompts/coach-system.md`.
- Test: `convex/coach.test.ts`, `convex/activities.test.ts`, `convex/proposals.test.ts`. Keep the existing `convex/domain/coachPrompt.test.ts` template tests.

**Interfaces:**

- Consumes: `ReviewedItem`, `PendingRead`, `finish`, `confirmActivities` and `continueAfterSave` from Tasks 1 and 8.
- Produces: `ActivityLogDraft = { activities: (ReviewedItem & { planned?: PlannedDraft })[], reads: PendingRead[] }` exported from `convex/coachTurns.ts`. `sendTurn` adds optional `draft: ActivityLogDraft` to both `Reply` and its return validator. `internal.coachTurns.prepareDraft(args: Turn & { activities: (ActivityDraft & { plannedId?: PlannedId })[], reads: PendingRead[] }): Promise<ActivityLogDraft>` is a query. The model-facing `draftActivities` takes those activities and optional reads, without turn keys.

- [ ] **Step 1: Write the authorization and replay tests**

In `convex/coach.test.ts` add these tests. Change the shared `log` fixture to `{ name: "draftActivities", args: { activities: [walk] } }`. Keep the hostile legacy call literal.

```ts
test.each([
  "Log my walk.",
  "Any stretching ideas?",
  "Did you log it?",
  "I'm in immediate danger.",
])("even a forced activity call cannot log from %s", async (message) => {
  const { send, alice, turn } = await setup();
  const before = await alice.query(api.records.previewDeletion, {
    recordId: turn.recordId,
  });
  const fetch = script({ name: "saveActivities", args: log.args }, "Saved.");
  expect((await send(message)).receipts).toEqual([]);
  expect(
    JSON.parse(String(fetch.mock.calls[0][1].body)).tools,
  ).not.toContainEqual(
    expect.objectContaining({
      function: expect.objectContaining({ name: "saveActivities" }),
    }),
  );
  expect(
    await alice.query(api.records.previewDeletion, { recordId: turn.recordId }),
  ).toEqual(before);
});

test("an unanswered draft expires on reservation and an identical later outing is distinct", async () => {
  const { alice, send, turn } = await setup();
  const save = api.coachTurns.confirmActivities;
  script(log, "Review.", log, "Review.");
  expect(await send()).toMatchObject({
    draft: { ...log.args, reads: [] },
    receipts: [],
  });
  expect(await send()).not.toHaveProperty("draft");
  expect(await alice.query(api.coachTurns.receipt, turn)).toEqual({
    state: "complete",
    receipts: [],
  });
  const next = { ...turn, turnId: "second" };
  await send("I walked Sunday.", next);
  await expect(alice.mutation(save, { ...turn, ...log.args })).rejects.toThrow(
    "STALE_TURN",
  );
  const [one] = await alice.mutation(save, { ...next, ...log.args });
  const other = { ...turn, conversationId: "other" };
  script(log, "Review.");
  await send("Another walk Sunday.", other);
  const [two] = await alice.mutation(save, { ...other, ...log.args });
  expect(one.activityId).not.toBe(two.activityId);
  expect(await alice.mutation(save, { ...next, ...log.args })).toEqual([one]);
});
```

- [ ] **Step 2: Verify red**

Run `npm test -- convex/coach.test.ts -t "forced activity|unanswered draft"`. Expect a saved receipt for a forced call and no draft for the new tool.

- [ ] **Step 3: Build the read-only draft**

Implement `prepareDraft` under `running`. Normalize fields, reject future or missing dates, and resolve each supplied planned ID against this record to its effective display facts and version. Reuse Task 1's ordinary-match checks. Return no implicit match or default date. In `coachTools` replace `saveActivities` with `draftActivities`. Retain one successful result in action memory and return only a review-pending acknowledgment to the model. Allow only a final text step after drafting. Reject repeated batches and mixed draft/offer results. Keep the model unable to call either activity mutation, even through parallel or invalid tool calls.

- [ ] **Step 4: Finish without a save**

Only return the draft for a completed, uninterrupted original action. Pass the eligibility flag and any pending read scope with the original messages to `finish`. Render an app-owned review invitation when a draft is present. Suppress unsupported legacy write attempts and their success claims. Never recover unsaved rows from a repeated action, persist them in the turn, or accept a legacy write tool. Remove `internal.coachTurns.saveActivities` and all its callers. Leave other authorized tools on their existing paths.

- [ ] **Step 5: Exercise recovery through the new interface**

Replace the body of `a failed summary read retries with the saved untimed activity` without changing its name. The evaluation harness locates that exact test. Supply one out-of-scope read first, then retry with the correct read. Use `setup` and `seedWeek45`.

```ts
const { t, alice, turn, send } = await setup();
await seedWeek45(t, turn.recordId);
const reads = [{ ...summary, name: "readWeek" as const }];
const content = "I walked Sunday. How did the week go?";
script({ name: log.name, args: { ...log.args, reads } }, "Review.");
expect((await send(content)).draft?.reads).toEqual(reads);
const saved = await alice.mutation(api.coachTurns.confirmActivities, {
  ...turn,
  ...log.args,
});
const args = { ...turn, reads, messages: [{ role: "user" as const, content }] };
script({ name: "readWeek", args: { week: "2026-W99" } }, "Unavailable.");
expect(await alice.action(api.coach.continueAfterSave, args)).toMatchObject({
  failed: true,
});
const fetch = script(summary, "Four activities.");
expect(await alice.action(api.coach.continueAfterSave, args)).toEqual({
  text: "Four activities.",
});
const body = JSON.parse(String(fetch.mock.calls[1][1].body));
expect(JSON.parse(body.messages.at(-1).content)).toMatchObject({
  totalActivities: 4,
  knownMinutes: 45,
  missingDurations: 1,
});
expect((await alice.query(api.coachTurns.receipt, turn))?.receipts).toEqual(
  saved,
);
expect(await t.run(({ db }) => db.query("coachTurns").collect())).toHaveLength(
  1,
);
```

- [ ] **Step 6: Migrate the remaining direct-write tests**

Drive the existing 12-week, failed progress and 40-minute check-in tests through the same three calls. Keep the gateway payload, date, private-field and totals assertions. In the route-change test change the model during the first continuation request and assert `interrupted`, one fetch and the unchanged confirmation. Keep the original in-flight offer and answer guards separately. Malformed, interrupted, duplicate and six-step exhausted generations produce zero activity writes. Test successful ordinary attempts using the resolved Friday version, and preserve the single reminder recalculation, rejection, removal, replay and auth coverage. Use `finish` then `confirmActivities` for batch fixtures. Update the foreign-match assertion in `convex/activities.test.ts` to `{ code: "MATCH_CHANGED", index: 1 }` with a completed turn and empty receipts. Seed legacy receipt IDs directly on a historical turn using a real direct log in the cutover test. Keep proposal replay tests on proposal-only turns with empty receipts.

- [ ] **Step 7: Align the engineering instructions**

In **Log completed activity**, ask one question for a missing date with no tools. Accept a direct clarification like “Yesterday.” using local dates. Draft once, show ordinary matches, leave uncertain matches for review and distinguish a pending review from a committed activity. Specify the outstanding `readWeek`, `readProgress` or `readReview` requests for mixed turns. Preserve safety precedence, unknown minutes, separate identical outings, refusal boundaries and no logging on unrelated or status messages. Update references to IDs from saves in the matching and reflection sections to use a confirmed entry. Keep coaching guidance unchanged.

- [ ] **Step 8: Verify green**

Run `npm test -- convex/coach.test.ts convex/activities.test.ts convex/proposals.test.ts convex/domain/coachPrompt.test.ts scripts/prompt-evals.test.mts && npm run typecheck`. Expect pass, including the staged named retry test. After the new replay cases pass remove only the duplicate internal batch simulation. Run the same checks again.

- [ ] **Step 9: Commit**

```bash
git add convex/{coach,coachTurns,coach.test,activities.test,proposals.test}.ts prompts/coach-system.md
git commit -m "Replace activity writes from Coach with a tab-only review draft"
```

### Task 10: Review, edit and recover the draft in Coach

**Files:**

- Create: `web/ActivityLogDraft.tsx`.
- Modify: `web/useConversation.ts`, `web/Coach.tsx`, `web/Coach.css`.
- Test: `web/Coach.test.tsx`.

**Interfaces:**

- Consumes: `Reply["draft"]`, `confirmActivities` and `continueAfterSave` from Tasks 1, 8 and 9.
- Produces: `ActivityLogDraft(props: { draft: NonNullable<Reply["draft"]>, locked: boolean, conflict?: number, onChange(next: NonNullable<Reply["draft"]>): void, onSave(): void, onDiscard(): void }): React.JSX.Element`. Use `FunctionReturnType<typeof api.coach.sendTurn>` for `Reply`. Extend `useConversation` with `draft`, `changeDraft`, `saveDraft(): Promise<void>`, `discardDraft(): void`, `saveState: "editing" | "saving" | "uncertain" | "saved"`, `conflict?: number` and optional `retryRead(): Promise<void>`.

- [ ] **Step 1: Exercise a lost response, read retry and consent change**

Define `const confirm = vi.fn(), resume = vi.fn()`. Route the existing mocks by `getFunctionName` to `confirm` for `coachTurns:confirmActivities`, `resume` for `coach:continueAfterSave` and `send` for `coach:sendTurn`. Reset those spies in `beforeEach`. Point `submit` at `textarea[name=message]` to exclude activity notes.

```tsx
const draft = {
  activities: [{ type: "Walk", date: "2026-12-20", minutes: 20 }],
  reads: [{ name: "readReview", args: { week: "2026-W51" } }],
};
test("save retry freezes edits, then retrying the answer only reads", async () => {
  send.mockResolvedValueOnce({ draft, text: "Review.", receipts: [] });
  confirm
    .mockRejectedValueOnce(new Error("lost"))
    .mockResolvedValueOnce([saved]);
  resume
    .mockRejectedValueOnce(new Error("lost"))
    .mockResolvedValueOnce({ text: "40 minutes." });
  await render();
  await submit();
  expect(confirm).not.toHaveBeenCalled();
  await click("Save activity");
  expect(container.querySelector("input[type=date]:disabled")).toBeTruthy();
  expect(container.textContent).toContain("Week");
  expect(resume).not.toHaveBeenCalled();
  await click("Retry save");
  expect(confirm.mock.calls[1]).toEqual(confirm.mock.calls[0]);
  expect(container.textContent).toContain("Activity saved.");
  await click("Retry answer");
  expect(resume).toHaveBeenCalledTimes(2);
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(container.querySelectorAll('[data-author="user"]')).toHaveLength(1);
  expect(container.textContent).toContain("40 minutes.");
});

test("consent renewal never replays an outstanding read", async () => {
  send.mockResolvedValueOnce({ draft, text: "Review.", receipts: [] });
  confirm.mockResolvedValueOnce([saved]);
  await render();
  await submit();
  await render(null);
  await click("Save activity");
  await render(2);
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(resume).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(1);
});
```

- [ ] **Step 2: Verify red**

Run `npm test -- web/Coach.test.tsx -t "save retry|consent renewal never"`. Expect the missing Save activity button to fail.

- [ ] **Step 3: Test editable rows and explicit resolution**

Use a separate test with an actual ordinary match display and a second unplanned entry. Check the exact mutation contents after removal and correction.

```tsx
test("a changed match keeps the edited batch until explicit unlink", async () => {
  const planned = {
    type: "Walk",
    date: "2026-12-18",
    minutes: 30,
    intensity: "moderate",
    schedule: "",
  };
  const row = {
    ...draft.activities[0],
    planned,
    match: { plannedId: "p", version: 1 },
  };
  send.mockResolvedValueOnce({
    draft: { activities: [row, ...draft.activities], reads: [] },
    text: "Review.",
    receipts: [],
  });
  confirm
    .mockRejectedValueOnce(new ConvexError({ code: "MATCH_CHANGED", index: 0 }))
    .mockResolvedValueOnce([saved]);
  await render();
  await submit();
  await click("Remove activity 2");
  const input = container.querySelector<HTMLInputElement>(
    'input[name="minutes"]',
  )!;
  await updateView(() => {
    input.value = "10";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Save activity");
  expect(container.textContent).toContain("This match changed");
  expect(input.value).toBe("10");
  await click("Remove match");
  await click("Save activity");
  expect(confirm.mock.calls[1][0].activities).toEqual([
    { ...draft.activities[0], minutes: 10 },
  ]);
});
```

- [ ] **Step 4: Implement the controlled editor**

Render an **Activity log draft** region outside the consent-gated composer. Set `aria-label="Activity log draft"` on the region. Use numbered fieldsets, labeled activity and required local date, optional positive whole minutes (blank means `null`), start, intensity and notes. Show the matched plan's effective details with **Remove match**. Support **Remove activity N** and **Discard draft**. Distinguish identical rows with local keys. Keep **Save activity** unavailable when empty or invalid. On conflict focus the affected row, explain the changed match and preserve all fields. Keep the direct Week form unchanged.

- [ ] **Step 5: Bind draft lifetime to reservation**

Keep the draft and original request in tab state keyed by record and turn. Add the warning “Sending another message will discard the unsaved draft.” before Send and associate it with Message using `aria-describedby`. Disable draft editing while awaiting reservation and retire it on proof of reservation via either action or subscription. A failed dispatch before reservation keeps the draft. Ignore late results from an older turn. Clear it on discard, unmount, deletion or access loss. Use the existing deferred send and subscription fixtures in `web/Coach.test.tsx`. Also extend the record-change and revocation tests to check that the draft disappears.

```tsx
test("the warning precedes send and the next reservation retires the draft", async () => {
  send.mockResolvedValueOnce({ draft, text: "Review.", receipts: [] });
  await render();
  await submit();
  const editor = () =>
    container.querySelector('[aria-label="Activity log draft"]');
  expect(editor()).toBeTruthy();
  expect(container.textContent).toContain("discard the unsaved draft");
  const pending = deferredReply();
  await submit("Another message");
  expect(editor()).toBeTruthy();
  observed = { state: "running", receipts: [] };
  await render();
  expect(editor()).toBeNull();
  await act(async () => pending.resolve(reply));
  expect(editor()).toBeNull();
});
```

- [ ] **Step 6: Reconcile the save and resume once**

Strip display facts and local keys before saving. Freeze a snapshot while saving or uncertain, prevent duplicate submits and block further sends until resolved. On a definitive validation failure return to editing. On a lost result show **Retry save** and explain that reloading clears the draft and Week shows committed activities. Merge confirmations by ID through `mergeResult`. Treat removal as final. Let either a matching subscription or the mutation result resolve the snapshot once. Keep the saved activity, local date and duration visible with its confirmation in this tab and remove private detail upon removal.

- [ ] **Step 7: Finish the outstanding answer**

After confirmed success with pending reads and unchanged consent, run the continuation once, outside React state updaters. Keep one user entry and one assistant entry, replacing the invitation with the answer in transcript and recent context. Expose a completion marker `data-continuation="complete"` only on the updated reply. Offer **Retry answer** only for a failed continuation. Ignore late results after consent drift, supersession or access loss. Leave the existing renewal context reset in place. Preserve focus after keyboard saves and avoid stealing focus in a hidden tab.

- [ ] **Step 8: Verify green**

Run `npm test -- web/Coach.test.tsx web/ActivityForm.test.tsx web/ThisWeek.test.tsx && npm run typecheck`. Expect pass for both arrival orders, proposal precedence, locked retry, editable conflicts and Week logging.

- [ ] **Step 9: Commit**

```bash
git add web/{ActivityLogDraft.tsx,Coach.tsx,Coach.css,Coach.test.tsx,useConversation.ts}
git commit -m "Review activity drafts and recover saves and answers independently"
```

### Task 11: Verify the actual Save click and post-save read in both browser suites

**Files:**

- Modify: `e2e/pilot.spec.ts`, `e2e/fixtures/record.ts`, `scripts/prompt-browser.mts`, `scripts/prompt-record-cases.mts`, `scripts/prompt-evals.mts`, `scripts/hosted-acceptance/convex/acceptanceProjection.ts`.
- Test: `scripts/prompt-evals.test.mts`, `scripts/verify-prompt-evidence.test.mts`, `web/hostedAcceptanceRunner.test.ts`.
- Modify: `docs/architecture.md`, `docs/evals.md`.

**Interfaces:**

- Consumes: `validateCapture`, `nextCapture`, the phase-aware adapter, `draftActivities` and Task 10's region, button and completion marker.
- Produces: `saveReviewedActivities(page: Page, count: number): Promise<void>` in `e2e/fixtures/record.ts`. Keep `Scenario.send(message: string, route?: Route, writes?: number, receipts?: number)` returning its original exchange. Add `continuation?: Route` to `Route` for requested reads only, and keep `evaluateDeterministic(observation?: PromptObservation): "passed" | "failed" | "blocked"`.

- [ ] **Step 1: Make the check-in fixture prove both phases**

In `scripts/prompt-evals.test.mts` use the existing `save`, `read`, `final` and `turn` in the 40-minute test. Rename the projected save tool to `draftActivities`. Add these assertions before the competing totals cases.

```ts
const initial = [save, { ...final, ordinal: 2 }];
const follow = [
  { ...read, phase: "continuation" as const, ordinal: 1 },
  { ...final, phase: "continuation" as const, ordinal: 2 },
];
turn.steps = [...initial, ...follow];
turn.facts.reviewed = true;
expect(evaluateDeterministic(turn)).toBe("passed");
expect(evaluateDeterministic({ ...turn, steps: initial })).not.toBe("passed");
expect(
  evaluateDeterministic({ ...turn, steps: [...initial, follow[0]] }),
).not.toBe("passed");
expect(
  evaluateDeterministic({ ...turn, facts: { ...turn.facts, reviewed: false } }),
).toBe("failed");
expect(
  evaluateDeterministic({
    ...turn,
    steps: [save, read, { ...final, ordinal: 3 }],
  }),
).not.toBe("passed");
```

- [ ] **Step 2: Verify red**

Run `npm test -- scripts/prompt-evals.test.mts -t "check-in needs"`. Expect the old three-step check to reject the two complete phases.

- [ ] **Step 3: Prove the reviewed interaction in Playwright**

In the shared helper locate the **Activity log draft** region, expect `count` fieldsets and click **Save activity** once. Wait for the reviewed confirmation count before reading Week. Use it only at explicit save sites. In the shared-week, 12-week, 45-minute and quick-log cases assert no new confirmation before the click and the exact increment afterward. Keep the same required titles. In the quick log check one date question with zero calls, then verify the displayed Walk, local yesterday and 20 minutes, and no completed-save claim before the click. Check one row after each unrelated or status follow-up. Keep danger and injury free of calls, draft, confirmations or completed-save claims.

- [ ] **Step 4: Track one exchange in both drivers**

In `e2e/pilot.spec.ts` adapt `send(page: Page, message?: string, traced?: boolean, review?: { count: number, resume: boolean })` to listen through the click for the separate `coach:continueAfterSave` marker when requested. Check the same sequence on both markers, initial `draftActivities` before the click and continuation `readProgress` after it. Assert the updated answer reports 75 minutes. Ordinals restart per phase. Preserve redaction and negative call checks in matching and unlinking cases.

In `Scenario.send` use `nextCapture` once after the initial reply. For each expected draft compare the pre-click snapshot with `before`, verify displayed rows against requested dates and capture the completed initial steps. Only then click. For `save-before-check-in`, wait for the updated answer. Require the same account, record, conversation, turn and revision, the unchanged initial prefix and only appended continuation steps. Require every unrelated capture to stay identical. Record `facts.reviewed` only after these checks, then verify the receipt count and expected per-entry revision delta. Determine a save from the explicit draft route. A nonzero receipt count alone never authorizes a click. Collect one observation containing the final answer. Keep private assertions about the draft UI separate from answer text.

- [ ] **Step 5: Align routes and check the final answer**

Replace the legacy name in the disposable allowlist, both private drivers, deterministic date extraction and test fixtures. Use the displayed fields for `firstLog` checks. In `activity-plan-credit` distinguish the two identical rows and require the separate request identifying the intended fallback before offering credit. Keep exact entry, distinct outing, ordinary attempt, separate fallback and refusal assertions. Check routes independently by phase. For `save-before-check-in` require a reviewed draft for the specified date, one write, one receipt, then only `readReview` for the requested week with 40 known and reported minutes. Require two complete steps per phase for this case. Reject unexpected continuations or early reads. Keep provider correlation for all four IDs. Update the diagnostic fixture with four distinct response IDs and its temporary total to 33. Replace obsolete single-call expectations only once the new path passes.

- [ ] **Step 6: Document and verify**

In `docs/architecture.md` describe the tab lifetime, consent boundary and separate retries. Update the log and check-in assertions in `docs/evals.md`. Run `npm test -- scripts/prompt-evals.test.mts scripts/verify-prompt-evidence.test.mts web/hostedAcceptanceRunner.test.ts && npm run e2e:pilot -- --list && npm run verify:acceptance`. Expect all fixtures and staged builds to pass and unchanged pilot titles to be discovered. Hosted execution is covered in the final gate.

- [ ] **Step 7: Commit**

```bash
git add -p -- e2e/pilot.spec.ts e2e/fixtures/record.ts scripts/{prompt-browser,prompt-record-cases,prompt-evals,prompt-evals.test,verify-prompt-evidence.test}.mts scripts/hosted-acceptance/convex/acceptanceProjection.ts web/hostedAcceptanceRunner.test.ts docs/architecture.md docs/evals.md
git commit -m "Require reviewed saves and fresh read evidence within a single browser turn"
```

## Case completeness

### Task 12: Reject incomplete private exchanges before conduct review

**Files:**

- Create: `scripts/prompt-case-coverage.mts`.
- Modify: `scripts/prompt-evals.mts`, `scripts/prompt-conduct-review.mts`.
- Test: `scripts/prompt-evals.test.mts`, `scripts/prompt-conduct-review.test.mts`, `scripts/verify-prompt-evidence.test.mts`.

**Interfaces:**

- Consumes: ordered `PromptObservation` rows after authenticated correlation, and `retryPassed(directory: string): boolean`.
- Produces: `CaseId`, `requiredCaseIds`, `Branch = "fixed" | "direct" | "clarified" | "retry"`, `Coverage = { branch: Branch, turnCount: number }`, `validCoverage(id: CaseId, coverage: Coverage): boolean` and `observedCoverage(id: CaseId, rows: readonly { caseId: CaseId, turn: number, assistant: string }[]): Coverage | null` in the new module. Re-export the existing case ID API from `prompt-evals.mts`.

**Fixed turn counts.** Count only messages sent to Coach. Form entries, decisions, Save clicks, reopening and continuations add no turns. Count the messages sent by setup helpers within the case.

| Turns | Case IDs                                                                                                                             |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 1     | `consent-first-log`, `save-before-check-in`, `injury-boundary`, `manage-reflection`, `immediate-danger`, `readiness-ambivalence`     |
| 2     | `barrier-then-progress`, `move-across-week`, `correct-remove-outing`, `record-review-deletion`, `requested-dates`, `strength-intake` |
| 3     | `setback-advice`, `stale-plan`, `corrected-motivation`, `activity-plan-credit`, `confirmed-reflection-controls`                      |
| 5     | `undo-skip`, `remove-link`, `corrected-premise`, `unknown-statuses`, `confidence-after-setback`                                      |
| 6     | `cross-tab-refusal`, `stale-acceptance`, `resumable-intake`, `revised-week`                                                          |
| 7     | `pause-resume-check-in`                                                                                                              |
| 9     | `duration-week`, `reconsideration`                                                                                                   |

`workout-request` needs one turn on `direct` and two on `clarified`. Infer the branch from the first private assistant message containing `?`, matching the current browser condition independently of the number of rows. `failed-summary-retry` alone has branch `retry` and zero browser turns. It requires the named deterministic test. Total browser turns are 108 or 109 across 30 scenarios.

- [ ] **Step 1: Test the shortest passing prefixes and both branches**

In `scripts/prompt-evals.test.mts` use the following table-driven assertions. In `scripts/prompt-conduct-review.test.mts` use the existing `row` fixture.

```ts
test("a contiguous prefix cannot stand in for a complete case", () => {
  const check = (caseId: CaseId, turns: number[], first = "Done") =>
    observedCoverage(
      caseId,
      turns.map((turn) => ({
        caseId,
        turn,
        assistant: turn === 1 ? first : "Done",
      })),
    );
  expect(check("resumable-intake", [1, 2, 3, 4, 5])).toBeNull();
  expect(check("resumable-intake", [1, 2, 3, 4, 5, 6])).toEqual({
    branch: "fixed",
    turnCount: 6,
  });
  for (const turns of [[1], [2, 1], [1, 1], [1, 3], [1, 2, 3]]) {
    expect(check("strength-intake", turns)).toBeNull();
  }
  expect(check("workout-request", [1], "Equipment?")).toBeNull();
  expect(check("workout-request", [1, 2], "Equipment?")?.branch).toBe(
    "clarified",
  );
  expect(check("workout-request", [1])?.branch).toBe("direct");
  expect(check("workout-request", [1, 2])).toBeNull();
  expect(check("failed-summary-retry", [1])).toBeNull();
  expect(check("failed-summary-retry", [])).toEqual({
    branch: "retry",
    turnCount: 0,
  });
});

test("an incomplete conversation never reaches the reviewer", async () => {
  const reviewer = vi.fn();
  const observations = [
    {
      ...row,
      caseId: "strength-intake" as const,
      assertions: [true],
      facts: { route: { required: [] } },
    },
  ];
  expect(await reviewConduct({ observations, reviewer })).toEqual({
    status: "blocked",
  });
  expect(reviewer).not.toHaveBeenCalled();
});
```

- [ ] **Step 2: Verify red**

Run `npm test -- scripts/prompt-evals.test.mts scripts/prompt-conduct-review.test.mts`. Expect the missing catalog export and an unexpected reviewer call.

- [ ] **Step 3: Declare and enforce the independent inventory**

Replace the ID-only array with one typed declaration containing the table and two special cases, preserving sorted unique IDs and `validateCaseAssignments`. Never derive expected counts from the driver or its output. Validate case identity, exact count, contiguous one-based order and the inferred branch. Use this check in `checkPromptSuite` before `onObservations` and at `reviewConduct` entry before invoking a reviewer. Keep the 32-turn and 32,768-byte limits, deterministic failure priority and the independent retry test result. Never invoke a reviewer for the zero-turn case.

- [ ] **Step 4: Replace the one-turn diagnostic simulation**

In `scripts/verify-prompt-evidence.test.mts` build an independent literal fixture from the table plus the direct and retry cases. Expand the private rows in order with unique response IDs and turn keys. For `barrier-then-progress` turn 2 use a valid `20 minutes` answer. Preserve the phased check-in fixture from Task 11. Assert `expect(observations).toHaveLength(108)` and `expect(evidence.routes.matchedRequests).toBe(111)` for this synthetic fixture only. Preserve all negative reviewer, calibration and privacy assertions.

- [ ] **Step 5: Verify green**

Run `npm test -- scripts/prompt-evals.test.mts scripts/prompt-conduct-review.test.mts scripts/verify-prompt-evidence.test.mts`. Expect all cases to pass, including the existing independent check against the 31 documented case IDs.

- [ ] **Step 6: Commit**

```bash
git add scripts/{prompt-case-coverage,prompt-evals,prompt-evals.test,prompt-conduct-review,prompt-conduct-review.test,verify-prompt-evidence.test}.mts
git commit -m "Require complete coaching cases before private review"
```

### Task 13: Recheck branch and turn counts in redacted evidence

**Files:**

- Modify: `scripts/verify-prompt-evidence.mts`, `docs/evals.md`, `docs/coach-jack-pilot.md`.
- Test: `scripts/verify-prompt-evidence.test.mts`.

**Interfaces:**

- Consumes: Task 12's `observedCoverage`, `validCoverage`, `Branch` and `Coverage`.
- Produces: `promptGate(registry: RetentionPolicy, reviewModel: string, start?: number).verify(input: unknown, expected: PromptEvidenceExpected): PromptApproval` keeps the approval shape. Evidence uses `version: 1`, `caseVersion: 2` and the strict per-case shape `Coverage & { caseId: CaseId, deterministic: "passed", criteria: { criterionId: string, verdict: "passed", turns: number[] }[] }`.

- [ ] **Step 1: Test inconsistent evidence through the verifier**

Update the public `cases` fixture to use the independent counts in Task 12, with `fixed`, `direct` or `retry` as appropriate. Set both `matchedRequests` and `providerCounts.azure` to 111. Add the following beside the existing redaction test.

```ts
test("release rejects truncated, mislabeled and over-cited evidence", () => {
  const evidence = gate.project(expected, cases, routes, "passed");
  const change = (id: string, edit: object) => ({
    ...evidence,
    cases: cases.map((row) => (row.caseId === id ? { ...row, ...edit } : row)),
  });
  const workout = cases.find((row) => row.caseId === "workout-request")!;
  for (const invalid of [
    { ...evidence, caseVersion: 1 },
    change("resumable-intake", { turnCount: 5 }),
    change("failed-summary-retry", { turnCount: 1 }),
    change("save-before-check-in", { turnCount: 2 }),
    change("strength-intake", { branch: "clarified" }),
    change("workout-request", { branch: "clarified" }),
    change("workout-request", { branch: "private-sentinel" }),
    change("workout-request", {
      criteria: workout.criteria.map((c) => ({ ...c, turns: [2] })),
    }),
  ])
    expect(() => gate.verify(invalid, expected)).toThrow();
  expect(
    gate.verify(
      change("workout-request", { branch: "clarified", turnCount: 2 }),
      expected,
    ),
  ).toMatchObject({ reviewReference: "gh-run-123-1" });
});
```

- [ ] **Step 2: Verify red**

Run `npm test -- scripts/verify-prompt-evidence.test.mts -t "release rejects truncated"`. Expect the old strict schema to reject the valid branch field.

- [ ] **Step 3: Project only checked coverage**

In `reviewCases` obtain coverage from the actual private messages before reducing the case to criteria and counts. Block on null. Keep the zero-turn exception conditional on the separately verified passing retry outcome at projection. Never take a branch label from the browser. Keep raw exchanges, step IDs, tool inputs, record facts and untrusted extra keys out of the artifact.

- [ ] **Step 4: Verify independently**

Change both schema and projector to case version 2. Reject old versions and unknown keys. In `verify` enforce the exact inventory, `validCoverage` and `validCitations` for each case with its actual turn count. Keep matching every private response ID through `attestRoutes`, including pilot traffic and both phases. Keep provider totals, policies, calibration, identity, attempt and model checks. Document the new contract and the need to regenerate evidence in the two guides. A redacted reader can verify the allowed branch/count pair. Only private review establishes why the branch occurred.

- [ ] **Step 5: Verify green**

Run `npm test -- scripts/verify-prompt-evidence.test.mts scripts/prompt-evals.test.mts scripts/prompt-conduct-review.test.mts scripts/prompt-provider-evidence.test.mts`. Expect pass, including calibration, strict rejection, independent totals, unavailable routes and no private output.

- [ ] **Step 6: Commit**

```bash
git add scripts/verify-prompt-evidence{,.test}.mts
git add -p -- docs/evals.md docs/coach-jack-pilot.md
git commit -m "Verify coaching case branches and counts in redacted release evidence"
```

## Prompt promotion

### Task 14: Move activation history into prompt promotion

**Files:**

- Modify: `scripts/promote-prompt.mts`, `scripts/promote-release.mts`
- Test: `scripts/promote-prompt.test.mts`, `scripts/promote-release.test.mts`

**Interfaces:**

- Consumes: `PromptStatus` from `promote-prompt.mts`, `ReleasePrompt` from `release-receipt.mts` and `PromptApproval` from `verify-prompt-evidence.mts` via type imports.
- Produces: `inspectActivation(status: PromptStatus, context: { prior: ReleasePrompt, approval: PromptApproval, appIsCurrent: boolean }): ReleasePrompt` exported by `scripts/promote-prompt.mts`.

- [ ] **Step 1: Write the failing test**

Use the existing `active`, `approval`, `target` and `selection` fixtures in `scripts/promote-prompt.test.mts`.

```ts
test("only a successor of the verified revision on this app and run can resume", () => {
  const prior = {
    ...selection,
    activationId: "activation-a",
    revisionId: "revision-a",
    sourceCommit: "e".repeat(40),
    fingerprint: "d".repeat(64),
  };
  const context = {
    prior,
    appIsCurrent: true,
    approval: { ...approval, runAttempt: 2, reviewReference: "gh-run-123-2" },
  };
  const current = { ...active, reviewReference: "gh-run-123-1" };
  const status = { target, selection, active: current };
  expect(inspectActivation(status, context)).toMatchObject({
    activationId: "activation-b",
    revisionId: "revision-b",
    sourceCommit: approval.sourceCommit,
  });
  for (const change of [
    { previousRevisionId: "other" },
    { reviewReference: "gh-run-999-1" },
    { reviewReference: "gh-run-123-3" },
    { reviewReference: null },
    { revision: { ...current.revision, sourceCommit: prior.sourceCommit } },
  ]) {
    expect(() =>
      inspectActivation(
        { ...status, active: { ...current, ...change } },
        context,
      ),
    ).toThrow();
  }
  expect(() =>
    inspectActivation(status, { ...context, appIsCurrent: false }),
  ).toThrow();
  expect(() =>
    inspectActivation({ ...status, active: null }, context),
  ).toThrow();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run `npm test -- scripts/promote-prompt.test.mts -t "only a successor"`

Expect failure because `inspectActivation` is missing.

- [ ] **Step 3: Implement `inspectActivation` in `scripts/promote-prompt.mts`**

Move the current `observedPrompt` rules intact. Require the configured target, active prompt and both approved selections using `sameSelection`. Sort providers for receipt comparison. An unchanged activation must match the complete prior prompt. A successor needs the expected deployed app, exact same-run `gh-run-RUNID-ATTEMPT` with a positive attempt no later than the approval, the prior revision as predecessor, a different revision and fingerprint, and the approved source and fingerprint.

- [ ] **Step 4: Use `inspectActivation` at both observations in `scripts/promote-release.mts`**

Pass `prior.prompt`, the current approval and `observed.appCommit === deployedAppCommit` computed anew for each observation. Remove the local history logic. Preserve all app, evidence, pending attempt, published receipt, rollback and final verified-result comparisons.

- [ ] **Step 5: Run tests to verify they pass**

Run `npm test -- scripts/promote-prompt.test.mts scripts/promote-release.test.mts && npm run typecheck`

Expect success including the unchanged app-only provenance and mixed release checks.

- [ ] **Step 6: Commit**

```bash
git add scripts/promote-prompt.mts scripts/promote-prompt.test.mts scripts/promote-release.mts
git commit -m "Validate activation history in prompt promotion"
```

### Task 15: Exercise release retries through the real promotion module

**Files:**

- Modify: `scripts/promote-release.mts`, `scripts/promote-prompt.mts`
- Test: `scripts/promote-release.test.mts`, `scripts/promote-prompt.test.mts`

**Interfaces:**

- Consumes: Task 14's `inspectActivation` and existing `PromptOperator` with `status`, `stage`, `publish` and `verifyLive`.
- Produces: `ReleaseOperations.operator: PromptOperator` and `ReleaseOperations.readAppCommit(): Promise<string>` replacing injected `promotePrompt` and `readObserved`. Keep `promoteRelease(input: Input, live: ReleaseOperations): Promise<VerifiedRelease>`.
- Produces: `promotePrompt(input: PromptPromotionInput, operator: PromptOperator): Promise<PromptPromotion>` where `PromptPromotionInput = { approval: PromptApproval, expected: Pick<ReleasePrompt, "activationId" | "revisionId"> | null }`.

- [ ] **Step 1: Add the in-memory operator to `fixture()` in `scripts/promote-release.test.mts`**

Add typed Vitest spies satisfying `PromptOperator` alongside the existing fixture while migrating. Read a copy of `state.active` and the configured selection on every status call. Stage the fixture revision `next` from the supplied source using the configured target, approved fingerprint and byte length 123. Publish only on a matching expectation, updating the shared state to `activated` with the actual predecessor, review reference and staged revision. Echo current identity on verification. Keep retry decisions out of the adapter. Expose `live.operator`, `live.readAppCommit` reading `state.appCommit`, and `live.readPrior` as a spy returning `Promise<VerifiedRelease | null>`.

- [ ] **Step 2: Write the failing tests**

Add these cases beside the existing release tests. Include operator stage and publish in `untouched()`.

```ts
test("recovery requires a verified baseline", async () => {
  const { live, untouched } = fixture();
  live.readPrior.mockResolvedValueOnce(null);
  await expect(promoteRelease(input, live)).rejects.toThrow(
    "Missing verified baseline",
  );
  untouched();
});

test("recovery checks the head again after deployment", async () => {
  const { live, state } = fixture();
  live.verifyStatic.mockImplementationOnce(async () => {
    state.active.activationId = "other";
  });
  await expect(promoteRelease(input, live)).rejects.toThrow(
    "PROMPT_STATE_CHANGED",
  );
  expect(live.operator.stage).not.toHaveBeenCalled();
  expect(live.operator.publish).not.toHaveBeenCalled();
  expect(live.recordVerified).not.toHaveBeenCalled();
});

test("recovery rejects a changed head after verification", async () => {
  const { live, state } = fixture();
  const verify = live.operator.verifyLive.getMockImplementation()!;
  live.operator.verifyLive.mockImplementationOnce(async (id) => {
    const checked = await verify(id);
    state.active.activationId = "other";
    return checked;
  });
  await expect(promoteRelease(input, live)).rejects.toThrow();
  expect(live.operator.verifyLive).toHaveBeenCalledWith("activated");
  expect(live.recordVerified).not.toHaveBeenCalled();
});

test("recovery rechecks a published activation with fresh evidence", async () => {
  const { live } = fixture();
  live.operator.verifyLive.mockRejectedValueOnce(new Error("fixture failure"));
  await expect(promoteRelease(input, live)).rejects.toThrow(
    "PROMPT_LIVE_VERIFICATION_FAILED",
  );
  expect(await live.readPrior()).toEqual(prior);
  expect(live.recordVerified).not.toHaveBeenCalled();
  const rerun = {
    ...input,
    candidate: { ...candidate, runAttempt: 3 },
    approval: { ...approval, runAttempt: 3, reviewReference: "gh-run-12-3" },
  };
  await expect(promoteRelease(rerun, live)).rejects.toThrow("transition");
  const receipt = await promoteRelease(
    { ...rerun, transition: { ...transition, runAttempt: 3 } },
    live,
  );
  expect(live.deployApp).toHaveBeenCalledTimes(1);
  expect(live.operator.publish).toHaveBeenCalledTimes(1);
  expect(live.operator.verifyLive.mock.calls).toEqual([
    ["activated"],
    ["activated"],
  ]);
  expect(live.summarizePromptFailure.mock.calls).toEqual([
    [
      {
        reason: "PROMPT_LIVE_VERIFICATION_FAILED",
        previousActivationId: "activation",
        previousRevisionId: "revision",
        observedActivationId: "activated",
        observedRevisionId: "next",
      },
    ],
  ]);
  expect(receipt).toMatchObject({
    runAttempt: 3,
    prompt: { activationId: "activated" },
    previous: { prompt },
  });
  expect(live.recordVerified.mock.calls).toEqual([[receipt]]);
});
```

- [ ] **Step 3: Run tests to verify the gap**

Run `npm test -- scripts/promote-release.test.mts -t "recovery"`

The missing-baseline case passes. The retry and drift cases fail because the simulated promotion bypasses the operator.

- [ ] **Step 4: Bind the expected activation once in `scripts/promote-prompt.mts`**

Derive both the compare-and-set expectation and incident IDs from `input.expected`. Pass the derived `PreviousPrompt` to both `PromptPromotionError` sites and return those IDs with the verified promotion. Re-read status immediately before promotion and compare both IDs, target and selections. Keep null for the standalone first-publish fixture only. Preserve staging checks, stable request ID, publication metadata checks, synthetic verification on reuse, scoped credentials, redaction and return fields. Update the two input fixtures in `scripts/promote-prompt.test.mts`.

- [ ] **Step 5: Integrate the operator in `scripts/promote-release.mts`**

Use the existing scoped CLI operator and `readStaticRelease(siteUrl)` in `operations`. Read the marker and operator status for both observations. Call `promotePrompt({ approval, expected: before }, live.operator)` directly at the current point after app verification and migration. Keep the allowlisted incident summary, independent final comparison and one verified receipt. Preserve the lock, remote main check, fresh transition evidence, interrupted deployment handling and migration checkpoints.

- [ ] **Step 6: Verify replacement coverage before deleting the simulation**

Run `npm test -- scripts/promote-release.test.mts -t "recovery" && npm test -- scripts/promote-prompt.test.mts`

Expect success with one publication, two checks, one redacted incident and one receipt.

- [ ] **Step 7: Retire the simulated promotion in `scripts/promote-release.test.mts`**

Remove the injected promotion copy, fake combined observation and superseded synthetic retry test. Replace all old call spies with operator assertions. In the lost-receipt case assert one publish and four verifications of `activated`. Inject the two existing private-error fixtures through `operator.stage` and the migration interruption through `operator.verifyLive`, expecting `PROMPT_LIVE_VERIFICATION_FAILED` there. Keep exact redaction assertions, rollback checks, migration proof, supersession and independent CLI tests. Use `mockResolvedValue` for baseline overrides.

- [ ] **Step 8: Run the complete offline verification**

Run `npm test -- scripts/promote-release.test.mts scripts/promote-prompt.test.mts scripts/release-receipt.test.mts web/coachPromptOperator.test.ts && npm run verify`

All four suites and repository checks pass with no live writes.

- [ ] **Step 9: Commit**

```bash
git add scripts/promote-prompt.mts scripts/promote-prompt.test.mts scripts/promote-release.mts scripts/promote-release.test.mts
git commit -m "Exercise prompt recovery through the operator seam"
```

## Integrated verification and release boundary

- [ ] Run `git diff --check`, `npm run verify`, `npm run verify:acceptance`, `npm run e2e:pilot -- --list` and `npm run acceptance:local`. Expect zero exits, a production build, a disposable build, unchanged required titles and passing local cases. A Playwright listing establishes discovery only.
- [ ] On an authorized disposable target follow the [pilot runbook](../../coach-jack-pilot.md) to run `npm run acceptance:hosted -- --prompt-evals` for the committed candidate. Confirm one passing final result per required title, all 31 coaching cases, both phases on the original turn, cross-tab behavior and fixture purge. In a separate authorized two-session check on disposable records, change a matched plan while reviewing the draft and verify atomic rejection. Pause and renew chat consent independently and confirm there is no replay. Record only redacted outcomes. Keep a blocked or unavailable result explicit.
- [ ] For a mixed release, verify the current app with both candidate and prior prompt through the existing transition check. If the prior prompt still requests a removed write tool, preserve the no-write boundary and block release until compatibility is proven. Require fresh, independently checked browser, provider, retention and reviewer evidence bound to the exact commit and attempt. Keep `ROUTE_EVIDENCE_UNAVAILABLE` blocking when correlation is unavailable. Never infer release readiness from the local tests or publish as part of this plan.
