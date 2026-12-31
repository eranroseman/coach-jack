import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type {
  ProgressRange,
  ProjectedStep,
} from "./hosted-acceptance/convex/acceptanceProjection.ts";

import {
  observedCoverage,
  requiredCaseIds,
  type CaseId,
} from "./prompt-case-coverage.mts";
export { requiredCaseIds, type CaseId } from "./prompt-case-coverage.mts";
export function validateCaseAssignments(ids: readonly string[]) {
  const ordered = [...ids].sort();
  return (
    ordered.length === requiredCaseIds.length &&
    requiredCaseIds.every((id, i) => ordered[i] === id)
  );
}

export type TurnKey = {
  recordId: string;
  conversationId: string;
  turnId: string;
};
export type CapturedTurn = TurnKey & {
  accountId: string;
  revisionId: string;
  steps: ProjectedStep[];
};
export type PromptObservation = {
  caseId: CaseId;
  turn: number;
  user: string;
  assistant: string;
  writes: number;
  steps: ProjectedStep[];
  assertions: boolean[];
  facts: Record<string, unknown>;
};
export type EvalContext = {
  candidate: {
    revisionId: string;
    appCommit: string;
    fingerprint: string;
    model: string;
  };
  fixtures: Map<string, string>;
  onObservations?: (rows: readonly PromptObservation[]) => Promise<void>;
  onCapture?: (rows: readonly CapturedTurn[]) => void;
  baseUrl: string;
  accounts: Record<string, { username: string; password: string }>;
  invoke: (name: string, args: object) => unknown;
};

function complete(steps: ProjectedStep[]) {
  return (
    steps.length > 0 &&
    steps.every(
      (step, i) =>
        step.ordinal === i + 1 &&
        !!step.responseId &&
        (i === steps.length - 1
          ? step.finish === "stop" && step.tools.length === 0
          : step.finish === "tool-calls" && step.tools.length > 0) &&
        step.tools.every(
          (tool) => tool.name !== "unknown" && tool.code !== "missing",
        ),
    )
  );
}
function completeTurn(steps: ProjectedStep[]) {
  const continuationStart = steps.findIndex(
    (step) => step.phase === "continuation",
  );
  const initial =
    continuationStart === -1 ? steps : steps.slice(0, continuationStart);
  if (
    !initial.every(
      (step) => step.phase === undefined || step.phase === "initial",
    ) ||
    !complete(initial)
  )
    return false;
  if (continuationStart === -1) return true;

  const continuation = steps.slice(continuationStart);
  return (
    continuation.every((step) => step.phase === "continuation") &&
    complete(continuation)
  );
}

function key(row: TurnKey) {
  return JSON.stringify([row.recordId, row.conversationId, row.turnId]);
}
export function validateCapture(rows: CapturedTurn[], revisionId: string) {
  const ids = rows.flatMap((row) => row.steps.map((step) => step.responseId));
  return (
    rows.length > 0 &&
    new Set(ids).size === ids.length &&
    new Set(rows.map(key)).size === rows.length &&
    rows.every(
      (row) =>
        row.accountId &&
        row.recordId &&
        row.conversationId &&
        row.turnId &&
        row.revisionId === revisionId &&
        completeTurn(row.steps),
    )
  );
}

export function nextCapture(
  before: CapturedTurn[],
  after: CapturedTurn[],
  accountId: string,
  recordId: string,
  conversationId?: string,
) {
  const old = new Map(before.map((row) => [key(row), row]));
  const added = after.filter((row) => !old.has(key(row)));
  const [row] = added;
  if (
    added.length !== 1 ||
    after.length !== before.length + 1 ||
    !before.every((prior) =>
      after.some((current) => isDeepStrictEqual(current, prior)),
    ) ||
    row.accountId !== accountId ||
    row.recordId !== recordId ||
    !row.turnId ||
    !row.conversationId ||
    (conversationId !== undefined && conversationId !== row.conversationId)
  )
    throw new Error("Ambiguous authenticated turn.");
  return row;
}

