# Coaching Prompt Publishing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let Convex operators evaluate, publish, and roll back the full Coach Jack system prompt independently of a backend deployment.

**Architecture:** Store immutable template bytes in private Convex File Storage and use the latest row in an ordered activation history as the current activation. Reserve the revision with each coaching turn, and share the release transaction between the operator tooling and the disposable hosted acceptance overlay. Ship a migration release with an inline fallback, then remove it after the first production activation is verified.

**Tech Stack:** TypeScript, Node.js 24, Convex internal functions and File Storage, Git, Vitest with convex-test, Playwright, and Kilo AI Gateway.

**Spec:** [Independent coaching prompt publishing](../specs/2026-12-28-coaching-prompt-publishing-design.md).

## Global Constraints

- Keep all authored production system instructions, examples, and tool-use guidance in one Git-tracked Markdown template at `prompts/coach-system.md`.
- Use the repository's ignored `.local/` directory for sensitive manual captures and exports.
- Keep the tool schemas, mutation rules, authorization, and consent checks in code.
- Changes to the model, consent, or tool contract follow the existing app release process.
- Keep file contents, upload URLs, and credentials out of command output and release evidence.
- A failed, blocked, or untested required case leaves the candidate ineligible for production.
- Production activation requires an explicit target and pass attestation for the matching revision and model.
- Retain previously activated revisions for rollback and recovery of in-flight turns.
- Use fictional accounts and disposable records for development and evaluation. Read `node_modules/convex/docs/what-to-use-when.md` and its file storage and internal function guides before editing Convex code.

## Review Focus

1. A retried activation whose response was lost returns the original result even after a publish and rollback (Task 3).
2. A scoped deploy key for another target cannot request an upload URL or change an activation (Task 4).
3. A revision with a missing storage object yields an ordinary chat availability reply with zero model calls (Task 5).
4. A successful Playwright process with a skipped or absent required case leaves the evidence incomplete (Task 6).
5. A prompt date near an ISO year boundary uses the person's local date and its ISO week-year (Tasks 1 and 5).

---

## File structure

| Files                                                                                                                                                                          | Responsibility                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `prompts/coach-system.md`, `convex/domain/coachPrompt.ts`                                                                                                                      | Authored instructions, strict template parsing, and date substitution.                              |
| `convex/coachPrompts.ts`, `convex/schema.ts`, `convex/records.ts`                                                                                                              | Private staging, activation history, and the configured model selection.                            |
| `convex/coachTurns.ts`, `convex/coach.ts`                                                                                                                                      | Pin the revision in the reservation and supply one rendered prompt to inference.                    |
| `scripts/coach-prompt-operator.mjs`                                                                                                                                            | Git source selection, deployment-scoped operator calls, direct upload, and release metadata output. |
| `scripts/run-hosted-acceptance.mjs`, `scripts/hosted-acceptance/convex/acceptancePrompt.ts`, `scripts/hosted-acceptance-report.mts`, `.github/workflows/hosted-acceptance.yml` | Candidate activation, disposable hosted evaluation, and redacted evidence.                          |
| `docs/coach-jack-pilot.md`, `docs/evals.md`, `CONTRIBUTING.md`, `README.md`, `package.json`, `biome.json`                                                                      | Operator procedure, release rubric, and removal of generated guidance.                              |

### Task 1. Capture and validate the baseline template

**Files:** Create `prompts/coach-system.md`, `convex/domain/coachPrompt.ts`, `convex/domain/coachPrompt.test.ts`, and temporary `scripts/coach-prompt-baseline.test.mts`. Modify `biome.json` and export the legacy `instructions(today: string): string` from `convex/coach.ts` for the comparison. The plain export registers no Convex function.

**Interfaces:** Produce `decodeCoachPrompt(bytes: Uint8Array): string`, `renderCoachPrompt(template: string, today: string, isoWeek: string): string`, and `MAX_COACH_PROMPT_BYTES = 65_536` from `convex/domain/coachPrompt.ts`. Callers obtain `isoWeek` with `weekOf(today)` from `convex/domain/calendar.ts`.

