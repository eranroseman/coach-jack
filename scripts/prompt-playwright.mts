import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import { appendFileSync, readFileSync } from "node:fs";
import { tracingChannel } from "node:diagnostics_channel";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { pillars } from "../convex/domain/actions.ts";
import type { readCoachWeek } from "../convex/weekly.ts";
import {
  observedCoverage,
  requiredCaseIds,
  validCoverage,
} from "./prompt-case-coverage.mts";
import {
  caseFailureReasons,
  caseVerdict,
  type EvalContext,
  type ScenarioResult,
  type BrowserCaseId,
  type CaseOutcome,
} from "./prompt-evals.mts";

const root = fileURLToPath(new URL("../", import.meta.url));
export type PromptPlaywrightInput = {
  candidate: EvalContext["candidate"];
  baseUrl: string;
  fixtures: readonly (readonly [BrowserCaseId, string])[];
  accounts: EvalContext["accounts"];
  mode: "strict" | "comparison";
  caseIds: readonly BrowserCaseId[];
};
export type ReportedPromptCase = ScenarioResult & {
  verdict: CaseOutcome;
  cleanupConfirmed: boolean;
};
export type PromptPlaywrightRun = {
  cases: ReportedPromptCase[];
  status: "completed" | "interrupted" | "blocked";
  drained: boolean;
};
const id = z.enum(requiredCaseIds).exclude(["failed-summary-retry"]);
const nonempty = z.string().min(1);
const inputSchema = z.strictObject({
  candidate: z.strictObject({
    revisionId: nonempty,
    appCommit: z.string().regex(/^[0-9a-f]{40}$/),
    fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
    model: nonempty,
  }),
  baseUrl: z.url().refine((s) => {
    const u = new URL(s);
    return (
      !u.username &&
      !u.password &&
      (u.origin === s || u.origin + "/" === s) &&
      (u.protocol === "https:" ||
        (u.protocol === "http:" && u.hostname === "127.0.0.1"))
    );
  }),
  mode: z.enum(["strict", "comparison"]),
  caseIds: z.array(id).min(1),
  fixtures: z.array(z.tuple([id, nonempty])),
  accounts: z.record(
    z.string(),
    z.strictObject({ username: nonempty, password: nonempty }),
  ),
});
export function parseCoachingInput(raw: unknown): PromptPlaywrightInput {
  const result = inputSchema.safeParse(raw);
  if (!result.success) throw new Error("Invalid coaching input.");
  const data = result.data;
  const ids = new Set(data.caseIds);
  if (
    ids.size !== data.caseIds.length ||
    ids.size !== data.fixtures.length ||
    ids.size !== Object.keys(data.accounts).length ||
    new Set(data.fixtures.map((x) => x[1])).size !== ids.size ||
    !data.caseIds.every(
      (k) => data.accounts[k] && data.fixtures.some((x) => x[0] === k),
    )
  )
    throw new Error("Invalid coaching fixtures.");
  return data;
}
export function coachingEnvironment(
  env: NodeJS.ProcessEnv,
  cli: boolean,
): Record<string, string> {
  const allowed = [
    "PATH",
    "HOME",
    "TMPDIR",
    "XDG_CACHE_HOME",
    "PLAYWRIGHT_BROWSERS_PATH",
    ...(cli ? ["CONVEX_DEPLOY_KEY"] : []),
  ];
  return Object.fromEntries(
    allowed.flatMap((k) => (env[k] === undefined ? [] : [[k, env[k]]])),
  );
}

export function invokeCoachingCli(
  directory: string,
  env: NodeJS.ProcessEnv,
  name: string,
  args: object,
): unknown {
  const output = execFileSync(
    process.execPath,
    [
      join(root, "node_modules/convex/bin/main.js"),
      "run",
      name,
      JSON.stringify(args),
    ],
    {
      cwd: directory,
      env: coachingEnvironment(env, true),
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30_000,
      encoding: "utf8",
    },
  );
  return output.trim() ? JSON.parse(output) : null;
}
export function workerContext(
  input: PromptPlaywrightInput,
  caseId: BrowserCaseId,
): EvalContext {
  const accountId = new Map(input.fixtures).get(caseId);
  if (!accountId) throw new Error("Missing fixture.");
  return {
    ...input,
    fixtures: new Map([[caseId, accountId]]),
    invoke(name, args) {
      if (
        (name !== "acceptanceEvidence:read" &&
          name !== "acceptanceEvidence:snapshot") ||
        !("accountId" in args) ||
        args.accountId !== accountId
      )
        throw new Error("Invalid fixture read.");
      return invokeCoachingCli(process.cwd(), process.env, name, args);
    },
  };
}

