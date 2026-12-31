# Hosted Browser Evidence Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Preserve a final browser failure and identify missing proof in both prompt comparisons and release rehearsals.

**Architecture:** The browser report module interprets required final attempts once. The runner gives both callers the redacted observations before raising a browser error. Each caller checks candidate identity, closing readback and cleanup independently of the strict release verifier.

**Tech Stack:** Node.js 24, TypeScript, Playwright JSON, Vitest.

**Spec:** [Browser evidence](../specs/2026-12-31-coach-and-acceptance-design.md#browser-evidence)

## Global Constraints

- Use Node.js 24 and the existing lockfile.
- Use fictional accounts and disposable records.
- Keep coaching data, captured model requests and replies, credentials and browser session files out of Git and review artifacts.
- Keep the existing access checks, independent release verification and cleanup requirements. No live deployment, production data, new provider binding or prompt change is needed to verify these changes.
- Keep the strict release format unchanged. Local smoke may judge the final status without a duration.

## Review Focus

1. A failed final attempt survives an absent or empty neighboring result. Test `comparison keeps a failure beside a gap` in Task 2.
2. A timeout with no usable duration retains its status and timing gap. Test `untimed failures survive` in Task 1.
3. Retries, duplicate tests and missing titles have distinct meanings. Test `only the final required attempt counts` in Task 1.
4. An unknown status, optional title or attachment cannot reach diagnostics. Test `only known titles and reasons survive` in Task 1.
5. Unverified identity, closing readback or cleanup blocks qualification while retaining the failure. Test `rehearsal preserves failures through teardown` in Task 2.

---

## File map

| Files                                                                               | Responsibility                                                                          |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `scripts/hosted-acceptance-report.mts`, `scripts/hosted-acceptance-report.test.mts` | Classify final attempts, redact diagnostics and separate usable rows from missing proof |
| `scripts/run-hosted-acceptance.mjs`                                                 | Deliver observations before throwing, retain the existing evidence gate                 |
| `scripts/browser-report-fixture.mts`                                                | Share one disposable fake Playwright run between both test suites                       |
| `scripts/compare-hosted-prompts.mts`, `scripts/compare-hosted-prompts.test.mts`     | Qualify each comparison arm and the pair                                                |
| `scripts/rehearsal-evidence.mts`, `scripts/release-rehearsal.test.mts`              | Carry the diagnostic through cleanup and final reporting                                |
| `scripts/hosted-release-evidence.test.mts`                                          | Pin the independent strict format                                                       |

This plan can run independently. Serialize edits to `scripts/run-hosted-acceptance.mjs` with the prompt evaluation plan and rerun both plans' checks after integration.

### Task 1: Separate failures from gaps in the report module

**Files:**

- Modify: `scripts/hosted-acceptance-report.mts`
- Test: `scripts/hosted-acceptance-report.test.mts`, `scripts/hosted-release-evidence.test.mts`

**Interfaces:**

- Consumes: `requiredCasesPassed(required: readonly string[], results: readonly { id: string, status: string | undefined }[]): boolean`, the existing `Suite`, `HostedCase` and `hostedCaseStatuses`.
- Produces: `assessBrowserCases(suites: Suite[], required: readonly string[], observeCases?: (rows: readonly HostedCase[], diagnostic: BrowserDiagnostic) => void): { passed: boolean, retries: number, lines: string[], cases: HostedCase[] | null, diagnostic: BrowserDiagnostic }`. Export the types below.

```ts
type GapReason =
  | "missing"
  | "duplicate"
  | "invalid-status"
  | "invalid-duration"
  | "skipped"
  | "interrupted";
type BrowserDiagnostic = {
  failures: { id: string; status: "failed" | "timedOut" }[];
  gaps: { id: string; reason: GapReason }[];
};
```

- [ ] **Step 1: Add failing report and release tests**

Lift the existing `spec(title, ...results)` builder in the report tests to file scope, typed with the report's test result shape. Give the existing unknown-status equality assertion the new diagnostic field. Add the final test below to the release tests with their existing `valid` and `expected` fixtures.

```ts
test("untimed failures survive", () => {
  for (const duration of [undefined, -1, NaN, Infinity]) {
    const a = assessBrowserCases(
      [{ specs: [spec("week", { status: "timedOut", duration })] }],
      ["week"],
    );
    expect(a).toMatchObject({
      passed: false,
      cases: null,
      diagnostic: {
        failures: [{ id: "week", status: "timedOut" }],
        gaps: [{ id: "week", reason: "invalid-duration" }],
      },
    });
  }
});
test("only the final required attempt counts", () => {
  const pass = { status: "passed", duration: 0 };
  const retry = spec("week", { status: "failed", duration: 1 }, pass);
  const a = assessBrowserCases(
    [{ specs: [retry, spec("week", pass)] }],
    ["week", "login"],
  );
  expect(a).toMatchObject({
    passed: false,
    retries: 1,
    diagnostic: {
      failures: [],
      gaps: [
        { id: "week", reason: "duplicate" },
        { id: "login", reason: "missing" },
      ],
    },
  });
});
test.each(["skipped", "interrupted"])(
  "%s leaves a gap without a failure",
  (status) => {
    const a = assessBrowserCases(
      [{ specs: [spec("week", { status, duration: 3 })] }],
      ["week"],
    );
    expect(a.passed).toBe(false);
    expect(a.diagnostic).toEqual({
      failures: [],
      gaps: [{ id: "week", reason: status }],
    });
  },
);
test("only known titles and reasons survive", () => {
  const raw = {
    status: "fixture-private",
    duration: 2,
    attachments: [{ name: "fixture-private" }],
  };
  const a = assessBrowserCases(
    [{ specs: [spec("week", raw), spec("fixture-private", raw)] }],
    ["week"],
  );
  expect(a.diagnostic).toEqual({
    failures: [],
    gaps: [{ id: "week", reason: "invalid-status" }],
  });
  expect(JSON.stringify(a)).not.toContain("fixture-private");
});
test("release rejects browser diagnostics", () => {
  expect(() =>
    verifyHostedEvidence(
      { ...valid, browserDiagnostic: { failures: [], gaps: [] } },
      expected,
    ),
  ).toThrow();
});
```

- [ ] **Step 2: Verify red**

Run `npm test -- scripts/hosted-acceptance-report.test.mts scripts/hosted-release-evidence.test.mts`. Expect missing diagnostics in the report tests and the existing strict schema to reject the extra field.

- [ ] **Step 3: Implement the assessment in `scripts/hosted-acceptance-report.mts`**

Use the Task 1 signature. Inspect each required test's last attempt, count earlier attempts as retries and ignore optional titles. Retain final failures and timeouts before validating timing. Group gaps in manifest order, deduplicating identical reasons per title. Absent titles and empty results give `missing`. Flag repeated tests even across nested suites. Skipped and interrupted results each have their own reason. For an unknown status report `invalid-status`. Validate duration only on recognized statuses. Omit raw unknown statuses and invalid timings from lines. Keep the existing allowlisted annotation projection.

Send the observer only recognized rows with finite nonnegative durations and the diagnostic. Keep the existing smoke verdict independent of duration. Retain `cases: null` for unusable rows and the exact-inventory check before collection. Keep the strict verifier unchanged.

- [ ] **Step 4: Verify green**

Run `npm test -- scripts/hosted-acceptance-report.test.mts scripts/hosted-release-evidence.test.mts scripts/local-acceptance.test.mts web/hostedAcceptanceRunner.test.ts` and `npm run typecheck`. Expect all tests to pass and no type errors.

- [ ] **Step 5: Commit**

```bash
git add scripts/hosted-acceptance-report.mts scripts/hosted-acceptance-report.test.mts scripts/hosted-release-evidence.test.mts
git commit -m "Distinguish final browser failures from missing evidence"
```

### Task 2: Preserve the same facts through comparison and rehearsal

**Files:**

- Modify: `scripts/run-hosted-acceptance.mjs`, `scripts/compare-hosted-prompts.mts`, `scripts/rehearsal-evidence.mts`
- Create: `scripts/browser-report-fixture.mts` for tests only
- Test: `scripts/compare-hosted-prompts.test.mts`, `scripts/release-rehearsal.test.mts`

**Interfaces:**

- Consumes: Task 1's `assessBrowserCases` and `BrowserDiagnostic`. Keep `browserSmoke(directory: string, env: NodeJS.ProcessEnv, executable?: string, baseline?: string[], options?: { workers?: 1 | 2, observeCases?: (rows: readonly HostedCase[], diagnostic: BrowserDiagnostic) => void, collectEvidence?: (rows: HostedCase[], titles: string[]) => void }): Promise<string[]>`.
- Produces: `requiredBrowserCases: readonly string[]` on `PromptPairInput` and `browserDiagnostic?: BrowserDiagnostic` on `PromptArmResult` and the redacted `PromptArmEvidence`. Keep `compareHostedPrompts(input: PromptPairInput, runArm: (input: PromptArmInput) => Promise<PromptArmResult>, verify?: typeof verifyPromptEvidence): Promise<PromptPairResult>`.
- Produces: Extend `hostedDiagnostic`'s existing input with `browserDiagnostic?: BrowserDiagnostic` and `identityVerified?: boolean`. Retain the existing return fields and add `browserDiagnostic?: BrowserDiagnostic`.

- [ ] **Step 1: Exercise the runner through both callers**

In `scripts/browser-report-fixture.mts`, export `mixedReport(empty: boolean, duration?: number): Promise<{ cases: HostedCase[], diagnostic: BrowserDiagnostic, published: boolean }>`. Reuse the disposable fake executable pattern from `scripts/release-rehearsal.test.mts`, including the dynamic runner import and directory cleanup. Run the real `browserSmoke` with an observer and collection spy. Require `login` and `week`, fail `login` with the supplied duration (omit it by default) and a synthetic `fixture-private` error, and give `week` empty results when `empty` is true or omit it otherwise. Assert rejection before returning the observed facts. Set `requiredBrowserCases: ["login", "week"]` in the comparison tests’ `beforeAll` input. Pass `identityVerified: true, closing: "passed"` in both existing timed-row tests. In the `rehearsal-result.json` test pass the diagnostic from `const { diagnostic: browserDiagnostic } = await mixedReport(true, 10)` into `hostedDiagnostic` and assert `expect(result.diagnostics[0].browserDiagnostic).toEqual(browserDiagnostic)`.

```ts
test("comparison keeps a failure beside a gap", async () => {
  for (const empty of [false, true]) {
    const { diagnostic, published } = await mixedReport(empty);
    expect(published).toBe(false);
    for (const [closing, cleanup, revisionId, expected] of [
      ["passed", "confirmed", "revision", "failed"],
      ["failed", "confirmed", "revision", "failed"],
      ["blocked", "confirmed", "revision", "blocked"],
      ["passed", "unconfirmed", "revision", "blocked"],
      ["passed", "confirmed", undefined, "blocked"],
    ] as const) {
      const pair = await compareHostedPrompts(input, async (request) => ({
        ...arm(request),
        browser: "blocked",
        browserDiagnostic: diagnostic,
        closing,
        cleanup,
        revisionId,
      }));
      expect(pair.baseline).toMatchObject({
        browser: "failed",
        browserDiagnostic: {
          failures: [{ id: "login", status: "failed" }],
          gaps: [
            { id: "login", reason: "invalid-duration" },
            { id: "week", reason: "missing" },
          ],
        },
      });
      expect(pair.baseline?.status).toBe(expected);
      expect(pair.status).toBe(expected);
      expect(JSON.stringify(pair)).not.toContain("fixture-private");
    }
  }
});
test("a timed failure survives an empty neighboring result", async () => {
  const { cases, diagnostic, published } = await mixedReport(true, 10);
  expect(cases).toEqual([{ id: "login", status: "failed", durationMs: 10 }]);
  expect(published).toBe(false);
  const pair = await compareHostedPrompts(input, async (request) => ({
    ...arm(request),
    browser: "blocked",
    browserDiagnostic: diagnostic,
  }));
  expect(pair.status).toBe("failed");
  expect(pair.baseline?.browserDiagnostic?.gaps).toEqual([
    { id: "week", reason: "missing" },
  ]);
});
test("one unverified arm blocks the pair without erasing a failure", async () => {
  const { diagnostic } = await mixedReport(true);
  const pair = await compareHostedPrompts(input, async (request) => ({
    ...arm(request),
    browser: "blocked",
    browserDiagnostic: diagnostic,
    activationId:
      request.promptSource === input.baselineSource ? "activation" : undefined,
  }));
  expect(pair.baseline?.status).toBe("failed");
  expect(pair.revised?.browser).toBe("failed");
  expect(pair.status).toBe("blocked");
});
test("rehearsal preserves failures through teardown", async () => {
  const { cases, diagnostic, published } = await mixedReport(true);
  expect(published).toBe(false);
  expect(cases).toEqual([]);
  const verified = {
    cases,
    browserDiagnostic: diagnostic,
    identityVerified: true,
    cleanup: "confirmed",
  } as const;
  expect(hostedDiagnostic({ ...verified, closing: "blocked" }).outcome).toBe(
    "blocked",
  );
  expect(hostedDiagnostic({ ...verified, closing: "failed" }).outcome).toBe(
    "failed",
  );
  for (const identityVerified of [true, false]) {
    for (const cleanup of ["confirmed", "unconfirmed"] as const) {
      const row = hostedDiagnostic({
        cases,
        browserDiagnostic: diagnostic,
        identityVerified,
        cleanup,
        closing: "passed",
      });
      expect(row.browserDiagnostic?.failures).toEqual([
        { id: "login", status: "failed" },
      ]);
      expect(row.browserDiagnostic?.gaps).toContainEqual({
        id: "week",
        reason: "missing",
      });
      expect(row.outcome).toBe(
        identityVerified && cleanup === "confirmed" ? "failed" : "blocked",
      );
      expect(JSON.stringify(row)).not.toContain("fixture-private");
    }
  }
});
```

- [ ] **Step 2: Verify red**

Run `npm test -- scripts/compare-hosted-prompts.test.mts scripts/release-rehearsal.test.mts`. Expect the comparison to discard the failure and rehearsal to omit the diagnostic.

- [ ] **Step 3: Connect the existing observer in `scripts/run-hosted-acceptance.mjs`**

Subscribe for comparison and rehearsal. In the `evaluateCandidate` browser callback, set `rehearsal.identityVerified` only after `openCandidate` succeeds and the observed deployment, app commit and source match the requested ones. Keep the existing `onClosing` readback. Assign the diagnostic to the active result and preserve timed rows in `rehearsal.cases`. Pass the pinned manifest from `readRequiredTitles(root)` into `compareHostedPrompts`. Remove `HostedBrowserFailure` and classification from nullable rows. Keep process exit, exact title inventory, complete timings and independent verification as gates to publishing. A process error by itself cannot establish an observed failed case. Keep closing readback and cleanup running after browser errors.

- [ ] **Step 4: Apply qualification rules in both reporting modules**

In `scripts/compare-hosted-prompts.mts`, rebuild the diagnostic from required titles and allowed statuses and reasons only. Ignore extra properties. Keep the pinned list on `PromptPairInput` and pass it into `assessArm` via the existing `Pick` parameter. Observed failures set `browser` to `failed`. Gaps alone keep it `blocked`. Only the existing verified success path may set `passed`. In `scripts/rehearsal-evidence.mts`, use the same failure fact alongside backfill, closing and cleanup outcomes. Keep the diagnostic in the final rehearsal report.

Use `hasOpening(arm: PromptArmResult): boolean` in the comparison module to require valid deployment, revision, activation, source, app commit, fingerprint and model selection. Check raw observations before defaulting fields from the request. Apply missing opening proof, unavailable closing proof and unconfirmed cleanup as blockers on both arm and pair even if the other arm failed. Apply the same precedence in `hostedDiagnostic`. Keep observed mismatches as failures and leave the existing coaching inventory and run attempt checks intact.

- [ ] **Step 5: Verify green**

Run `npm test -- scripts/hosted-acceptance-report.test.mts scripts/hosted-release-evidence.test.mts scripts/compare-hosted-prompts.test.mts scripts/release-rehearsal.test.mts scripts/local-acceptance.test.mts web/hostedAcceptanceRunner.test.ts` then `npm run verify`. Expect passing suites and exit code 0 for formatting, lint, tests, typecheck and build.

- [ ] **Step 6: Commit**

```bash
git add scripts/browser-report-fixture.mts scripts/run-hosted-acceptance.mjs scripts/compare-hosted-prompts.mts scripts/compare-hosted-prompts.test.mts scripts/rehearsal-evidence.mts scripts/release-rehearsal.test.mts
git commit -m "Preserve browser failures and gaps across hosted qualification"
```
