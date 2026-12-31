import { coachDiagnosticSchema } from "../e2e/fixtures/hostedDiagnostics.ts";
import { hostedTimingSchema } from "../e2e/fixtures/hostedTiming.ts";

export const hostedCaseStatuses = [
  "passed",
  "failed",
  "timedOut",
  "skipped",
  "interrupted",
] as const;

export type HostedCase = {
  id: string;
  status: (typeof hostedCaseStatuses)[number];
  durationMs: number;
};

const gapReasons = [
  "missing",
  "duplicate",
  "invalid-status",
  "invalid-duration",
  "skipped",
  "interrupted",
] as const;

type GapReason = (typeof gapReasons)[number];
type FailureStatus = Extract<HostedCase["status"], "failed" | "timedOut">;

export type BrowserDiagnostic = {
  failures: { id: string; status: FailureStatus }[];
  gaps: { id: string; reason: GapReason }[];
};

function isFailure(status: unknown): status is FailureStatus {
  return status === "failed" || status === "timedOut";
}

export function redactBrowserDiagnostic(
  required: readonly string[],
  diagnostic: BrowserDiagnostic,
): BrowserDiagnostic {
  const titles = new Set(required);
  return {
    failures: diagnostic.failures.flatMap((row) =>
      titles.has(row?.id) && isFailure(row.status)
        ? [{ id: row.id, status: row.status }]
        : [],
    ),
    gaps: diagnostic.gaps.flatMap((row) =>
      titles.has(row?.id) && gapReasons.includes(row.reason)
        ? [{ id: row.id, reason: row.reason }]
        : [],
    ),
  };
}

type Result = {
  status: string;
  duration?: number;
  errors?: { location?: { line: number } }[];
  annotations?: { type: string; description?: string }[];
};

type Suite = {
  specs: {
    title: string;
    file: string;
    tests: { status?: string; results: Result[] }[];
  }[];
  suites?: Suite[];
};

type TestCase = {
  spec: Suite["specs"][number];
  result?: Result;
  retries: number;
};

function* cases(suites: Suite[]): Generator<TestCase> {
  for (const suite of suites) {
    for (const spec of suite.specs) {
      for (const test of spec.tests)
        yield {
          spec,
          result: test.results.at(-1),
          retries: Math.max(0, test.results.length - 1),
        };
    }
    yield* cases(suite.suites ?? []);
  }
}

export function requiredCasesPassed(
  required: readonly string[],
  results: readonly { id: string; status: string | undefined }[],
): boolean {
  const remaining = new Set(required);
  if (
    remaining.size === 0 ||
    remaining.size !== required.length ||
    required.some((title) => title.trim() === "")
  ) {
    return false;
  }
  for (const { id, status } of results) {
    if (status !== "passed" || !remaining.delete(id)) return false;
  }
  return remaining.size === 0;
}

export function assessBrowserCases(
  suites: Suite[],
  required: readonly string[],
  observeCases?: (
    rows: readonly HostedCase[],
    diagnostic: BrowserDiagnostic,
  ) => void,
): {
  passed: boolean;
  retries: number;
  lines: string[];
  cases: HostedCase[] | null;
  diagnostic: BrowserDiagnostic;
} {
  const titles = new Map<string, Set<GapReason>>(
    required.map((title) => [title, new Set()]),
  );
  const seen = new Set<string>();
  const results: { id: string; status: string | undefined }[] = [];
  const projected: HostedCase[] = [];
  const failures: BrowserDiagnostic["failures"] = [];
  const lines: string[] = [];
  let retries = 0;
  for (const current of cases(suites)) {
    const { spec, result } = current;
    const id = spec.title;
    const gaps = titles.get(id);
    if (!gaps) continue;
    if (seen.has(id)) gaps.add("duplicate");
    seen.add(id);
    const status = hostedCaseStatuses.find(
      (status) => status === result?.status,
    );
    results.push({ id, status });
    retries += current.retries;
    let durationMs: number | undefined;
    if (status === undefined) {
      gaps.add(result ? "invalid-status" : "missing");
    } else {
      if (isFailure(status)) failures.push({ id, status });
      if (status === "skipped" || status === "interrupted") gaps.add(status);
      const duration = result?.duration;
      if (
        typeof duration === "number" &&
        Number.isFinite(duration) &&
        duration >= 0
      ) {
        durationMs = duration;
        projected.push({ id, status, durationMs });
      } else {
        gaps.add("invalid-duration");
      }
    }
    appendCaseLines(lines, current, status, durationMs);
  }
  const diagnostic: BrowserDiagnostic = {
    failures,
    gaps: [...titles].flatMap(([id, reasons]) => {
      if (!seen.has(id)) reasons.add("missing");
      return [...reasons].map((reason) => ({ id, reason }));
    }),
  };
  observeCases?.(projected, diagnostic);
  return {
    passed: requiredCasesPassed(required, results),
    retries,
    lines,
    cases: results.length === projected.length ? projected : null,
    diagnostic,
  };
}

