type Result = {
  status: string;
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

export function formatPlaywrightReport(suites: Suite[]): string[] {
  const lines: string[] = [];
  for (const suite of suites) {
    for (const spec of suite.specs) {
      for (const test of spec.tests) {
        const result = test.results.at(-1);
        const location = result?.errors?.[0]?.location;
        const failure = location ? ` (${spec.file}:${location.line})` : "";
        lines.push(`${result?.status ?? test.status} ${spec.title}${failure}`);
        for (const { type, description } of result?.annotations ?? []) {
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
    }
    lines.push(...formatPlaywrightReport(suite.suites ?? []));
  }
  return lines;
}
