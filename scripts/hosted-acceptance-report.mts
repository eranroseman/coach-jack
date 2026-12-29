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

function* cases(
  suites: Suite[],
): Generator<{ spec: Suite["specs"][number]; result?: Result }> {
  for (const suite of suites) {
    for (const spec of suite.specs) {
      for (const test of spec.tests)
        yield { spec, result: test.results.at(-1) };
    }
    yield* cases(suite.suites ?? []);
  }
}

export function projectRequiredCases(
  suites: Suite[],
  required: readonly string[],
): HostedCase[] {
  const projected: HostedCase[] = [];
  for (const { spec, result } of cases(suites)) {
    if (!required.includes(spec.title)) continue;
    const status = hostedCaseStatuses.find(
      (status) => status === result?.status,
    );
    const durationMs = result?.duration;
    if (
      !status ||
      typeof durationMs !== "number" ||
      !Number.isFinite(durationMs) ||
      durationMs < 0
    ) {
      throw new Error("Invalid required hosted browser case result.");
    }
    projected.push({ id: spec.title, status, durationMs });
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
  for (const { spec, result } of cases(suites)) {
    if (titles && !titles.includes(spec.title)) continue;
    const location = result?.errors?.[0]?.location;
    const failure =
      location &&
      Number.isInteger(location.line) &&
      /^(pilot|hosted-styles)\.spec\.ts$/.test(spec.file)
        ? ` (${spec.file}:${location.line})`
        : "";
    const timing =
      typeof result?.duration === "number" ? ` ${result.duration}ms` : "";
    lines.push(
      `${result?.status ?? "missing"} ${spec.title}${failure}${timing}`,
    );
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
  return lines;
}