function appendCaseLines(
  lines: string[],
  { spec, result }: TestCase,
  status: string | undefined,
  durationMs: number | undefined,
): void {
  const location = result?.errors?.[0]?.location;
  const failure =
    location &&
    Number.isInteger(location.line) &&
    /^(pilot|hosted-styles|coach|smoke)\.spec\.ts$/.test(spec.file)
      ? ` (${spec.file}:${location.line})`
      : "";
  const timing = durationMs === undefined ? "" : ` ${durationMs}ms`;
  lines.push(`${status ?? "missing"} ${spec.title}${failure}${timing}`);
  for (const { type, description } of result?.annotations ?? []) {
    if (
      type === "coach-timing" &&
      spec.file === "pilot.spec.ts" &&
      description
    ) {
      const { data } = hostedTimingSchema.safeParse(
        parseAnnotation(description),
      );
      if (data) {
        const gateway = data.gatewayCalls
          ? `${data.gatewayFetchMs}ms calls=${data.gatewayCalls}`
          : "unknown calls=unknown";
        lines.push(
          `  Case timing setup=${data.setupMs}ms ui_other=${data.uiMs}ms reply_wait=${data.replyWaitMs}ms observed_gateway_fetch_sum=${gateway} replies_with_timing=${data.repliesTimed}/${data.replies}`,
        );
      }
    }
    if (type === "cleanup") {
      lines.push("  Disposable browser record or context cleanup failed.");
    }
    if (
      type === "shared-week-save" &&
      description &&
      /^reply=(?:complete|unconfirmed) receipts=(?:\d+|unknown) rows=(?:\d+|unknown)\/(?:\d+|unknown)$/.test(
        description,
      )
    ) {
      lines.push(`  Shared-week save evidence ${description}`);
    }
    if (
      type === "coach-stage" &&
      spec.file === "pilot.spec.ts" &&
      (status === "failed" || status === "timedOut") &&
      typeof description === "string"
    ) {
      const line = coachDiagnosticLine(description);
      if (line) lines.push(line);
    }
  }
}

function parseAnnotation(description: string): unknown {
  try {
    return JSON.parse(description);
  } catch {
    return;
  }
}

function coachDiagnosticLine(description: string): string | undefined {
  const { data } = coachDiagnosticSchema.safeParse(
    parseAnnotation(description),
  );
  if (!data) return;
  const label = `  Coach diagnostic ${data.stage}`;
  if ("proposal" in data) return `${label} proposal=${data.proposal}`;
  const calls = Array.isArray(data.calls)
    ? data.calls
        .map(({ name, status, stepIndex, draftIssue }) => {
          const call = `${name}:${status}@${stepIndex}`;
          return name === "draftActivities" &&
            status === "invalid_call" &&
            draftIssue
            ? `${call} ${draftIssue.field}=${draftIssue.kind}`
            : call;
        })
        .join(",") || "none"
    : data.calls;
  const gateway = data.gatewayStatus
    ? ` gateway_http=${data.gatewayStatus}`
    : "";
  return `${label} ${data.phase} calls=${calls}${gateway}`;
}