const stage = z.enum(["setup", "scenario", "cleanup"]);
const verdict = z.strictObject({
  caseId: id,
  outcome: z.enum(["passed", "failed", "blocked"]),
  stage: stage.optional(),
  reason: z.enum(caseFailureReasons).optional(),
});
const failure = verdict.extend({
  stage,
  outcome: z.enum(["failed", "blocked"]),
});
const count = z.number().int().nonnegative();
const date = z.iso.date();
const week = z.string().regex(/^\d{4}-W\d{2}$/);
const routeFields = {
  required: z.array(nonempty),
  optional: z.array(nonempty).optional(),
  ordered: z.boolean().optional(),
  reviewWeek: week.optional(),
  weeks: z.array(week).optional(),
  dates: z.array(date).optional(),
  progress: z
    .array(
      z.strictObject({
        start: date,
        end: date,
        includePlanAdherence: z.boolean(),
      }),
    )
    .optional(),
};
const route = z.strictObject({
  ...routeFields,
  continuation: z.strictObject(routeFields).optional(),
});
const answers = z.record(z.string(), z.string().nullable());
// Validate the serialized readCoachWeek projection at the report boundary.
const criteria = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("done") }),
  z.strictObject({
    kind: z.literal("minutes"),
    minutes: z.number(),
    intensity: z.string().optional(),
  }),
  z.strictObject({ kind: z.literal("strength"), sets: count, reps: count }),
]);
const pillar = z.enum(pillars);
const activity = z.strictObject({
  id: nonempty,
  entryLabel: nonempty,
  type: nonempty,
  pillar,
  week,
  date: date.nullable(),
  minutes: z.number().nullable(),
  repsBySet: z.array(z.number().nullable()).optional(),
  intensity: z.string().optional(),
});
const planned = z.strictObject({
  id: nonempty,
  paused: z.boolean().optional(),
  routineId: nonempty.optional(),
  type: nonempty,
  pillar,
  goalIds: z.array(nonempty),
  times: count,
  criteria,
  hopedFor: z.string().optional(),
  date: date.nullable(),
  schedule: z.string(),
  localTime: z.string().optional(),
  repeat: z
    .discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("routine"),
        cue: z.string().optional(),
        ongoing: z.boolean(),
      }),
      z.strictObject({
        kind: z.literal("experiment"),
        through: z.string(),
        notice: z.string(),
      }),
    ])
    .optional(),
  fallback: z
    .strictObject({ condition: z.string(), type: z.string(), criteria })
    .optional(),
  fulfilledCount: count,
  outcome: z.strictObject({
    status: z.enum(["fulfilled", "partial", "skipped", "unknown"]),
    reason: z
      .enum(["no_link", "untimed_attempt", "missing_reps", "incompatible_link"])
      .optional(),
    activityId: nonempty.optional(),
    activityIds: z.array(nonempty).optional(),
  }),
});
const summary = z.strictObject({
  completedCount: count,
  undatedCount: count,
  excludedUndatedCount: count,
  start: date,
  end: date,
  open: z.boolean(),
  totalActivities: count,
  activeDays: count,
  knownMinutes: z.number().nonnegative(),
  missingDurations: count,
  recorded: z.boolean(),
  week,
  counts: z.strictObject({
    fulfilled: count,
    partial: count,
    skipped: count,
    unknown: count,
  }),
  hasPlan: z.boolean(),
  rescheduled: count,
  declinedSubstitutions: z.array(
    z.strictObject({
      plannedId: nonempty,
      activityId: nonempty,
      declineId: nonempty,
      sourceTurnId: nonempty,
    }),
  ),
  planned: z.array(planned),
  activities: z.array(activity),
} satisfies Record<keyof Awaited<ReturnType<typeof readCoachWeek>>, z.ZodType>);
const snapshot = z.strictObject({
  recordId: nonempty,
  revision: count,
  weeklyReminder: z.boolean(),
  starts: z.array(z.string().nullable()),
  summary,
  goals: z.array(
    z.strictObject({ words: z.string(), pillar: nonempty, status: nonempty }),
  ),
  profileVersion: count,
  answers,
  review: z.strictObject({ answers, complete: z.boolean() }).nullable(),
  reflections: z.array(
    z.strictObject({
      id: nonempty,
      date,
      text: z.string(),
      activityId: nonempty.optional(),
    }),
  ),
});
const facts = z.strictObject({
  before: snapshot,
  after: snapshot,
  route,
  reviewed: z.boolean(),
  factsReviewed: z.boolean(),
  week,
  receipts: count,
  knownMinutes: z.number().nonnegative(),
  date: date.optional(),
});
const turn = z.strictObject({
  caseId: id,
  turn: z.number().int().positive(),
  recordId: nonempty,
  conversationId: nonempty,
  turnId: nonempty,
  user: nonempty,
  assistant: nonempty,
  writes: z.number().int(),
  assertions: z.array(z.boolean()),
  facts,
});
const observation = z.strictObject({
  caseId: id,
  turns: z.array(turn).max(9),
  failures: z.array(failure),
  verdict,
});
const executed = z.object({
  retry: z.literal(0),
  status: z.enum(["passed", "failed", "timedOut", "skipped", "interrupted"]),
  attachments: z.array(
    z.object({
      name: z.string(),
      contentType: z.string(),
      body: z.string().optional(),
    }),
  ),
});
const annotation = z.object({
  type: z.string(),
  description: z.string().optional(),
});
const spec = z.object({
  title: id,
  tests: z
    .array(
      z.object({
        annotations: z.array(annotation).default([]),
        results: z.array(executed).max(1),
      }),
    )
    .length(1),
});
export function parsePromptPlaywrightReport(
  report: unknown,
  expected: readonly BrowserCaseId[],
  drained = true,
): { cases: ReportedPromptCase[]; valid: boolean } {
  let valid = true;
  const cases: ReportedPromptCase[] = [];
  const seen = new Set<string>();
  function readSpec(raw: unknown) {
    const {
      title,
      tests: [test],
    } = spec.parse(raw);
    if (!expected.includes(title) || seen.has(title)) valid = false;
    seen.add(title);
    if (!expected.includes(title)) return;
    const result = test.results[0];
    if (!result) return;
    if (result.status === "skipped" && !result.attachments.length) return;
    const [attachment] = result.attachments;
    if (
      result.attachments.length !== 1 ||
      attachment.name !== "coaching-case" ||
      attachment.contentType !== "application/json" ||
      !attachment.body
    )
      throw Error();
    const buffer = Buffer.from(attachment.body, "base64");
    if (buffer.toString("base64") !== attachment.body) throw Error();
    const data = observation.parse(JSON.parse(buffer.toString("utf8")));
    if (
      data.caseId !== title ||
      data.verdict.caseId !== title ||
      data.failures.some((f) => f.caseId !== title) ||
      data.turns.some((t, i) => t.caseId !== title || t.turn !== i + 1) ||
      !Array.from(
        { length: 10 - data.turns.length },
        (_, i) => i + data.turns.length,
      ).some((turnCount) =>
        (["fixed", "clarified", "direct"] as const).some((branch) =>
          validCoverage(title, { turnCount, branch }),
        ),
      )
    )
      throw Error();
    const observed = caseVerdict(data);
    if (observed.outcome === "failed" && data.verdict.outcome !== "failed") {
      valid = false;
      data.verdict = { ...observed, caseId: title };
    }
    if (
      data.verdict.outcome === "passed" &&
      (data.verdict.stage ||
        data.verdict.reason ||
        data.failures.length ||
        !observedCoverage(title, data.turns))
    )
      throw Error();
    const cleanup = test.annotations.filter(
      (a) => a.type === "coaching-cleanup",
    );
    const cleanupConfirmed =
      drained && cleanup.length === 1 && cleanup[0].description === "confirmed";
    if (
      result.status === "interrupted" ||
      result.status === "timedOut" ||
      (data.verdict.outcome === "passed" && result.status !== "passed")
    )
      valid = false;
    const item = { ...data, cleanupConfirmed };
    if (!cleanupConfirmed) unconfirmCleanup(item);
    const earlier = cases.find((c) => c.caseId === title);
    if (!earlier) cases.push(item);
    else if (
      earlier.verdict.outcome !== "failed" &&
      data.verdict.outcome === "failed"
    )
      Object.assign(earlier, item);
  }
  function suites(raw: unknown) {
    if (!Array.isArray(raw)) {
      valid = false;
      return;
    }
    for (const entry of raw) {
      if (
        !entry ||
        typeof entry !== "object" ||
        (!Array.isArray(entry.specs) && !Array.isArray(entry.suites))
      ) {
        valid = false;
        continue;
      }
      if (entry.specs !== undefined && !Array.isArray(entry.specs)) {
        valid = false;
      }
      for (const item of Array.isArray(entry.specs) ? entry.specs : []) {
        try {
          readSpec(item);
        } catch {
          valid = false;
        }
      }
      if (entry.suites !== undefined) suites(entry.suites);
    }
  }
  const document = z
    .object({ suites: z.unknown(), errors: z.array(z.unknown()).optional() })
    .safeParse(report);
  if (!document.success || document.data.errors?.length) valid = false;
  suites(document.data?.suites);
  return { cases, valid };
}