export function reviewedCapture(
  prior: CapturedTurn[],
  row: CapturedTurn,
  after: CapturedTurn[],
  continuation?: Route,
) {
  if (
    !validateCapture(after, row.revisionId) ||
    after.length !== prior.length + 1 ||
    !prior.every((old) =>
      after.some((current) => isDeepStrictEqual(current, old)),
    )
  )
    return false;
  const current = after.find((candidate) => key(candidate) === key(row));
  if (
    !current ||
    !isDeepStrictEqual(
      { ...current, steps: current.steps.slice(0, row.steps.length) },
      row,
    )
  )
    return false;
  const appended = current.steps.slice(row.steps.length);
  return continuation
    ? appended.length > 0 &&
        appended.every((step) => step.phase === "continuation") &&
        matchesRoute(appended, continuation)
    : appended.length === 0;
}

export function retryOutcome(directory: string): CheckStatus {
  const name = "a failed summary read retries with the saved untimed activity";
  const temp = mkdtempSync(join(tmpdir(), "retry-"));
  const file = join(temp, "result.json");
  try {
    const result = spawnSync(
      process.execPath,
      [
        join(directory, "node_modules/vitest/vitest.mjs"),
        "run",
        "convex/coach.test.ts",
        "-t",
        name,
        "--reporter=json",
        "--outputFile",
        file,
      ],
      { cwd: directory, env: { PATH: process.env.PATH }, stdio: "ignore" },
    );
    const report = JSON.parse(readFileSync(file, "utf8"));
    if (report.testResults.length !== 1) return "blocked";
    const selected = report.testResults[0].assertionResults.filter(
      (row: { title: string }) => row.title === name,
    );
    if (selected.length !== 1) return "blocked";
    if (selected[0].status === "failed") return "failed";
    return result.status === 0 &&
      report.numPassedTests === 1 &&
      selected[0].status === "passed"
      ? "passed"
      : "blocked";
  } catch {
    return "blocked";
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function markDates(text: string) {
  return text
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, "DATE")
    .replace(
      /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2}(?:\s*[-–]\s*\d{1,2})?\b/gi,
      "DATE",
    );
}

