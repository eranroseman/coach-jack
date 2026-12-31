import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, vi } from "vitest";
import type {
  BrowserDiagnostic,
  HostedCase,
} from "./hosted-acceptance-report.mts";

export async function readMixedBrowserReport({
  empty,
  duration,
}: {
  empty: boolean;
  duration?: number;
}) {
  const directory = await mkdtemp(join(tmpdir(), "hosted-browser-fixture-"));
  try {
    await mkdir(join(directory, "e2e"));
    await writeFile(
      join(directory, "e2e/required-cases.json"),
      JSON.stringify(["login", "week"]),
    );
    const executable = join(directory, "browser");
    const suites = [
      {
        specs: [
          {
            title: "login",
            file: "pilot.spec.ts",
            tests: [
              {
                results: [
                  {
                    duration,
                    status: "failed",
                    errors: [{ message: "private fixture" }],
                  },
                ],
              },
            ],
          },
          ...(empty
            ? [
                {
                  title: "week",
                  file: "pilot.spec.ts",
                  tests: [{ results: [] }],
                },
              ]
            : []),
        ],
      },
    ];
    await writeFile(
      executable,
      `#!/bin/sh\necho '${JSON.stringify({ suites })}' > "$PLAYWRIGHT_JSON_OUTPUT_FILE"\nexit 1\n`,
      { mode: 0o700 },
    );
    const runner = "./run-hosted-acceptance.mjs";
    const { browserSmoke } = await import(runner);
    const collectEvidence = vi.fn();
    const observeCases =
      vi.fn<(rows: HostedCase[], diagnostic: BrowserDiagnostic) => void>();
    await expect(
      browserSmoke(directory, {}, executable, [], {
        collectEvidence,
        observeCases,
      }),
    ).rejects.toThrow("did not pass");
    expect(collectEvidence).not.toHaveBeenCalled();
    const [cases, diagnostic] = observeCases.mock.calls[0];
    return { cases, diagnostic };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
