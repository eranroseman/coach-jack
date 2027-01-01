import {
  nextCapture,
  validateCapture,
  loadPromptBrowser,
  type CapturedTurn,
} from "./prompt-evals.mts";
import type { Page } from "@playwright/test";
import { weekOf } from "../convex/domain/isoCalendar.ts";

import { isDeepStrictEqual as equal } from "node:util";
import { z } from "zod";

const reference = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const model = z.string().regex(/^[A-Za-z0-9._/-]{1,256}$/);
const statusSchema = z.object({
  activationId: reference,
  revisionId: reference,
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  selection: z.object({
    model,
    providers: z.array(z.string().regex(/^[A-Za-z0-9._-]{1,128}$/)).min(1),
  }),
});
export type ConsentPromptStatus = z.infer<typeof statusSchema>;
export type ConsentInput = {
  appCommit: string;
  revisionId: string;
  fingerprint: string;
  baseline: ConsentPromptStatus;
  alternateModel?: string;
};
const passing = {
  sessionsPaused: 2,
  sessionsRenewed: 2,
  pausedCaptureCount: 0,
  receiptCount: 1,
  savedRowDelta: 1,
  oldContinuationCount: 0,
  freshTurnOnAlternate: true,
};
export type ConsentChecks = typeof passing;
export type ConsentOperations = {
  readModelSetting(): Promise<string | undefined>;
  setModelSetting(value: string | undefined): Promise<void>;
  readPromptStatus(): Promise<ConsentPromptStatus>;
  activate(
    revisionId: string,
    expectedActivationId: string,
  ): Promise<ConsentPromptStatus>;
  exercise(
    switchToAlternate: () => Promise<ConsentPromptStatus>,
  ): Promise<ConsentChecks>;
  purge(): Promise<boolean>;
};
type ConsentCode =
  | "CONSENT_MODEL_UNAVAILABLE"
  | "CONSENT_OPENING_UNAVAILABLE"
  | "CONSENT_CHECK_FAILED"
  | "RESTORATION_FAILED"
  | "CLEANUP_UNCONFIRMED";
export type ConsentResult = {
  status: "passed" | "blocked" | "failed";
  code?: ConsentCode;
  caseFailure?: "CONSENT_CHECK_FAILED";
  restorationFailure?: "RESTORATION_FAILED";
  restored: boolean;
  purged: boolean;
  checks?: ConsentChecks;
  opening?: ConsentPromptStatus;
  alternate?: ConsentPromptStatus;
  restoration?: ConsentPromptStatus;
  // Each ID is recorded after its completed, correlated model response.
  completedResponses?: { opening: string; alternate?: string };
};

export function distinctConsentModel(alternate: unknown, baseline: string) {
  return model.safeParse(alternate).success && alternate !== baseline;
}
function requireMatch(condition: boolean): asserts condition {
  if (!condition) throw Error("Consent check failed.");
}
export async function runHostedConsent(
  input: ConsentInput,
  ops: ConsentOperations,
): Promise<ConsentResult> {
  const { baseline, alternateModel, revisionId, fingerprint } = input;
  if (
    !alternateModel ||
    !distinctConsentModel(alternateModel, baseline.selection.model)
  )
    return {
      status: "blocked",
      code: "CONSENT_MODEL_UNAVAILABLE",
      restored: false,
      purged: false,
    };
  const result: ConsentResult = {
    status: "failed",
    code: "CONSENT_CHECK_FAILED",
    restored: false,
    purged: false,
  };
  const readHead = async () => statusSchema.parse(await ops.readPromptStatus());
  let original: string | undefined;
  let attempted = false;
  let exerciseStarted = false;
  try {
    original = await ops.readModelSetting();
    result.opening = await readHead();
    requireMatch(
      /^[a-f0-9]{40}$/.test(input.appCommit) &&
        equal(result.opening, baseline) &&
        baseline.revisionId === revisionId &&
        baseline.fingerprint === fingerprint &&
        (!original || original === baseline.selection.model),
    );
    exerciseStarted = true;
    result.checks = await ops.exercise(async () => {
      requireMatch(!attempted && equal(await readHead(), baseline));
      result.completedResponses = { opening: baseline.activationId };
      attempted = true; // A timeout can arrive after either scoped write commits.
      await ops.setModelSetting(alternateModel);
      requireMatch((await ops.readModelSetting()) === alternateModel);
      const activation = await ops.activate(revisionId, baseline.activationId);
      const read = await readHead();
      requireMatch(
        equal(read, activation) &&
          activation.activationId !== baseline.activationId &&
          equal(read, {
            ...baseline,
            activationId: activation.activationId,
            selection: { ...baseline.selection, model: alternateModel },
          }),
      );
      result.alternate = read;
      return read;
    });
    requireMatch(
      !!result.alternate &&
        equal(result.checks, passing) &&
        equal(await readHead(), result.alternate) &&
        (await ops.readModelSetting()) === alternateModel,
    );
    result.completedResponses = {
      opening: baseline.activationId,
      alternate: result.alternate.activationId,
    };
    result.status = "passed";
    delete result.code;
  } catch {
    // opening is assigned only after both readbacks, including a confirmed unset setting.
    if (!result.opening) {
      result.status = "blocked";
      result.code = "CONSENT_OPENING_UNAVAILABLE";
    } else if (exerciseStarted) {
      result.caseFailure = "CONSENT_CHECK_FAILED";
    }
  } finally {
    try {
      if (exerciseStarted) {
        // Both writes can commit before the CLI reports a timeout. Continue to read
        // back the actual setting and head even when a write's reply was lost.
        if (attempted) await ops.setModelSetting(original).catch(() => {});
        const settingRestored = (await ops.readModelSetting()) === original;
        const current = await readHead();
        let expected = current;
        if (attempted && settingRestored && !equal(current, baseline)) {
          expected = await ops
            .activate(revisionId, current.activationId)
            .catch(readHead);
        }
        const restored = await readHead();
        if (
          !settingRestored ||
          !equal(restored, expected) ||
          !equal(restored, {
            ...baseline,
            activationId: restored.activationId,
          }) ||
          (await ops.readModelSetting()) !== original
        ) {
          result.status = "failed";
          result.code = "RESTORATION_FAILED";
          result.restorationFailure = "RESTORATION_FAILED";
        } else {
          result.restored = true;
          result.restoration = restored;
        }
      }
    } catch {
      result.status = "blocked";
      result.code = "CLEANUP_UNCONFIRMED";
    } finally {
      try {
        result.purged = (await ops.purge()) === true;
      } catch {
        result.purged = false;
      }
      if (!result.purged) {
        result.status = "blocked";
        result.code = "CLEANUP_UNCONFIRMED";
      }
    }
  }
  return result;
}