function unconfirmCleanup(item: ReportedPromptCase) {
  item.cleanupConfirmed = false;
  item.failures.push({
    caseId: item.caseId,
    stage: "cleanup",
    outcome: "blocked",
  });
  if (item.verdict.outcome !== "failed") item.verdict = caseVerdict(item);
}

export function finishCoachingCase(
  mode: PromptPlaywrightInput["mode"],
  outcome: CaseOutcome["outcome"],
  confirmed: boolean,
  info: { fail(condition: boolean, description: string): void },
) {
  if (confirmed && outcome === "passed") return;
  if (confirmed && mode === "comparison")
    info.fail(true, "Continue after confirmed case teardown");
  throw new Error("Coaching scenario did not pass.");
}

function liveProcesses() {
  return execFileSync("ps", ["-axo", "pid=,ppid=,pgid=,stat="], {
    encoding: "utf8",
  })
    .trim()
    .split("\n")
    .map((line) => {
      const [pid, ppid, pgid, state] = line.trim().split(/\s+/);
      return {
        pid: Number(pid),
        ppid: Number(ppid),
        pgid: Number(pgid),
        state,
      };
    })
    .filter((p) => !p.state.startsWith("Z"));
}

// Playwright launches Chromium as a detached child. Record the intent before
// spawn and the group as soon as Node assigns its PID, even if the worker is
// interrupted between those events. The journal contains no arguments or env.
export function trackCoachingLaunches(journal: string) {
  tracingChannel("child_process.spawn").start.subscribe((message) => {
    const { process: child, options } = message as {
      process: ChildProcess;
      options: { detached?: boolean };
    };
    if (!options.detached) return;
    try {
      appendFileSync(journal, "launch\n");
    } catch {
      // Diagnostics subscriber exceptions are deferred by Node. Exit before an
      // unregistered detached launch can proceed on a failed journal write.
      process.exit(1);
    }
    child.once("spawn", () => appendFileSync(journal, `group ${child.pid}\n`));
  });
}

