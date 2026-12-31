# Proposal Recovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close a superseded proposal as soon as Coach gains permission to work and keep the actual decision outcome on its original coaching turn.

**Architecture:** Conversation recovery owns each attempt in tab memory, keyed by the originating turn and proposal. The card presents the current review and manages focus. When a newer grant displaces the card, its original turn presents the decision status.

**Tech Stack:** Node.js 24, React, TypeScript, Convex React, Vitest and happy-dom.

**Spec:** [Proposal recovery](../specs/2026-12-31-coach-and-acceptance-design.md#proposal-recovery)

## Global Constraints

- Use Node.js 24 and the existing lockfile.
- Use fictional accounts and disposable records.
- Keep coaching data, captured model requests and replies, credentials and browser session files out of Git and review artifacts.
- Keep the existing access checks, independent release verification and cleanup requirements. No live deployment, production data, new provider binding or prompt change is needed to verify these changes.
- Keep proposal recovery in tab memory. Preserve activity log save recovery and the existing Convex operations.

## Review Focus

- A read-only snapshot precedes the grant with unchanged activity log confirmations. Drop the old controls immediately (`grant closes the old proposal`, Task 1).
- Two clicks or a lost response could change the submitted decision. Allow one identical retry per explicit attempt (`retries only the original decision`, Task 2).
- A decision commits before the grant but returns afterward. Show its real outcome exactly once (`late outcome stays with its turn`, Task 3).
- Consent changes while an uncertain decision is displaced. Preserve the retry without sending anything automatically (`renewal keeps a displaced retry`, Task 3).
- Access changes before a reply arrives. Hide results during verification and discard them on revocation or record replacement (`access gates late outcomes`, Task 3).

---

## File map

- `web/useConversation.ts` reconciles observations and owns decision attempts. `web/Coach.tsx` routes the current card and earlier turn statuses.
- `web/ProposalCard.tsx` renders the review and handles keyboard focus. A new `web/ProposalDecisionStatus.tsx` shares the outcome text and retry control across both locations.
- `web/Coach.test.tsx` drives observation order and mutations. `web/ProposalCard.test.tsx` checks visible state and focus.

### Task 1: Close a proposal on the first observed grant

**Files:**

- Modify: `web/useConversation.ts`
- Test: `web/Coach.test.tsx`

**Interfaces:**

- Consumes: `mergeResult(chat: Conversation, result: Pick<Reply, "receipts" | "proposal" | "preservesReview">, finished: boolean, subscription?: boolean, saveFor?: Request): Conversation`.
- Produces: The same signature. After a grant, `Conversation["proposal"]` drops the superseded card even when the turn is still running.

- [ ] **Step 1: Write the failing test.** In `web/Coach.test.tsx` reuse `reply`, `deferredReply`, `observed` and the existing watch mock.

```ts
test.each([true, false])(
  "grant closes the old proposal after read-only snapshot %s",
  async (first) => {
    send.mockResolvedValueOnce({ ...reply, receipts: [] });
    await render();
    await submit();
    const next = deferredReply();
    await submit("Next");
    if (first) {
      observed = { state: "running", receipts: [], preservesReview: true };
      await render();
      expect(container.querySelector(".proposal button")).toBeTruthy();
    }
    observed = { state: "running", receipts: [] };
    await render();
    expect(container.querySelector(".proposal")).toBeNull();
    expect(container.querySelector("#proposal-warning")).toBeNull();
    expect(watch.mock.calls.at(-1)![0].proposal).toBeUndefined();
    await updateView(() => next.reject(new Error("lost")));
    expect(container.querySelector(".proposal")).toBeNull();
  },
);
```

- [ ] **Step 2: Confirm red.** Run `npm test -- web/Coach.test.tsx -t 'grant closes the old proposal'`. Expect the prior card to remain in the read-only-first case.
- [ ] **Step 3: Fix the repeated running snapshot in `mergeResult`.** Skip an unchanged running result only when the proposal would also stay unchanged. Let the existing grant branch drop an older card before the reply. Update the two comments in this hook that attribute retirement to reservation. Keep the early return for a previous save, the finished-turn guard and matching stale refreshes. A failed dispatch or an activity log status question alone preserves the review.
- [ ] **Step 4: Confirm green.** Run `npm test -- web/Coach.test.tsx`. Expect both arrival orders, late stale updates, prior watches and activity log recovery to pass.
- [ ] **Step 5: Commit.**

```sh
git add web/useConversation.ts web/Coach.test.tsx
git commit -m "Close superseded proposals when Coach gains permission to work"
```

### Task 2: Own decisions and explicit retries in conversation recovery

**Files:**

- Modify: `web/useConversation.ts`, `web/Coach.tsx`, `web/ProposalCard.tsx`
- Create: `web/ProposalDecisionStatus.tsx`
- Test: `web/Coach.test.tsx`, `web/ProposalCard.test.tsx`

**Interfaces:**

- Consumes: Task 1's `mergeResult` and `respond(args: DecisionArgs): Promise<ProposalReceipt>` from `useMutation(api.proposals.respond)`. Use `type DecisionArgs = FunctionArgs<typeof api.proposals.respond>` and the existing `ProposalView` and `ProposalReceipt` from `convex/proposals.ts`.
- Produces: Export `type DecisionView = { state: "saving" | "failed" | ProposalReceipt["state"] } | { state: "uncertain"; retry(): void }` from `web/useConversation.ts`. Add `proposalDecision: DecisionView | undefined` and `decide(choice: DecisionArgs["decision"]): void` to the hook result.
- Produces: `ProposalCard(props: { proposal: ProposalView; decision?: DecisionView; onDecide(choice: "accept" | "decline"): void }): React.JSX.Element` and `ProposalDecisionStatus(props: { decision?: DecisionView; statusRef?: React.Ref<HTMLParagraphElement> }): React.JSX.Element`.

- [ ] **Step 1: Write the failing tests.** In `web/Coach.test.tsx` route `proposals:respond` to a stable `respond = vi.fn()` in the existing `useMutation` mock. Reset it in `beforeEach` and preserve `coachTurns:confirmActivities`. Use `reply` with empty receipts and the fixture proposal ID. Reuse the three reviewed changes from `web/ProposalCard.test.tsx`. Reject the first attempt with a transport error, then return a matching applied or declined result. In a second test reject with `new ConvexError("INVALID_PROPOSAL")`.

```ts
test.each([
  ["accept", "unskipActivity"],
  ["accept", "unlinkActivity"],
  ["accept", "reconsiderSubstitution"],
  ["accept", "skipActivity"],
  ["decline", "unlinkActivity"],
] as const)(
  "retries only the original decision %s %s",
  async (decision, kind) => {
    const expected = {
      recordId: "r",
      proposalId: proposal.id,
      decision,
      ...(decision === "accept" &&
        kind !== "skipActivity" && { reviewedKind: kind }),
    };
    // Render the pending change and double-click the original button in one updateView.
    // Render again after the rejection to check for automatic submission.
    expect(respond).toHaveBeenCalledExactlyOnceWith(expected);
    expect(container.querySelector(".proposal-actions")).toBeNull();
    expect(
      container.querySelector(".proposal [role=alert]")?.textContent,
    ).toContain("confirm");
    const retry =
      container.querySelector<HTMLButtonElement>(".proposal button")!;
    expect(retry.textContent).toBe("Retry decision");
    await updateView(() => {
      retry.click();
      retry.click();
    });
    expect(respond.mock.calls).toEqual([[expected], [expected]]);
    expect(
      container.querySelector(".proposal [role=status]")?.textContent,
    ).toBe(
      expected.decision === "accept" ? "Plan updated." : "Proposal declined.",
    );
    expect(container.querySelector("#proposal-warning")).toBeNull();
    expect(container.querySelector(".chat-turn")?.textContent).not.toMatch(
      /Plan updated|Proposal declined/,
    );
  },
);
test("a rejected proposal cannot be replayed", async () => {
  send.mockResolvedValueOnce({ ...reply, receipts: [] });
  respond.mockRejectedValueOnce(new ConvexError("INVALID_PROPOSAL"));
  await render();
  await submit();
  await click("Accept");
  expect(container.querySelector(".proposal [role=alert]")).toBeTruthy();
  expect(container.querySelector(".proposal button")).toBeNull();
  expect(respond).toHaveBeenCalledTimes(1);
});
```

Use **Reconsider and count** for reconsideration.

- [ ] **Step 2: Confirm red.** Run `npm test -- web/Coach.test.tsx -t 'retries only the original decision'`. Expect both choices to remain available after failure.
- [ ] **Step 3: Move submission into `web/useConversation.ts`.** Add `decisions: ReadonlyMap<string, { args: DecisionArgs; state: DecisionView["state"] }>` to `Conversation` keyed by original turn, with a fresh map for each update. Initialize `empty` with no entries. In `decide`, bind the displayed proposal's own turn ID and freeze the exact arguments. Use `submitDecision(turnId: string, args: DecisionArgs): Promise<void>` for both paths. Guard duplicate events synchronously per proposal, including retry clicks. Settle only the matching attempt using functional updates. Use the returned receipt state. A transport failure exposes only an explicit retry with the frozen arguments. Clear protected state on the existing revoked codes. A definitive Convex rejection shows failure without replay. Keep sending another message possible while a decision is pending. Keep model context and consent checks for chat unchanged.
- [ ] **Step 4: Make the card present the hook state.** In `web/Coach.tsx` replace `decidedProposal` and `onDecision` with the hook values. Derive pending warnings and jump labels from the actionable review. In `web/ProposalCard.tsx` remove mutation and receipt state. Move the four existing result messages and busy text to `ProposalDecisionStatus`. Keep the status node mounted. Prefer the confirmed receipt, then an observed stale state, then the local attempt. Show a stale state with the existing fresh-review message and no controls. For uncertainty use **Couldn’t confirm the decision.** and **Retry decision** as implementation copy. Transfer focus from removed controls only when focus was still there and the panel is visible.
- [ ] **Step 5: Adapt `web/ProposalCard.test.tsx`.** Replace the mutation mock and `recordId` props with `onDecide` spies and explicit rerenders for saving, stale, uncertain and completed states. Keep review text, time formatting, labels, busy, stale and independent-focus checks. Move payload and duplicate submission assertions to Step 1. For `"uncertainty offers one explicit retry without stealing focus"`, render the uncertain state with a retry spy, click the retry, focus the existing independent button, then render applied.

```ts
expect(retry).toHaveBeenCalledTimes(1);
expect(container.querySelector("article button")).toBeNull();
expect(document.activeElement).toBe(other);
```

- [ ] **Step 6: Confirm green.** Run `npm test -- web/Coach.test.tsx web/ProposalCard.test.tsx` and `npm run typecheck`. Expect both suites to pass and no type errors. Keep the mounted card's status for `e2e/pilot.spec.ts` and `scripts/prompt-record-cases.mts`.
- [ ] **Step 7: Commit.**

```sh
git add web/useConversation.ts web/Coach.tsx web/ProposalCard.tsx web/ProposalDecisionStatus.tsx web/Coach.test.tsx web/ProposalCard.test.tsx
git commit -m "Keep proposal decisions in the conversation and retry identical submissions explicitly"
```

### Task 3: Keep displaced outcomes on their originating turns

**Files:**

- Modify: `web/useConversation.ts`, `web/Coach.tsx`
- Test: `web/Coach.test.tsx`

**Interfaces:**

- Consumes: Task 2's `submitDecision(turnId: string, args: DecisionArgs): Promise<void>` and `ProposalDecisionStatus(props: { decision?: DecisionView; statusRef?: React.Ref<HTMLParagraphElement> }): React.JSX.Element`.
- Produces: `displacedDecision(turnId: string): DecisionView | undefined` on the result of `useConversation(recordId: RecordId, consentVersion: number | null, active: boolean)`.

- [ ] **Step 1: Write failing tests in `web/Coach.test.tsx`.** Use `deferred<{ proposalId: string; state: "applied" | "retired" }>()` for `respond` and click Accept on proposal `p`. Grant the next turn as in Task 1, clear `observed`, and finish that turn with proposal `q`. Use `updateView` for deferred settlements. Use `render(null)` then `render(2)` to pause and renew consent. For `mode` use `test.each(["temporary", "revoked", "replacement"] as const)` and the fake-timer and resubscribe sequence of `a failed receipt check hides the chat`. Keep the replacement record mounted through the late update.

```ts
// "late outcome stays with its turn %s" — test.each(["applied", "retired"] as const)
// Resolve p with { proposalId: "p", state } after q appears.
const [origin, newer] = container.querySelectorAll(".chat-turn");
const message =
  state === "applied"
    ? "Plan updated."
    : "A newer message closed this proposal.";
expect(origin.querySelector("[role=status]")?.textContent).toBe(message);
expect(container.textContent?.split(message)).toHaveLength(2);
expect(newer.textContent).not.toContain(message);
expect(container.querySelector(".proposal button")).toBeTruthy();
expect(container.querySelector("#proposal-warning")).toBeTruthy();
expect(respond).toHaveBeenCalledTimes(1);
// Send another message after the result arrives.
send.mockResolvedValueOnce({
  ...reply,
  proposal: undefined,
  receipts: [],
  preservesReview: true,
});
await submit("Next");
expect(JSON.stringify(send.mock.calls.at(-1)![0].messages)).not.toContain(
  message,
);

// "renewal keeps a displaced retry" — reject p, render(null), then render(2)
expect(respond).toHaveBeenCalledTimes(1);
expect(
  container.querySelector(".chat-turn [role=alert]")?.textContent,
).toContain("confirm");
respond.mockResolvedValueOnce({ proposalId: "p", state: "retired" });
await click("Retry decision");
expect(respond.mock.calls[1]).toEqual(respond.mock.calls[0]);
expect(container.querySelector(".chat-turn")?.textContent).toContain(
  "A newer message closed this proposal.",
);
expect(container.querySelector(".proposal button")).toBeTruthy();

// "access gates late outcomes %s" — before p resolves as applied, either fail
// the current watch transiently, revoke with INVITATION_REQUIRED, or render(1, "other")
expect(container.textContent).not.toContain("Plan updated.");
// Resolve the transient watch with q's complete snapshot. Keep the replacement record mounted.
expect(container.textContent?.includes("Plan updated.")).toBe(
  mode === "temporary",
);
expect(respond).toHaveBeenCalledTimes(1);
```

- [ ] **Step 2: Confirm red.** Run `npm test -- web/Coach.test.tsx -t 'late outcome stays|renewal keeps a displaced|access gates late'`. Expect the original turn to lack the recovered outcome and retry.
- [ ] **Step 3: Project displaced decisions.** In `web/useConversation.ts` return the original attempt's view from `displacedDecision` only after its card leaves. Preserve decision state through chat consent changes and transient checks. Discard it with the record on replacement, deletion, sign-out or revoked access. A late completion must match the original attempt even when the latest request has changed. Match `args.proposalId` and the turn ID against the stored attempt. Never create an entry from a late reply. Leave the newer proposal, its warning and controls untouched.
- [ ] **Step 4: Render the status in `web/Coach.tsx`.** In the existing paged transcript, render `ProposalDecisionStatus` once inside the originating response when `displacedDecision(entry.id)` exists. Keep the status out of model context. Preserve the access-check screen and the record-keyed remount.
- [ ] **Step 5: Confirm green.** Run `npm test -- web/Coach.test.tsx web/ProposalCard.test.tsx convex/proposals.test.ts`, then `npm run verify` and `npm run e2e:pilot -- --list`. Expect all tests and checks to pass and Playwright discovery to succeed.
- [ ] **Step 6: Commit.**

```sh
git add web/useConversation.ts web/Coach.tsx web/Coach.test.tsx
git commit -m "Show displaced proposal outcomes on their original coaching turns"
```