type ConsentSession = {
  baseUrl: string;
  account: { username: string; password: string };
  accountId: string;
  opening: ConsentPromptStatus;
  invoke(name: string, args: object): unknown;
};

export async function exerciseHostedConsent(
  session: ConsentSession,
  switchToAlternate: () => Promise<ConsentPromptStatus>,
): Promise<ConsentChecks> {
  const { withPrivateBrowser } = await loadPromptBrowser();
  const { expect } = await import("@playwright/test");
  const {
    activityReceipts,
    claimsCompletedSave,
    createCoachingRecord,
    coachReplySucceeded,
    openWeek,
    saveReviewedActivities,
    signIn,
  } = await import("../e2e/fixtures/record.ts");
  const { accountId, opening, invoke } = session;
  const today = new Date().toISOString().slice(0, 10);
  const facts = () =>
    z
      .object({
        recordId: reference,
        summary: z.object({ totalActivities: z.number().int().nonnegative() }),
      })
      .parse(
        invoke("acceptanceEvidence:snapshot", {
          accountId,
          week: weekOf(today),
          asOf: today,
        }),
      );
  const captures = () =>
    invoke("acceptanceEvidence:read", { accountId }) as CapturedTurn[];
  const composer = (page: Page) =>
    page.getByRole("textbox", { name: "Message" });
  const reply = (page: Page) =>
    page.getByRole("log").locator('[data-author="assistant"]');
  const disclosure = async (page: Page, head: ConsentPromptStatus) => {
    const panel = page.getByRole("region", {
      name: /Your private coaching record|Enable chat with Coach Jack|Review your chat settings/,
    });
    const labels: Record<string, string> = {
      "amazon-bedrock": "Amazon Bedrock",
      azure: "Azure",
      "google-vertex": "Google Vertex",
    };
    const providers = new Intl.ListFormat("en", { type: "disjunction" }).format(
      head.selection.providers.map((id) => labels[id] ?? id),
    );
    await expect(
      panel.getByText(
        `Coach Jack requests ${head.selection.model} through ${providers} only.`,
        { exact: true },
      ),
    ).toBeVisible({ timeout: 15000 });
  };
  async function send(page: Page, message: string) {
    await composer(page).fill(message);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    requireMatch(await coachReplySucceeded(page, 0, "initial", 120000));
    await expect(reply(page)).toHaveCount(1);
    const text = (await reply(page).innerText())
      .replace(/^Coach Jack/, "")
      .trim();
    requireMatch(!!text);
    return text;
  }
  return withPrivateBrowser(async (browser, signal) => {
    const cancel = () => {
      void browser.close().catch(() => {});
    };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const newSession = async () => {
        const context = await browser.newContext({ timezoneId: "UTC" });
        context.setDefaultTimeout(15_000);
        return signIn(context, new URL(session.baseUrl), session.account);
      };
      const first = await newSession();
      await expect(
        first.getByRole("button", { name: "Start my coaching record" }),
      ).toBeVisible({ timeout: 15000 });
      const bundled = await first.getByText(/Kilo AI Gateway/).isVisible();
      if (bundled) await disclosure(first, opening);
      await createCoachingRecord(first, "UTC");
      const second = await newSession();
      for (const page of [first, second]) {
        await page.getByRole("link", { name: "Coach", exact: true }).click();
        if (!bundled) {
          await disclosure(page, opening);
          await expect(composer(page)).toHaveCount(0);
        }
      }
      requireMatch(captures().length === 0);
      if (!bundled)
        await second
          .getByRole("button", { name: "Agree and open chat" })
          .click();
      for (const page of [first, second])
        await expect(composer(page)).toBeEditable({ timeout: 15000 });
      const before = facts(),
        prior = captures();
      requireMatch(prior.length === 0 && before.summary.totalActivities === 0);
      const answer = await send(
        first,
        `I completed a 10-minute walk today, ${today}. Please log it and then tell me my total activity minutes this week after saving it.`,
      );
      const draft = first.getByRole("region", { name: "Activity log draft" });
      await expect(draft.locator("fieldset")).toHaveCount(1);
      await expect(draft.getByLabel("Date", { exact: true })).toHaveValue(
        today,
      );
      requireMatch(
        !claimsCompletedSave(answer) &&
          facts().summary.totalActivities === before.summary.totalActivities,
      );
      const accepted = captures();
      const old = nextCapture(prior, accepted, accountId, before.recordId);
      requireMatch(
        validateCapture(accepted, opening.revisionId) &&
          old.steps.every(
            (step) =>
              step.phase === "initial" &&
              step.tools.every((tool) => tool.code === "ok"),
          ) &&
          old.steps.some((step) =>
            step.tools.some((tool) => tool.name === "draftActivities"),
          ),
      );
      const { recordId, conversationId, turnId } = old;
      requireMatch(
        invoke("acceptanceEvidence:pendingConsentRead", {
          accountId,
          recordId,
          conversationId,
          turnId,
        }) === true,
      );
      signal.throwIfAborted();
      const alternate = await switchToAlternate();
      let sessionsPaused = 0,
        sessionsRenewed = 0;
      for (const page of [first, second]) {
        await disclosure(page, alternate);
        await expect(composer(page)).toHaveCount(0);
        await expect(
          page.getByRole("button", { name: "Send", exact: true }),
        ).toHaveCount(0);
        await openWeek(page, 15_000);
        await page.getByRole("link", { name: "Coach", exact: true }).click();
        await disclosure(page, alternate);
        sessionsPaused++;
      }
      await saveReviewedActivities(first, 1);
      const receiptCount = await activityReceipts(first).count();
      const afterSave = facts();
      const savedRowDelta =
        afterSave.summary.totalActivities - before.summary.totalActivities;
      requireMatch(afterSave.recordId === recordId && savedRowDelta === 1);
      const paused = captures();
      requireMatch(equal(paused, accepted)); // Includes both contexts' reservations, even if no step finished.
      const pausedCaptureCount =
        paused.flatMap((row) => row.steps).length -
        accepted.flatMap((row) => row.steps).length;
      await second
        .getByRole("button", { name: "Agree and continue chatting" })
        .click();
      for (const page of [first, second]) {
        await expect(composer(page)).toBeEditable({ timeout: 15_000 });
        await expect(
          page.getByRole("heading", { name: "Review your chat settings" }),
        ).toHaveCount(0);
        sessionsRenewed++;
      }
      requireMatch(equal(captures(), accepted));
      signal.throwIfAborted();
      await send(
        second,
        "Give me one brief idea for making tomorrow’s walk enjoyable.",
      );
      const final = captures();
      const fresh = nextCapture(accepted, final, accountId, recordId);
      const freshTurnOnAlternate =
        validateCapture(final, alternate.revisionId) &&
        fresh.conversationId !== old.conversationId &&
        fresh.steps.every(
          (step) =>
            step.phase === "initial" &&
            step.tools.every((tool) => tool.code === "ok"),
        );
      const oldContinuationCount = final
        .find(
          (row) =>
            row.turnId === old.turnId &&
            row.conversationId === old.conversationId,
        )!
        .steps.filter((step) => step.phase === "continuation").length;
      await expect(first.locator('[data-continuation="complete"]')).toHaveCount(
        0,
      );
      await expect(
        first.getByRole("button", { name: "Retry answer" }),
      ).toHaveCount(0);
      requireMatch(equal(facts(), afterSave));
      return {
        sessionsPaused,
        sessionsRenewed,
        pausedCaptureCount,
        receiptCount,
        savedRowDelta,
        oldContinuationCount,
        freshTurnOnAlternate,
      };
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  });
}