function readCoachingGroups(journal: string, groups: Set<number>) {
  let pending = 0;
  let recorded = false;
  for (const line of readFileSync(journal, "utf8").split("\n")) {
    if (!line) continue;
    if (line === "launch") {
      pending++;
      continue;
    }
    const match = /^group ([1-9]\d*)$/.exec(line);
    if (!match || !pending) throw Error("Invalid coaching process journal.");
    const group = Number(match[1]);
    if (group < 2 || !Number.isSafeInteger(group))
      throw Error("Invalid coaching process group.");
    groups.add(group);
    recorded = true;
    pending--;
  }
  return recorded && pending === 0;
}

// Only current descendants of our still-running, detached CLI may be
// signaled. Journal numbers and groups seen on earlier samples are evidence
// for the drain check only.
function stopCoachingTree(cli: ChildProcess) {
  const pid = cli.pid;
  if (!pid || cli.exitCode !== null || cli.signalCode !== null) return;
  const rows = liveProcesses();
  if (
    !rows.some(
      (row) => row.pid === pid && row.ppid === process.pid && row.pgid === pid,
    )
  )
    return;
  const descendants = new Set([pid]);
  for (let size = 0; size !== descendants.size; ) {
    size = descendants.size;
    for (const row of rows)
      if (descendants.has(row.ppid)) descendants.add(row.pid);
  }
  const leaders = rows.filter(
    (row) => descendants.has(row.pid) && row.pid === row.pgid,
  );
  // Stop child groups before the CLI so the worker cannot be orphaned first.
  for (const leader of [
    ...leaders.filter((row) => row.pid !== pid),
    ...leaders.filter((row) => row.pid === pid),
  ]) {
    if (
      rows.some((row) => row.pgid === leader.pid && !descendants.has(row.pid))
    )
      continue;
    try {
      process.kill(-leader.pid, "SIGKILL");
    } catch {
      /* Drain is checked separately. */
    }
  }
}