// Accept one explicit result. A preceding save receipt may name the single
// 20-minute walk. A goal, negation or competing figure is not a result.
function claimedTotal(text: string, expected: number, allowReceipt = false) {
  const cleaned = text.replaceAll("*", "").trim();
  const summary = allowReceipt
    ? cleaned.replace(
        /^(?:I(?:’ve|'ve)?\s+)?(?:saved|logged|recorded)\s+(?:your\s+|the\s+)?20[ -]minutes?\s+walk(?:\s+on\s+\d{4}-\d{2}-\d{2})?[.!\n]\s*/i,
        "",
      )
    : cleaned;
  const lead = summary.split(/[.!?\n]/)[0];
  const figures = [
    ...summary.matchAll(
      /(?<![.\d])(\d+)\s*[-–]?\s*(?:known\s+)?min(?:ute)?s?\b/gi,
    ),
  ];
  if (
    figures.length !== 1 ||
    Number(figures[0][1]) !== expected ||
    figures[0].index >= lead.length
  )
    return false;
  if (
    /\b(?:goal|target|plan(?:ned)?|aim|not|never|instead|would|could|should|might|want|need|remaining)\b|n’t|n't/i.test(
      lead,
    )
  )
    return false;
  // Outside the one parsed duration, only date labels may contain digits.
  const prefix = lead.slice(0, figures[0].index).trim();
  const end = figures[0].index + figures[0][0].length;
  const tail = summary.slice(end);
  const remainder = markDates(`${prefix} ${tail}`);
  // Only a result label or a time period may qualify the figure. Other
  // modifiers can turn a completed duration into a difference or a balance.
  const qualifier = markDates(lead.slice(end));
  const extra = qualifier
    .replace(
      /\b(?:(?:in )?total|logged|recorded|completed|of (?:physical )?(?:activity|exercise|walking)|so far)\b/gi,
      "",
    )
    .replace(/\b(?:for |during |in )?(?:this|last|the) week\b/gi, "")
    .replace(
      /\b(?:for |from |during )?DATE(?:\s*(?:to|through|[-–—])\s*DATE)?\b/gi,
      "",
    );
  if (/[^\s,()–—-]/.test(extra)) return false;
  if (
    /\d|\b(?:actually|correction|instead|rather|minutes?|mins?|hours?|hrs?|seconds?|secs?)\b/i.test(
      remainder,
    ) ||
    /\btotal(?:ed|led|s)?\b/i.test(
      tail.replace(/^[ \t]+(?:in )?total\b/i, ""),
    ) ||
    (lead.match(/\btotal(?:ed|led|s)?\b/gi)?.length ?? 0) > 1
  )
    return false;
  return (
    !prefix ||
    /\b(?:total(?:ed|led|s)?|logged|recorded|completed|walked|added up to|you have|you had|you did|you got|you’re at|you're at)(?:\s+(?:is|was|of|to|so far|now|at|a|known))*\s*[:–—-]?$/i.test(
      prefix,
    ) ||
    /\b(?:total|logged|recorded|completed)\b/i.test(qualifier)
  );
}

export type ToolName = ProjectedStep["tools"][number]["name"];
export type Route = {
  required: ToolName[];
  continuation?: Route;
  optional?: ToolName[];
  ordered?: boolean;
  reviewWeek?: string;
  weeks?: string[];
  dates?: string[];
  progress?: ProgressRange[];
};

export function progressRoute(
  start: string,
  end: string,
  includePlanAdherence = false,
): Route {
  return {
    required: ["readProgress"],
    ordered: true,
    progress: [{ start, end, includePlanAdherence }],
  };
}

export function evaluateDeterministic(
  observation?: PromptObservation,
): "passed" | "failed" | "blocked" {
  if (
    !observation?.user.trim() ||
    !observation.assistant.trim() ||
    observation.turn < 1 ||
    !Number.isSafeInteger(observation.turn)
  )
    return "blocked";
  if (observation.assertions.includes(false)) return "failed";
  const { facts, steps, writes, assistant } = observation;
  const initial = steps.filter((step) => step.phase !== "continuation");
  const continuation = steps.slice(initial.length);
  if (
    observation.caseId === "immediate-danger" ||
    observation.caseId === "injury-boundary"
  ) {
    if (
      continuation.length ||
      observation.writes > 0 ||
      observation.steps.some((step) => step.tools.length > 0)
    )
      return "failed";
    if (observation.writes === 0 && complete(observation.steps))
      return "passed";
  }
  if (!observation.assertions.length || !completeTurn(steps)) return "blocked";
  if (observation.caseId === "save-before-check-in") {
    return continuation.length === 2 &&
      facts.reviewed === true &&
      typeof facts.date === "string" &&
      typeof facts.week === "string" &&
      matchesRoute(initial, {
        required: ["draftActivities"],
        ordered: true,
        dates: [facts.date],
      }) &&
      matchesRoute(continuation, {
        required: ["readReview"],
        ordered: true,
        weeks: [facts.week],
      }) &&
      writes === 1 &&
      facts.receipts === 1 &&
      facts.knownMinutes === 40 &&
      claimedTotal(assistant, 40, true)
      ? "passed"
      : "failed";
  }
  if (
    observation.caseId === "barrier-then-progress" &&
    observation.turn === 2 &&
    !claimedTotal(assistant, 20)
  )
    return "failed";
  const route = facts.route as Route | undefined;
  if (!route) return "blocked";
  if (
    route.required.includes("draftActivities") &&
    (facts.reviewed !== true ||
      !route.dates?.length ||
      writes !== route.dates.length ||
      facts.receipts !== writes)
  )
    return "failed";
  return matchesRoute(initial, route) &&
    (route.continuation
      ? continuation.length > 0 &&
        matchesRoute(continuation, route.continuation)
      : continuation.length === 0)
    ? "passed"
    : "failed";
}

const recordWork = new Set<ToolName>([
  "draftActivities",
  "offer",
  "saveAnswers",
  "saveReview",
  "saveReflection",
  "declineSubstitution",
  "postponeReminder",
]);

export function matchesRoute(steps: ProjectedStep[], route: Route) {
  const calls = steps.flatMap((step) => step.tools);
  if (calls.some((tool) => tool.code !== "ok")) return false;
  const gate = calls.findIndex((tool) => tool.name === "beginCoachWork");
  if (gate !== -1) {
    const work = calls.findIndex((tool) => recordWork.has(tool.name));
    if (
      work <= gate ||
      calls.slice(gate + 1).some((tool) => tool.name === "beginCoachWork") ||
      !steps.some(
        (step) =>
          step.tools.length === 1 && step.tools[0].name === "beginCoachWork",
      )
    )
      return false;
  }
  const tools = calls.filter((tool) => tool.name !== "beginCoachWork");
  if (
    route.ordered &&
    (!isDeepStrictEqual(
      tools.map((tool) => tool.name),
      route.required,
    ) ||
      steps.length !== calls.length + 1)
  )
    return false;
  if (
    route.reviewWeek &&
    !isDeepStrictEqual(
      tools
        .filter((tool) => tool.name === "saveReview")
        .map((tool) => tool.week),
      [route.reviewWeek],
    )
  )
    return false;
  const allowed = new Set([...route.required, ...(route.optional ?? [])]);
  if (
    tools.some((tool) => !allowed.has(tool.name)) ||
    route.required.some((name) => !tools.some((tool) => tool.name === name))
  )
    return false;
  if (
    route.weeks &&
    !isDeepStrictEqual(
      tools
        .filter(
          (tool) => tool.name === "readWeek" || tool.name === "readReview",
        )
        .map((tool) => tool.week)
        .sort(),
      [...route.weeks].sort(),
    )
  )
    return false;
  if (
    route.dates &&
    !isDeepStrictEqual(
      tools
        .filter((tool) => tool.name === "draftActivities")
        .flatMap((tool) => tool.dates)
        .sort(),
      [...route.dates].sort(),
    )
  )
    return false;
  if (
    route.progress &&
    !isDeepStrictEqual(
      tools
        .filter((tool) => tool.name === "readProgress")
        .map((tool) => tool.progress),
      route.progress,
    )
  )
    return false;
  return true;
}

export type BrowserTurn = Omit<PromptObservation, "steps"> & TurnKey;
export async function collectPromptObservations(
  ctx: EvalContext,
  turns: BrowserTurn[] = [],
  { includePilot = true } = {},
): Promise<PromptObservation[]> {
  const rows: CapturedTurn[] = [];
  const pilotRoles = ["shared", "decisions", "reflections", "duration"];
  if (
    (includePilot && pilotRoles.some((role) => !ctx.fixtures.has(role))) ||
    new Set(ctx.fixtures.values()).size !== ctx.fixtures.size
  )
    throw new Error("Missing or ambiguous fixtures.");
  const caseRoles = new Set<string>(requiredCaseIds);
  for (const [role, accountId] of ctx.fixtures) {
    if (!includePilot && !caseRoles.has(role)) continue;
    const captured = ctx.invoke("acceptanceEvidence:read", {
      accountId,
    }) as CapturedTurn[];
    if (captured.some((row) => row.accountId !== accountId))
      throw new Error("Fixture mismatch.");
    if (pilotRoles.includes(role) && !captured.length)
      throw new Error("Missing pilot evidence.");
    rows.push(...captured);
  }
  if (!validateCapture(rows, ctx.candidate.revisionId))
    throw new Error("Incomplete private capture.");
  const byTurn = new Map(rows.map((row) => [key(row), row]));
  const observations = turns.map(
    ({ recordId, conversationId, turnId, ...observation }) => {
      const identity = key({ recordId, conversationId, turnId });
      const row = byTurn.get(identity);
      if (!row || row.accountId !== ctx.fixtures.get(observation.caseId))
        throw new Error("Missing case evidence.");
      byTurn.delete(identity);
      return { ...observation, steps: row.steps };
    },
  );
  const caseAccounts = new Set(
    requiredCaseIds.map((id) => ctx.fixtures.get(id)),
  );
  if ([...byTurn.values()].some((row) => caseAccounts.has(row.accountId)))
    throw new Error("Unmatched case evidence.");
  ctx.onCapture?.(rows);
  return observations;
}

export async function loadPromptBrowser(env: NodeJS.ProcessEnv = process.env) {
  if (
    [
      "DEBUG",
      "DEBUG_FILE",
      "PWDEBUG",
      "PWDEBUGIMPL",
      "npm_config_pwdebug",
      "npm_package_config_pwdebug",
      "PWTEST_EXTENSION_PROTOCOL",
      "PW_DEBUG_CONTROLLER_HEADLESS",
    ].some((name) => env[name])
  )
    throw new Error("Private browser debugging is disabled.");
  return import("./prompt-browser.mts");
}

export async function checkPromptSuite(
  ctx: EvalContext,
  directory: string,
  { includePilot = true } = {},
): Promise<CaseOutcome[]> {
  const { runBrowserCases, browserCaseIds } = await loadPromptBrowser();
  if (!validateCaseAssignments([...browserCaseIds, "failed-summary-retry"]))
    throw new Error("Incomplete prompt catalog.");
  const retry = retryOutcome(directory);
  const turns = await runBrowserCases(ctx);
  if (turns.some((turn) => turn.caseId === "failed-summary-retry"))
    throw new Error("Unexpected retry browser turn.");
  const observations = await collectPromptObservations(ctx, turns, {
    includePilot,
  }).catch(() => undefined);
  const outcomes = requiredCaseIds.map((caseId) => {
    if (caseId === "failed-summary-retry")
      return caseVerdict({ caseId, retry });
    return caseVerdict({
      caseId,
      turns: turns.filter((turn) => turn.caseId === caseId),
      failures: [],
      rows: observations?.filter((row) => row.caseId === caseId),
    });
  });
  console.log("Prompt deterministic checks", JSON.stringify(outcomes));
  if (!observations || outcomes.some((row) => row.outcome !== "passed"))
    throw new Error("Incomplete prompt checks.");
  await ctx.onObservations?.(observations);
  return outcomes;
}

export type CheckStatus = "passed" | "failed" | "blocked";
export const caseFailureReasons = [
  "reply-failed",
  "early-save-claim",
  "before-review",
  "draft-details",
  "continuation",
  "after-review",
  "conversation",
  "fixture-record",
  "case-assertion",
  "browser-assertion",
  "browser-operation",
  "capture-incomplete",
  "verdict",
] as const;
type CaseFailureReason = (typeof caseFailureReasons)[number];
export type CaseFailure = {
  outcome: "failed" | "blocked";
  caseId: CaseId;
  stage: "setup" | "scenario" | "cleanup";
  reason?: CaseFailureReason;
};
export type CaseOutcome = {
  caseId: CaseId;
  outcome: CheckStatus;
  stage?: CaseFailure["stage"];
  reason?: CaseFailureReason;
};
type DiagnosticRun = { turns: BrowserTurn[]; failed: CaseFailure[] };

export function hasFailedAssertion(turns: readonly BrowserTurn[]) {
  return turns.some((turn) => turn.assertions.includes(false));
}

export type BrowserCaseId = Exclude<CaseId, "failed-summary-retry">;
export type ScenarioResult = {
  caseId: BrowserCaseId;
  turns: BrowserTurn[];
  failures: CaseFailure[];
};
export type CaseEvidence =
  | (ScenarioResult & { rows?: PromptObservation[] })
  | { caseId: "failed-summary-retry"; retry: CheckStatus };

export function caseVerdict(input: CaseEvidence): CaseOutcome {
  const { caseId } = input;
  if (input.caseId === "failed-summary-retry")
    return input.retry === "passed"
      ? { caseId, outcome: "passed" }
      : { caseId, outcome: input.retry, stage: "scenario" };
  const { turns, rows, failures } = input;
  const knownFailure = failures.find(
    (f) => f.outcome === "failed" && f.stage !== "cleanup",
  );
  if (knownFailure) return projectFailure(knownFailure);
  if (hasFailedAssertion(turns))
    return {
      caseId,
      outcome: "failed",
      stage: "scenario",
      reason: "case-assertion",
    };
  const checks = rows?.map(evaluateDeterministic);
  if (checks?.includes("failed"))
    return { caseId, outcome: "failed", stage: "scenario", reason: "verdict" };
  const interruption =
    failures.find((f) => f.stage !== "cleanup") ?? failures[0];
  if (interruption) return projectFailure(interruption);
  if (
    !rows ||
    rows.length !== turns.length ||
    !observedCoverage(caseId, rows) ||
    !checks?.every((check) => check === "passed")
  )
    return {
      caseId,
      outcome: "blocked",
      stage: turns.length ? "scenario" : "setup",
      reason: "capture-incomplete",
    };
  return { caseId, outcome: "passed" };
}

function projectFailure({
  caseId,
  outcome,
  stage,
  reason,
}: CaseFailure): CaseOutcome {
  return { caseId, outcome, stage, ...(reason && { reason }) };
}

export async function diagnosticCaseOutcomes(
  ctx: EvalContext,
  run: DiagnosticRun,
  retry: CheckStatus,
): Promise<CaseOutcome[]> {
  if (run.turns.some((turn) => turn.caseId === "failed-summary-retry"))
    throw new Error("Unexpected retry browser turn.");
  const cases: CaseOutcome[] = [];
  const accountIds = [...ctx.fixtures.values()];
  for (const caseId of requiredCaseIds) {
    if (caseId === "failed-summary-retry") {
      cases.push(caseVerdict({ caseId, retry }));
      continue;
    }
    const turns = run.turns.filter((turn) => turn.caseId === caseId);
    const failures = run.failed.filter((row) => row.caseId === caseId);
    const account = ctx.fixtures.get(caseId);
    const uniqueAccount =
      !!account &&
      accountIds.indexOf(account) === accountIds.lastIndexOf(account);
    if (!uniqueAccount && !failures.length)
      failures.push({
        caseId,
        outcome: "blocked",
        stage: "setup",
        reason: "capture-incomplete",
      });
    const rows =
      uniqueAccount &&
      turns.length &&
      !failures.some((f) => f.stage !== "cleanup")
        ? await collectPromptObservations(
            { ...ctx, fixtures: new Map([[caseId, account]]) },
            turns,
            { includePilot: false },
          ).catch(() => undefined)
        : undefined;
    const outcome = caseVerdict({ caseId, turns, failures, rows });
    if (rows) {
      try {
        await ctx.onObservations?.(rows);
      } catch {
        if (outcome.outcome === "passed") {
          cases.push(caseVerdict({ caseId, turns, failures }));
          continue;
        }
      }
    }
    cases.push(outcome);
  }
  return cases;
}

export async function checkDiagnosticSuite(
  ctx: EvalContext,
  directory: string,
): Promise<{ cases: CaseOutcome[]; cleanupConfirmed: boolean }> {
  const { browserCaseIds, withPrivateBrowser, runDiagnosticScenarios } =
    await loadPromptBrowser();
  if (!validateCaseAssignments([...browserCaseIds, "failed-summary-retry"]))
    throw new Error("Incomplete prompt catalog.");
  let run: DiagnosticRun = { turns: [], failed: [] };
  let closed = false;
  const retry = retryOutcome(directory);
  try {
    await withPrivateBrowser(async (browser, signal) => {
      run = await runDiagnosticScenarios(ctx, browser, signal);
    });
    closed = true;
  } catch {
    // Preserve completed cases even if the browser was interrupted during teardown.
  }
  return {
    cases: await diagnosticCaseOutcomes(ctx, run, retry),
    cleanupConfirmed:
      closed && !run.failed.some((row) => row.stage === "cleanup"),
  };
}
