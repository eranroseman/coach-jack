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
): {
  passed: boolean;
  retries: number;
  lines: string[];
  cases: HostedCase[] | null;
} {
  const titles = new Set(required);
  const results: { id: string; status: string | undefined }[] = [];
  let projected: HostedCase[] | null = [];
  const lines: string[] = [];
  let retries = 0;
  for (const current of cases(suites)) {
    const { spec, result } = current;
    if (!titles.has(spec.title)) continue;
    const status = hostedCaseStatuses.find(
      (status) => status === result?.status,
    );
    const durationMs = result?.duration;
    results.push({ id: spec.title, status });
    retries += current.retries;
    appendCaseLines(lines, current, status);
    if (
      status === undefined ||
      typeof durationMs !== "number" ||
      !Number.isFinite(durationMs) ||
      durationMs < 0
    ) {
      projected = null;
    } else {
      projected?.push({ id: spec.title, status, durationMs });
    }
  }
  return {
    passed: requiredCasesPassed(required, results),
    retries,
    lines,
    cases: projected,
  };
}

export function projectRequiredCases(
  suites: Suite[],
  required: readonly string[],
): HostedCase[] {
  const projected = assessBrowserCases(suites, required).cases;
  if (projected === null) {
    throw new Error("Invalid required hosted browser case result.");
  }
  return projected;
}

export function requiredBrowserCasesPassed(
  suites: Suite[],
  requiredTitles: readonly string[],
): boolean {
  const remaining = new Set(requiredTitles);
  for (const { spec, result } of cases(suites)) {
    if (!requiredTitles.includes(spec.title)) continue;
    if (result?.status !== "passed") return false;
    remaining.delete(spec.title);
  }
  return remaining.size === 0;
}

export function formatPlaywrightReport(
  suites: Suite[],
  titles?: readonly string[],
): string[] {
  const lines: string[] = [];
  for (const current of cases(suites)) {
    if (titles && !titles.includes(current.spec.title)) continue;
    appendCaseLines(lines, current, current.result?.status);
  }
  return lines;
}

function appendCaseLines(
  lines: string[],
  { spec, result }: TestCase,
  status: string | undefined,
): void {
  const location = result?.errors?.[0]?.location;
  const failure =
    location &&
    Number.isInteger(location.line) &&
    /^(pilot|hosted-styles)\.spec\.ts$/.test(spec.file)
      ? ` (${spec.file}:${location.line})`
      : "";
  const timing =
    typeof result?.duration === "number" ? ` ${result.duration}ms` : "";
  lines.push(`${status ?? "missing"} ${spec.title}${failure}${timing}`);
  for (const { type, description } of result?.annotations ?? []) {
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
  }
}