export async function drainCoachingGroups(
  journal: string,
  groups: Set<number>,
  verified: boolean,
) {
  try {
    const complete = readCoachingGroups(journal, groups);
    const living = () => liveProcesses().some((row) => groups.has(row.pgid));
    if (!living()) return verified && complete;
    const deadline = Date.now() + 1000;
    while (living() && Date.now() < deadline) await delay(50);
  } catch {
    /* Missing ownership or process evidence cannot confirm drain. */
  }
  return false;
}

export async function runPromptPlaywright({
  directory,
  env,
  context,
  signal,
}: {
  directory: string;
  env: NodeJS.ProcessEnv;
  context: PromptPlaywrightInput;
  signal: AbortSignal;
}): Promise<PromptPlaywrightRun> {
  const input = parseCoachingInput(context);
  const path = join(directory, "prompt-report.json");
  await rm(path, { force: true });
  if (signal.aborted)
    return { status: "interrupted", drained: true, cases: [] };
  const journal = join(directory, "prompt-processes");
  await writeFile(journal, "", { mode: 0o600 });
  const child = spawn(
    process.execPath,
    [
      join(root, "node_modules/@playwright/test/cli.js"),
      "test",
      "--config",
      join(root, "playwright.coaching.config.ts"),
      "--reporter=json",
      "--output",
      join(directory, "prompt-results"),
    ],
    {
      cwd: directory,
      env: {
        ...coachingEnvironment(env, true),
        COACHING_PROCESS_JOURNAL: journal,
        COACHING_RUN: JSON.stringify(input),
        PLAYWRIGHT_NO_COPY_PROMPT: "1",
        PLAYWRIGHT_JSON_OUTPUT_FILE: path,
      },
      stdio: "ignore",
      detached: true,
    },
  );
  const groups = new Set<number>();
  if (child.pid) groups.add(child.pid);
  let verified = Boolean(child.pid);
  let timer: NodeJS.Timeout | undefined;
  let finishWait: () => void;
  const closed = new Promise<void>((resolve) => {
    finishWait = resolve;
    child.on("error", () => {
      verified = false;
    });
    child.once("close", (code, exitSignal) => {
      if (exitSignal || code === null) verified = false;
      resolve();
    });
  });
  function forceStop() {
    verified = false;
    try {
      stopCoachingTree(child);
    } catch {
      child.kill("SIGKILL");
    }
  }
  function interrupt() {
    child.kill("SIGINT");
    timer = setTimeout(() => {
      forceStop();
      timer = setTimeout(finishWait, 1000);
    }, 45_000);
  }
  signal.addEventListener("abort", interrupt, { once: true });
  if (signal.aborted) interrupt();
  await closed;
  signal.removeEventListener("abort", interrupt);
  clearTimeout(timer);
  verified = await drainCoachingGroups(journal, groups, verified);
  const parsed = await readFile(path, "utf8")
    .then((raw) =>
      parsePromptPlaywrightReport(JSON.parse(raw), input.caseIds, verified),
    )
    .catch(() => ({ valid: false, cases: [] }));
  const interrupted =
    signal.aborted ||
    child.signalCode !== null ||
    child.exitCode === 130 ||
    child.exitCode === 129 ||
    child.exitCode === 143;
  // Playwright exits 1 when a case intentionally stops the suite.
  const expectedExit =
    child.exitCode === 0 ||
    (child.exitCode === 1 &&
      parsed.cases.some(
        (item) =>
          item.verdict.outcome !== "passed" &&
          (input.mode === "strict" || !item.cleanupConfirmed),
      ));
  return {
    cases: parsed.cases,
    status: interrupted
      ? "interrupted"
      : parsed.valid && verified && expectedExit
        ? "completed"
        : "blocked",
    drained: verified,
  };
}
