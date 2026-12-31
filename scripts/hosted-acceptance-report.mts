import {
  type CoachDiagnostic,
  coachDiagnosticSchema,
} from "../e2e/fixtures/hostedDiagnostics.ts";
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

type BrowserFailureDetails = {
  failures: {
    id: string;
    locations: { file: string; line: number }[];
    coach: CoachDiagnostic[];
  }[];
  cleanupUnconfirmed: string[];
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
  errors?: { location?: { file?: string; line: number } }[];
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

function* cases(
  suites: Suite[],
  titles: ReadonlySet<string>,
): Generator<TestCase> {
  if (!Array.isArray(suites)) return;
  for (const suite of suites) {
    for (const spec of Array.isArray(suite?.specs) ? suite.specs : []) {
      if (!titles.has(spec?.title)) continue;
      if (!Array.isArray(spec.tests) || !spec.tests.length) {
        yield { spec, retries: 0 };
        continue;
      }
      for (const test of spec.tests) {
        const results = Array.isArray(test?.results) ? test.results : [];
        yield {
          spec,
          result: results.at(-1),
          retries: Math.max(0, results.length - 1),
        };
      }
    }
    yield* cases(suite?.suites ?? [], titles);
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
    details: BrowserFailureDetails,
  ) => void,
): {
  passed: boolean;
  retries: number;
  lines: string[];
  cases: HostedCase[] | null;
  diagnostic: BrowserDiagnostic;
} {
  const titles = new Set(required);
  const results: { id: string; status: string | undefined }[] = [];
  const projected: HostedCase[] = [];
  const diagnostic: BrowserDiagnostic = { failures: [], gaps: [] };
  const details: BrowserFailureDetails = {
    failures: [],
    cleanupUnconfirmed: [],
  };
  const gapsByTitle = new Map<string, Set<GapReason>>();
  const lines: string[] = [];
  let retries = 0;
  for (const current of cases(suites, titles)) {
    const { spec, result } = current;
    const id = spec.title;
    const reasons = gapsByTitle.get(id) ?? new Set<GapReason>();
    if (gapsByTitle.has(id)) reasons.add("duplicate");
    gapsByTitle.set(id, reasons);

    const status = hostedCaseStatuses.find(
      (status) => status === result?.status,
    );
    results.push({ id, status });
    retries += current.retries;
    let durationMs: number | undefined;
    if (!result) {
      reasons.add("missing");
    } else if (!status) {
      reasons.add("invalid-status");
    } else {
      if (isFailure(status)) diagnostic.failures.push({ id, status });
      if (status === "skipped" || status === "interrupted") {
        reasons.add(status);
      }
      const duration = result.duration;
      if (
        typeof duration === "number" &&
        Number.isFinite(duration) &&
        duration >= 0
      ) {
        durationMs = duration;
        projected.push({ id, status, durationMs });
      } else {
        reasons.add("invalid-duration");
      }
    }
    appendCaseLines(lines, current, status, durationMs, details);
  }
  for (const id of titles) {
    for (const reason of gapsByTitle.get(id) ?? (["missing"] as const)) {
      diagnostic.gaps.push({ id, reason });
    }
  }
  observeCases?.(projected, diagnostic, details);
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
  details: BrowserFailureDetails,
): void {
  const locations =
    Array.isArray(result?.errors) &&
    typeof spec.file === "string" &&
    /^(pilot|hosted-styles|coach|smoke)\.spec\.ts$/.test(spec.file)
      ? [
          ...new Set(
            result.errors.flatMap((error) => {
              const line = error?.location?.line;
              const file = error?.location?.file;
              if (
                file !== undefined &&
                (typeof file !== "string" ||
                  file.split(/[\\/]/).at(-1) !== spec.file)
              ) {
                return [];
              }
              return typeof line === "number" &&
                Number.isSafeInteger(line) &&
                line > 0
                ? [line]
                : [];
            }),
          ),
        ].map((line) => ({ file: spec.file, line }))
      : [];
  const first = locations[0];
  const failure = first ? ` (${first.file}:${first.line})` : "";
  const timing = durationMs === undefined ? "" : ` ${durationMs}ms`;
  lines.push(`${status ?? "missing"} ${spec.title}${failure}${timing}`);
  const failureDetails = isFailure(status)
    ? { id: spec.title, locations, coach: [] as CoachDiagnostic[] }
    : undefined;
  if (failureDetails) details.failures.push(failureDetails);
  if (!Array.isArray(result?.annotations)) return;
  for (const annotation of result.annotations) {
    if (!annotation || typeof annotation !== "object") continue;
    const { type, description } = annotation;
    if (description !== undefined && typeof description !== "string") continue;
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
      if (!details.cleanupUnconfirmed.includes(spec.title)) {
        details.cleanupUnconfirmed.push(spec.title);
      }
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
      failureDetails &&
      typeof description === "string"
    ) {
      const { data } = coachDiagnosticSchema.safeParse(
        parseAnnotation(description),
      );
      if (data) {
        failureDetails.coach.push(data);
        lines.push(coachDiagnosticLine(data));
      }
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

function coachDiagnosticLine(data: CoachDiagnostic): string {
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