- [ ] Add the validation and parity tests. Use `TextEncoder` for `encode`, a valid synthetic template for `valid`, and `// @vitest-environment node` for the parity test. Check parity in memory with `readFile` and assert the boolean so test output contains only the comparison result.

  ```ts
  // "fills the local date and ISO week across a calendar-year boundary"
  expect(renderCoachPrompt("{{localDate}} / {{isoWeek}}", "2027-01-01", weekOf("2027-01-01"))).toBe("2027-01-01 / 2026-W53");
  // "rejects empty, malformed, unknown and oversized templates"
  for (const text of ["", "   ", "{{localDate}}", `${valid} {{other}}`, `${valid} {{isoWeek`]) {
    expect(() => decodeCoachPrompt(encode(text))).toThrow("INVALID_COACH_PROMPT");
  }
  expect(() => decodeCoachPrompt(Uint8Array.of(0xff))).toThrow("INVALID_COACH_PROMPT");
  expect(() => decodeCoachPrompt(new Uint8Array(65_537))).toThrow("INVALID_COACH_PROMPT");
  // "the committed template renders the legacy baseline and tool failure rule"
  expect(candidate === `${instructions("2027-01-01")}\n\n${failureRule}\n`).toBe(true);
  ```

- [ ] Run `npm test -- convex/domain/coachPrompt.test.ts scripts/coach-prompt-baseline.test.mts`. Expect failures for the missing renderer and template.
- [ ] Implement the decoder and renderer. Accept strict UTF-8 up to 65,536 bytes inclusive, with both literal tokens `{{localDate}}` and `{{isoWeek}}` present. Replace every occurrence. Reject a BOM, NUL, or any malformed or unknown `{{…}}` placeholder with `INVALID_COACH_PROMPT`. Keep line endings in the decoded template.
- [ ] Write the template from `instructions` at the implementation base, including its generated `guidance`. Substitute the two tokens for the inline date expressions. Append a blank line and the following paragraph before the final newline. Use this paragraph as `failureRule` in the test.

  > If a tool returns error OPERATION_UNAVAILABLE, say that operation could not be completed and never claim success for it. Preserve any earlier successful receipts. When retrying a failed read after a successful save, retry only the read.

- [ ] Disable Biome formatting for `prompts/coach-system.md` in a dedicated override. Running Biome against the extracted baseline changes its Markdown bytes. The override preserves the exact migration input and keeps linting available.
- [ ] Run `npm test -- convex/domain/coachPrompt.test.ts scripts/coach-prompt-baseline.test.mts && npm run guidance:check && npm run format:check`. Expect all to pass.
- [ ] Commit the task files as `Capture the authored coaching prompt baseline`.

### Task 2. Stage committed bytes in private storage

**Files:** Create `convex/coachPrompts.ts` and `convex/coachPrompts.test.ts`. Modify `convex/schema.ts` and regenerate tracked Convex bindings.

**Interfaces:** `RevisionMetadata` is `{ revisionId: Id<"coachPromptRevisions">; sourceCommit: string; fingerprint: string; byteLength: number }`. `StageInput` is `{ targetUrl: string; sourceCommit: string; fingerprint: string }`. Internal `coachPrompts.prepareStage(input: StageInput)` returns `{revision: RevisionMetadata} | {uploadUrl: string}`. Internal `coachPrompts.stage(input: StageInput & {storageId: Id<"_storage">})` returns `RevisionMetadata`. Export `requirePromptTarget(targetUrl: string): void` and `readCoachPromptBlob(blob: Blob | null): Promise<{bytes: ArrayBuffer; template: string}>` for activation and inference.

- [ ] Add storage tests using `t.run` with `ctx.storage.store(new Blob([…]))`. Compute the fixture fingerprint independently from the exact bytes. Exercise a CRLF template to catch any byte normalization.

  ```ts
  // "stages exact bytes and reuses the revision for a repeated source"
  expect(revision).toMatchObject({ sourceCommit, fingerprint, byteLength: bytes.length });
  expect(await prepareStage(input)).toEqual({ revision });
  expect(await stage(input, storageId)).toEqual(revision);
  expect(revision).not.toHaveProperty("storageId");
  // "can restage an identical source after its storage object is lost"
  expect(restaged.revisionId).not.toBe(revision.revisionId);
  expect(restaged.fingerprint).toBe(revision.fingerprint);
  // "rejects wrong target, missing and invalid uploads, and mismatched fingerprints"
  await expect(prepareStage(wrongTarget)).rejects.toThrow("PROMPT_TARGET_MISMATCH");
  await expect(stage(input, missingId)).rejects.toThrow("INVALID_COACH_PROMPT");
  await expect(stage(input, oversizedId)).rejects.toThrow("INVALID_COACH_PROMPT");
  await expect(stage(input, invalidUtf8Id)).rejects.toThrow("INVALID_COACH_PROMPT");
  await expect(stage(wrongFingerprint, storageId)).rejects.toThrow("PROMPT_FINGERPRINT_MISMATCH");
  expect(await revisionCount()).toBe(0);
  ```

- [ ] Run `npm test -- convex/coachPrompts.test.ts`. Expect failure for the missing staging functions.
- [ ] Add `coachPromptRevisions` with `sourceCommit`, `fingerprint`, `byteLength`, and `storageId: v.id("_storage")`, indexed by `by_source_commit`. Validate a full lowercase 40-hex commit and a lowercase 64-hex SHA-256 fingerprint. Match `targetUrl` to `env.CONVEX_CLOUD_URL` before any operator read or write. Use the newest row for that source. Reject a different fingerprint for the same source, reuse the matching revision while its storage exists, and allow a new immutable row if the previous blob is missing.
- [ ] Implement staging with internal mutations. `prepareStage` issues an upload URL only for a new source. `stage` checks `_storage` size before reading the blob in its transaction, validates via `readCoachPromptBlob`, and independently hashes the original bytes with Web Crypto before inserting. A staging failure creates no revision. The returned metadata excludes the storage ID.
- [ ] Run `npx convex codegen --typecheck enable` against an authorized local development context.
- [ ] Run `npm test -- convex/coachPrompts.test.ts && npm run typecheck`. Expect all to pass.
- [ ] Commit the task files as `Stage private coaching prompt revisions`.

### Task 3. Activate, attest, and roll back

**Files:** Modify `convex/coachPrompts.ts`, `convex/coachPrompts.test.ts`, `convex/schema.ts`, and `convex/records.ts`. Regenerate tracked Convex bindings.

**Interfaces:** Consume `RevisionMetadata`, `requirePromptTarget`, `readCoachPromptBlob`, and `sameSelection(a: ModelSelection, b: ModelSelection): boolean`. Export the existing `requestedModel(): ModelSelection` from `convex/records.ts` for operator metadata and checks.

- `ActivationId` is `Id<"coachPromptActivations">`. `ActivationInput` is `{targetUrl: string; revisionId: RevisionMetadata["revisionId"]; expectedActivationId: ActivationId | null; requestId: string; operatorId: string}`.
- `PassProof` is `{kind: "pass"; reviewReference: string; evaluatedFingerprint: string; evaluatedSelection: ModelSelection; compatible: true}`. `ReuseProof` is `{kind: "reuse"; fromActivationId: ActivationId; compatible: true}`.
- `ActivationMetadata` is `{activationId: ActivationId; sequence: number; previousRevisionId: RevisionMetadata["revisionId"] | null; revision: RevisionMetadata; activatedAt: number; operatorId: string; selection: ModelSelection; reviewReference: string | null}`.
- Internal `coachPrompts.activate(args: ActivationInput & {proof: PassProof | ReuseProof})` returns `ActivationMetadata`. Export the plain helper `activateCoachPrompt(ctx: MutationCtx, args: ActivationInput & {proof: PassProof | ReuseProof | {kind: "candidate"}}): Promise<ActivationMetadata>` and shared `activationFields` validators for the acceptance overlay.
- Internal `coachPrompts.status({targetUrl, beforeSequence?}: {targetUrl: string; beforeSequence?: number})` returns `{targetUrl: string; selection: ModelSelection; active: ActivationMetadata | null; history: ActivationMetadata[]}`. Export `currentPromptActivation(ctx: QueryCtx | MutationCtx): Promise<Doc<"coachPromptActivations"> | null>` for reservation.

- [ ] Add tests for approval, ordered history and retries. In the race test, both requests use the same expected activation and distinct request IDs. In the reuse test, cover a changed model and a previously approved revision with a missing blob.

  ```ts
  // "only one concurrent activation replaces the same head"
  expect((await Promise.allSettled([activate(b), activate(c)])).map(r => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  expect((await status()).history.map(row => row.sequence)).toEqual([2, 1]);
  // "an exact retry returns the old result after rollback"
  expect(await activate(publishB)).toEqual(activationB);
  expect((await status()).active?.activationId).toBe(rollbackToA.activationId);
  await expect(activate(freshRequestExpectingOriginalA)).rejects.toThrow("STALE_PROMPT_ACTIVATION");
  await expect(activate({ ...publishB, operatorId: "other-operator" })).rejects.toThrow("PROMPT_REQUEST_MISMATCH");
  // "activation binds approval to the bytes, model and retained revision"
  await expect(activate(withWrongDigest)).rejects.toThrow("PROMPT_FINGERPRINT_MISMATCH");
  await expect(activate(withWrongSelection)).rejects.toThrow("PROMPT_MODEL_MISMATCH");
  await expect(activate(candidateViaPublishFunction)).rejects.toThrow();
  await expect(activate(reuseAfterModelChange)).rejects.toThrow("PROMPT_MODEL_MISMATCH");
  await expect(activate(reuseWithMissingBlob)).rejects.toThrow("INVALID_COACH_PROMPT");
  expect(rollbackToA.reviewReference).toBe(firstApproval.reviewReference);
  ```

- [ ] Run `npm test -- convex/coachPrompts.test.ts`. Expect the new activation tests to fail.
- [ ] Add `coachPromptActivations` indexed by `by_sequence` and `by_request_id`. Persist activation metadata and the submitted `expectedActivationId`, `requestId`, and `proof` for replay. Use the latest sequence as the head. `status` returns the head plus up to 20 rows in descending order, with `beforeSequence` an exclusive history cursor.
- [ ] Implement the transaction. Check an existing request ID before comparing the head. Identical requests return the saved result and a changed payload throws `PROMPT_REQUEST_MISMATCH`. Compare proof fields by value and use `sameSelection` for the model and provider set. Compare `expectedActivationId` with the head or `null`, throwing `STALE_PROMPT_ACTIVATION` on a mismatch. Check the destination template is readable and the fingerprint and current `requestedModel()` match the proof. Reuse a prior activation's passing review for the same revision and compatible selection. Append the next sequence as the sole write. Use 1–128 characters from `[A-Za-z0-9._-]` for request, operator, and review identifiers. The deployed `activate` validator accepts pass and reuse proofs. The shared helper accepts the candidate proof for Task 6 and records it with `reviewReference: null`.
- [ ] Regenerate Convex bindings locally with `npx convex codegen --typecheck enable`.
- [ ] Run `npm test -- convex/coachPrompts.test.ts && npm run typecheck`. Expect all to pass.
- [ ] Commit the task files as `Activate coaching prompts with audited rollback`.

### Task 4. Provide the operator command

**Files:** Create `scripts/coach-prompt-operator.mjs` and `web/coachPromptOperator.test.ts`. Modify `package.json` and `docs/coach-jack-pilot.md`.

**Interfaces:** Consume the staging and activation contracts and `decodeCoachPrompt`. Export `createPromptOperator({root, target, deployKey?})` returning `{targetUrl, invoke(name, args): Promise<unknown>, stage(source: string): Promise<RevisionMetadata>}` for the runner. `target` is the exact Convex cloud deployment name, such as `fictional-otter-123`. `npm run prompt --` exposes the following commands, each requiring `--target <target>`.

| Command    | Additional arguments                                                                                                                                                                                                          |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stage`    | `--source <git-ref>` (defaults to `HEAD`)                                                                                                                                                                                     |
| `status`   | Optional `--before-sequence <sequence>`                                                                                                                                                                                       |
| `publish`  | `--revision <id> --expect <activation-id-or-none> --request-id <id> --operator <id> --pass --review <reference> --evaluated-fingerprint <hex> --evaluated-model <id> --evaluated-providers <comma-list> --confirm-compatible` |
| `rollback` | `--revision <id> --expect <activation-id-or-none> --request-id <id> --operator <id> --reuse-approval <prior-activation-id> --confirm-compatible`                                                                              |

- [ ] Add Node-environment CLI tests with a temporary Git repository, stub Convex CLI, and an upload endpoint. Commit synthetic A and then B, make another edit, and select A by its commit. Return a private sentinel in the upload URL and a simulated raw error.

  ```ts
  // "stages the selected Git bytes and prints only release metadata"
  expect(uploadedBytes).toEqual(committedABytes);
  expect(JSON.parse(stdout)).toMatchObject({ target: "fictional-otter-123", sourceCommit: commitA, fingerprint: fingerprintA });
  expect(stdout + stderr).not.toContain("private-sentinel");
  // "rejects another target's key and a missing pass attestation before invoking Convex"
  expect(wrongKeyRun.status).not.toBe(0);
  expect(missingPassRun.status).not.toBe(0);
  expect(convexCalls).toEqual([]);
  ```

- [ ] Run `npm test -- web/coachPromptOperator.test.ts`. Expect failures because the operator command is missing.
- [ ] Implement Git source reading with `git rev-parse --verify --end-of-options '<ref>^{commit}'` and raw `git show '<commit>:prompts/coach-system.md'`. Validate and hash the bytes before requesting an upload URL. POST the original bytes directly to the issued URL, stage the returned storage ID, and verify the returned fingerprint before reporting success. Output the target and `RevisionMetadata` as JSON.
- [ ] Implement the scoped Convex adapter using the installed CLI. Accept a supplied deployment key only with prefix `dev:<target>|` or `prod:<target>|`, then run `convex run` with that key. Otherwise use the logged-in operator with `convex run --deployment <target>`. Reject relative selectors `dev`, `prod`, and `local`. Clear ambient deployment selectors, derive `https://<target>.convex.cloud`, and check it in each server call. Capture stdout and stderr privately, and print only the projected release result or a fixed error. Surface stale activation errors with a direction to refresh `status` and use a new request ID for a changed submission.
- [ ] Wire commands and document fixture examples in the runbook. `publish` constructs a pass proof and `rollback` constructs a reuse proof. Both map explicit `--expect none` to `null`. Use a stable review identifier such as `gh-run-12345` and point its review record to the evidence. For rollback requiring fresh evidence, evaluate the earlier source again and use `publish` against its staged revision with the new pass proof.
- [ ] Run `npm test -- web/coachPromptOperator.test.ts && npm run lint`. Expect all to pass.
- [ ] Commit the task files as `Add deployment-scoped coaching prompt commands`.

### Task 5. Pin the active revision in the coaching turn

**Files:** Modify `convex/coach.ts`, `convex/coachTurns.ts`, `convex/schema.ts`, `convex/test.setup.ts`, and `convex/coach.test.ts`.

**Interfaces:** Consume `currentPromptActivation`, `readCoachPromptBlob`, `renderCoachPrompt`, and `weekOf`. Extend the new-turn branch of `internal.coachTurns.reserve` to return `{today: string; selection: ModelSelection; prompt: null | {revisionId: Id<"coachPromptRevisions">; storageId: Id<"_storage"> | null}}`. Store `promptRevisionId` with `v.optional(v.id("coachPromptRevisions"))`. `newPilot({initialPrompt?: string | null} = {})` defaults to a synthetic template and uses `null` to create a deployment with no activation.

- [ ] Add tests through `api.coach.sendTurn` with synthetic A and B. Gate the first mocked fetch on an activation of B between the model steps. Set the clock to `2027-01-02T01:00:00Z` for `America/Chicago`. In the missing-file test delete B's blob in the fixture after activation.

  ```ts
  // "a draft, publish and rollback apply at the next new turn"
  expect(systemsForTurnA).toEqual(["A 2027-01-01 2026-W53", "A 2027-01-01 2026-W53"]);
  expect(systemsForNextTurn).toEqual(["B 2027-01-01 2026-W53"]);
  expect(systemsAfterRollback).toEqual(["A 2027-01-01 2026-W53"]);
  expect(pinnedIds).toEqual([revisionA, revisionB, revisionA]);
  // "a missing activated file fails safely and duplicate recovery still works"
  expect(await send()).toEqual({ text: "Chat is temporarily unavailable. Try again later.", failed: true, receipts: [] });
  expect(fetch).not.toHaveBeenCalled();
  expect((await send()).recovered).toBe(true);
  // Add to the failed weekly read test. Keep its exactly-one-save assertion.
  expect(failedToolResult).toEqual({ error: "OPERATION_UNAVAILABLE" });
  ```

- [ ] Run `npm test -- convex/coach.test.ts`. Expect the new revision and tool outcome assertions to fail.
- [ ] Add the synthetic fixture via storage, staging and activation using the configured selection. Give forwarding tests minimal synthetic text and keep the authored content check in Task 1. Extend `reserve` after its duplicate and authorization checks to resolve and persist the revision within the reservation transaction. Return `prompt: null` for empty history. Return a pinned ID with `storageId: null` for a missing revision row.
- [ ] Render the pinned template once before `generateText`, using `ctx.storage.get` and the reservation's local date. Keep the existing finish, receipt, and consent paths. With empty history the migration release uses `instructions(today)` and the legacy tool error text. With a pinned template the tool wrapper returns `{error: "OPERATION_UNAVAILABLE"}` and the authored prompt supplies the guidance. Unreadable storage uses the availability copy and still finishes the turn with `failed: true`. Prompt metadata remains server-side.
- [ ] Run `npm test -- convex/coach.test.ts convex/proposals.test.ts convex/records.test.ts web/Consent.test.tsx && npm run typecheck`. Expect all to pass.
- [ ] Commit the task files as `Pin a private prompt revision to each coaching turn`.

### Task 6. Evaluate and record the hosted candidate

**Files:** Create `scripts/hosted-acceptance/convex/acceptancePrompt.ts`. Modify `scripts/run-hosted-acceptance.mjs`, `scripts/hosted-acceptance-report.mts`, `scripts/hosted-acceptance-report.test.mts`, `web/hostedAcceptanceRunner.test.ts`, `.github/workflows/hosted-acceptance.yml`, `docs/coach-jack-pilot.md`, and `docs/evals.md`.

**Interfaces:** Consume `createPromptOperator`, `activationFields`, and `activateCoachPrompt`. Overlay-only `acceptancePrompt.activateCandidate(args: ActivationInput): Promise<ActivationMetadata>` calls the shared transaction with `{kind: "candidate"}`. `requiredBrowserCasesPassed(suites: Suite[], requiredTitles: readonly string[]): boolean` lives beside `formatPlaywrightReport`. The runner accepts local `--prompt-source <git-ref>` (default `HEAD`) and optional `--review-minutes <1..60>`.

- [ ] Add runner and reporter tests. Use a fake successful Playwright process with a skipped case, then an absent case. Test the exact call order and keep the dependency-free configuration preflight test.

  ```ts
  // "stages and activates the committed candidate before the browser suite"
  expect(events).toEqual(["deploy", "stage", "activateCandidate", "browser"]);
  expect(metadata).toMatchObject({ appCommit, sourceCommit, fingerprint, activationId, gateway: "kilo" });
  // "a skipped or absent required case blocks the browser gate"
  expect(requiredBrowserCasesPassed(skippedSuites, ["shared week"])).toBe(false);
  expect(requiredBrowserCasesPassed([], ["shared week"])).toBe(false);
  expect(requiredBrowserCasesPassed(passedSuites, ["shared week"])).toBe(true);
  expect(reportText).not.toContain("fixture-private");
  ```

- [ ] Run `npm test -- scripts/hosted-acceptance-report.test.mts web/hostedAcceptanceRunner.test.ts`. Expect failures for the absent hosted activation and required-case check.
- [ ] Register the internal candidate function in the copied acceptance overlay. In hosted mode resolve `HEAD` once as `appCommit` and prepare the deployable and Playwright inputs using `git archive` of that commit into the existing temp directory. Run Playwright from the snapshot and default the prompt source to `appCommit`. Keep `--check-config` free of package imports and keep `--verify-staged` usable on local edits.
- [ ] Stage and activate after `convex dev --once` and before running Playwright. After admitting Alice, verify her normal session reports `admitted`. Call `prepareStage`, `stage`, `status`, `activate`, and `activateCandidate` through the normal client and require the Convex public-function visibility rejection. Sign out the check session in `finally`. Print its outcome without session data.
- [ ] Extend the report with deployment, app SHA, prompt source SHA, actual staged fingerprint, revision and activation IDs, gateway `kilo`, configured model and allowed providers, run window, and redacted case outcomes and timings. Require each of the six existing hosted case titles to appear with final status `passed` and require Playwright exit zero. A different model selection or activation in the closing status check yields incomplete evidence. Pass `--prompt-source "$GITHUB_SHA"` in the `main` workflow.
- [ ] Add the optional local review window after automated checks, before invite revocation. Write fictional sign-in details and the dev origin to a mode `0600` file under `.local/` and remove it during cleanup. Document how to complete the applicable rubric cases in that window. For the existing failed-summary case, use Task 5's controlled model sequence with one committed save, a failed read of `2026-W99`, and a summary-only retry for `2026-W51`, as prescribed in `docs/evals.md`. Use the gateway's request time, account, model, and provider metadata to confirm the route exercised. Keep the observed provider route, retention references, outcomes, reviewer and date in the redacted review. Record ambiguous route or missing required evidence as blocked. The operator attests to that reviewed record with `--pass`. [Kilo Request Logs](https://kilo.ai/docs/collaborate/teams/analytics#request-logs)
- [ ] Run `npm test -- scripts/hosted-acceptance-report.test.mts web/hostedAcceptanceRunner.test.ts && npm run verify:acceptance && npm run e2e:pilot -- --list`. Expect the tests and local overlay codegen to pass and six hosted cases to be listed.
- [ ] Commit the task files as `Evaluate committed prompt revisions on hosted acceptance`.

### Task 7. Automate the live prompt check

**Files:** Modify `convex/coach.ts`, `convex/coachPrompts.ts`, `convex/coach.test.ts`, `scripts/coach-prompt-operator.mjs`, `web/coachPromptOperator.test.ts`, and `docs/coach-jack-pilot.md`. Regenerate tracked bindings if they change.

**Interfaces:** Internal `coachPrompts.liveVerificationTarget({ targetUrl, activationId }): Promise<{ revisionId: Id<"coachPromptRevisions">; storageId: Id<"_storage">; fingerprint: string; selection: ModelSelection }>` reads only the current, reviewed activation and verifies its selection still matches runtime configuration. Internal `coach.verifyLivePrompt({ targetUrl, activationId }): Promise<{ activationId: Id<"coachPromptActivations">; revisionId: Id<"coachPromptRevisions">; fingerprint: string }>` checks the stored template and actual model connection. The operator command is `npm run prompt -- verify-live --target <deployment> --expect <activation-id>`. Hosted acceptance continues to exercise the signed-in browser and normal Coach turn. The live check uses a synthetic request with no record, session, chat history, or tools.

- [ ] Add tests that require the current activation, the exact rendered synthetic prompt, the same gateway model/provider preferences as a normal turn, and no tool definitions. Assert a stale activation and an unreadable template produce zero gateway calls. Assert the CLI prints only the returned release metadata and rejects a missing activation.
- [ ] Run `npm test -- convex/coach.test.ts web/coachPromptOperator.test.ts`. Expect failure before the check is implemented.
- [ ] Implement the internal target query and action. Reuse template decoding and rendering, check the exact stored fingerprint, and share the model routing and request-selection check with the normal action. Send a short fixed availability prompt to the current Kilo model. Require a nonempty reply and recheck the activation and selection before returning. Sanitize gateway errors. The action issues no credentials and performs no record writes.
- [ ] Wire the operator command and show how release scripts pass the activation ID from publish output into it. Keep the test account and Google OAuth verification on the disposable hosted suite.
- [ ] Run `npm run verify` and `npm run verify:acceptance`. Expect both to pass, then commit the task files.
- [ ] Deploy this reviewed bridge to the selected live target and run `verify-live` against its published activation. Require passing hosted acceptance and a passing live check before starting cleanup.

### Task 8. Remove the verified migration fallback

**Files:** Modify `convex/coach.ts`, `convex/coach.test.ts`, `package.json`, `biome.json`, `docs/coaching.md`, `docs/progress.md`, `docs/coach-jack-pilot.md`, `CONTRIBUTING.md`, and `README.md`. Delete `convex/coachGuidance.ts`, `scripts/build-coach-guidance.mjs`, and `scripts/coach-prompt-baseline.test.mts`. Regenerate tracked Convex bindings.

**Interfaces:** Consume the operator commands and hosted review from Tasks 4 and 6. Keep `promptRevisionId` optional for historical rows. The final `sendTurn` returns the same availability response from Task 5 when no active revision exists.

- [ ] Run `npm run acceptance:hosted` from the pre-Task-1 app commit to exercise the inline baseline on authorized hosted development. Record the baseline result.
- [ ] Run `npm run acceptance:hosted -- --prompt-source <candidate-sha> --review-minutes 45` from the committed migration release. Record template parity, release rubric outcomes, and the failed-read behavior. Require passing candidate cases and routing evidence before production activation.
- [ ] Deploy the committed migration release to the authorized production target using the pilot runbook's existing release procedure. Check that the deployed rendering and tool behavior match the evaluated app revision and use `status` to obtain the configured selection and current activation.
- [ ] Stage the evaluated source SHA on that exact target. Check the resulting fingerprint against the review, then `publish` using its passing reference, evaluated selection, explicit compatibility confirmation, and observed head. Record the returned revision and activation IDs. Confirm the intended activation through `status` and the automated live check from Task 7. Keep redacted results. Begin cleanup after this verification and hosted acceptance pass.
- [ ] Add final cutover tests using `newPilot({initialPrompt: null})` and a historical terminal turn with no `promptRevisionId`. The historical turn fixture has a saved activity receipt.

  ```ts
  // "a fresh deployment without an active prompt fails before inference"
  expect(await send()).toMatchObject({ failed: true, text: "Chat is temporarily unavailable. Try again later." });
  expect(fetch).not.toHaveBeenCalled();
  // "an old receipt stays recoverable after strict cutover"
  expect(await resendHistorical()).toMatchObject({ recovered: true, receipts: [savedReceipt] });
  expect(fetch).not.toHaveBeenCalled();
  ```

- [ ] Run `npm test -- convex/coach.test.ts`. Expect the no-active availability assertion to fail while the inline fallback exists.
- [ ] Remove inline rendering and the legacy tool error variant from `convex/coach.ts`. Remove the extractor, generated module, temporary parity test, `guidance` and `guidance:check` scripts, and the Biome exclusions for the generated module and both docs. Format `docs/coaching.md` and `docs/progress.md` through Biome. Update the runbook and contributor instructions so new live deployments stage and activate an approved revision before serving Coach, and the two documents can be edited independently.
- [ ] Regenerate Convex bindings locally with `npx convex codegen --typecheck enable`.
- [ ] Run `npm run verify && npm run verify:acceptance && npm run e2e:pilot -- --list`. Expect all local checks to pass.
- [ ] Commit the task files as `Require an active coaching prompt revision`.
- [ ] Run hosted acceptance on the committed cleanup release. Require passing evidence before deploying that commit.
- [ ] Deploy the cleanup release to the authorized production target. Confirm the active revision with the automated live check.
