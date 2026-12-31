import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, vi } from "vitest";
import type {
  BrowserDiagnostic,
  HostedCase,
} from "./hosted-acceptance-report.mts";

export async function mixedReport(
  empty: boolean | "malformed",
  duration?: number,
): Promise<{
  cases: HostedCase[];
  diagnostic: BrowserDiagnostic;
  published: boolean;
}> {
  const directory = await mkdtemp(join(tmpdir(), "browser-report-"));
  try {
    await mkdir(join(directory, "e2e"));
    await writeFile(
      join(directory, "e2e/required-cases.json"),
      JSON.stringify(["login", "week"]),
    );
    const spec = (title: string, results: unknown) => ({
      title,
      file: "pilot.spec.ts",
      tests: [{ results }],
    });
    const specs = [
      spec("login", [
        {
          status: "failed",
          duration,
          annotations:
            empty === "malformed"
              ? [
                  null,
                  {
                    type: "shared-week-save",
                    description: { toString: "fixture-private" },
                  },
                ]
              : [],
          errors: [{ message: "fixture-private" }],
        },
      ]),
    ];
    if (empty === "malformed") {
      specs.unshift(spec("fixture-private", {}));
      specs.push(
        spec("week", undefined),
        spec("week", { raw: "fixture-private" }),
      );
    } else if (empty) specs.push(spec("week", []));
    const executable = join(directory, "browser");
    await writeFile(
      executable,
      `#!/bin/sh\necho '${JSON.stringify({ suites: [{ specs }] })}' > "$PLAYWRIGHT_JSON_OUTPUT_FILE"\nexit 1\n`,
      { mode: 0o700 },
    );
    const runner = "./run-hosted-acceptance.mjs";
    const { browserSmoke } = await import(runner);
    const observeCases =
      vi.fn<(cases: HostedCase[], diagnostic: BrowserDiagnostic) => void>();
    const collectEvidence = vi.fn();
    await expect(
      browserSmoke(directory, {}, executable, [], {
        observeCases,
        collectEvidence,
      }),
    ).rejects.toThrow("did not pass");
    expect(observeCases).toHaveBeenCalledTimes(1);
    const [cases, diagnostic] = observeCases.mock.calls[0];
    return {
      cases,
      diagnostic,
      published: collectEvidence.mock.calls.length > 0,
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
