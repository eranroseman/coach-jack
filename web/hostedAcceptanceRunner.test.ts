// @vitest-environment node
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";

test("only the disposable Coach evidence adapter emits tool order", async () => {
  const production = await import("../convex/coachToolEvidence");
  // The staged app type-checks this test, but the adapter has been copied
  // over the production module there.
  const adapterPath = "../scripts/hosted-acceptance/convex/coachToolEvidence";
  const disposable: typeof production = await import(adapterPath);
  expect(production.coachToolEvidence.onTurn).toBeUndefined();
  expect(production.coachToolEvidence.onGatewayFailure).toBeUndefined();
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    const save = {
      type: "tool-call",
      toolName: "draftActivities",
      toolCallId: "private-save-id",
      input: "private-tool-input",
    } as const;
    const progress = {
      ...save,
      toolName: "readProgress",
      toolCallId: "private-progress-id",
    };
    const rejected = {
      ...progress,
      toolCallId: "private-rejected-id",
    };
    const failed = {
      ...progress,
      toolCallId: "private-failed-id",
    };
    const firstStep = {
      toolCalls: [save, progress],
      toolResults: [
        {
          ...progress,
          type: "tool-result" as const,
          output: { error: "OPERATION_UNAVAILABLE" },
        },
        {
          ...save,
          type: "tool-result" as const,
          output: "private-tool-output",
        },
      ],
      request: { body: "private-step-request" },
      text: "private-step-reply",
    };
    const secondStep = {
      toolCalls: [
        rejected,
        failed,
        {
          ...save,
          toolName: "private-tool-name",
          toolCallId: "private-missing-id",
        },
      ],
      toolResults: [
        {
          ...rejected,
          type: "tool-result" as const,
          output: { error: "INVALID_CONTINUATION" },
        },
        {
          ...failed,
          type: "tool-result" as const,
          output: { error: "private-tool-error" },
        },
      ],
    };
    const ambiguousDate = {
      type: "tool-call",
      toolName: "beginCoachWork",
      toolCallId: "private-work-id",
      input: "private-tool-input",
    } as const;
    const decisionStep = {
      toolCalls: [ambiguousDate],
      toolResults: [
        {
          ...ambiguousDate,
          type: "tool-result" as const,
          output: { error: "AMBIGUOUS_ACTIVITY_DATE" },
        },
      ],
    };
    const toolNames = ["draftActivities", "readProgress", "beginCoachWork"];
    disposable.coachToolEvidence.onTurn?.(
      2,
      [firstStep, secondStep, decisionStep],
      toolNames,
    );
    disposable.coachToolEvidence.onTurn?.(
      3,
      [{ toolCalls: [], toolResults: [] }],
      toolNames,
    );

    expect(log).toHaveBeenCalledTimes(2);
    const [marker, emptyMarker] = log.mock.calls.map((args) => {
      const prefix = "COACH_ACCEPTANCE_TOOLS ";
      expect(args).toHaveLength(1);
      expect(args[0]).toMatch(/^COACH_ACCEPTANCE_TOOLS [^\n]+$/);
      expect(args[0]).not.toContain("private-");
      return JSON.parse(args[0].slice(prefix.length));
    });
    expect(marker).toEqual({
      sequence: 2,
      calls: [
        { stepIndex: 0, name: "draftActivities", status: "ok" },
        { stepIndex: 0, name: "readProgress", status: "unavailable" },
        {
          stepIndex: 1,
          name: "readProgress",
          status: "invalid_continuation",
        },
        { stepIndex: 1, name: "readProgress", status: "error" },
        { stepIndex: 1, name: "unknown", status: "no_result" },
        {
          stepIndex: 2,
          name: "beginCoachWork",
          status: "ambiguous_activity_date",
        },
      ],
    });
    expect(emptyMarker).toEqual({ sequence: 3, calls: [] });
  } finally {
    log.mockRestore();
  }
});

test("the hosted workflow checks configuration before installing packages or Chromium", async () => {
  const workflow = await readFile(
    ".github/workflows/hosted-acceptance.yml",
    "utf8",
  );
  const preflight = workflow.indexOf(
    "node scripts/run-hosted-acceptance.mjs --check-config",
  );
  expect(preflight).toBeGreaterThan(-1);
  expect(preflight).toBeLessThan(workflow.indexOf("run: npm ci"));
  expect(preflight).toBeLessThan(
    workflow.indexOf("run: npx playwright install"),
  );
  expect(workflow).toContain("github.ref == 'refs/heads/main'");
  expect(workflow).toMatch(/inputs:\s+candidate_branch:/);
  expect(workflow).toContain("candidate_sha:");
  expect(workflow).toContain("fetch-depth: 0");
  expect(workflow).toContain(
    '"$CANDIDATE_BRANCH" --app-source "$CANDIDATE_SHA"',
  );
});

test("the PR browser job executes Chromium without hosted credentials", async () => {
  const workflow = await readFile(".github/workflows/tests.yml", "utf8");
  const browser = workflow.match(
    / {2}browser-smoke:\n([\s\S]*?)(?=\n {2}[a-z][a-z-]*:\n|$)/,
  )?.[0];
  const web = workflow.match(
    / {2}web:\n([\s\S]*?)(?=\n {2}[a-z][a-z-]*:\n|$)/,
  )?.[0];
  expect(workflow).toMatch(/permissions:\s+contents: read/);
  expect(web).toContain("run: npm run verify");
  expect(browser).toBeDefined();
  expect(browser).toMatch(/timeout-minutes:\s*4/);
  expect(browser).toMatch(
    /npm ci[\s\S]+playwright install --with-deps chromium[\s\S]+npm run acceptance:local/,
  );
  expect(browser).toMatch(/persist-credentials:\s*false/);
  expect(browser).not.toMatch(/secrets\.|environment:/);
});

test("release changes run reusable checks before hosted evidence and gated production", async () => {
  const [tests, release, legacy] = await Promise.all(
    ["tests", "release", "hosted-acceptance"].map((name) =>
      readFile(`.github/workflows/${name}.yml`, "utf8"),
    ),
  );
  expect(tests).toMatch(
    /\non:\s+pull_request:\s+workflow_call:\s+permissions:/,
  );
  expect(tests).not.toMatch(/secrets\.|environment:/);
  expect(release).toMatch(/push:\s+branches: \[main\]\s+workflow_dispatch:/);
  expect(release.split("\njobs:\n")[1]?.match(/^ {2}[^\s]+:/gm)).toEqual([
    "  changes:",
    "  checks:",
    "  hosted:",
    "  evidence:",
    "  production:",
  ]);
  expect(release).toContain(
    'node scripts/release-changes.mts classify "$PUSH_BEFORE" "$GITHUB_SHA"',
  );
  expect(release).toMatch(
    /checks:\s+needs: changes\s+if: needs.changes.outputs.kind == 'app' \|\| needs.changes.outputs.kind == 'prompt' \|\| needs.changes.outputs.kind == 'manual'\s+uses: \.\/\.github\/workflows\/tests.yml/,
  );
  expect(release).toMatch(/hosted:\s+needs: checks\s/);
  expect(release).toContain("environment: hosted-acceptance");
  const [beforeProduction, production] = release.split("\n  production:");
  expect(beforeProduction).not.toMatch(/CONVEX_DEPLOY_KEY|deployments: write/);
  const evidence = beforeProduction.split("\n  evidence:")[1];
  expect(evidence).not.toMatch(/secrets\.|GH_TOKEN|environment:/);
  expect(evidence).toContain("--verify-only");
  for (const job of [evidence, production]) {
    expect(job).toContain(
      `PILOT_REVIEW_MODEL: \${{ needs.hosted.outputs.review_model }}`,
    );
    for (const name of [
      "hosted-evidence",
      "prior-release",
      "transition-evidence",
      "prompt-evidence",
    ]) {
      expect(job).toContain(`name: ${name}-\${{ github.run_attempt }}`);
      expect(job).toContain(`$RUNNER_TEMP/${name}/${name}.json`);
    }
  }
  expect(production).toContain("needs: [hosted, evidence]");
  expect(production).toContain(
    "if: github.event_name == 'push' && github.ref == 'refs/heads/main' && vars.COACH_JACK_AUTOMATIC_PRODUCTION == 'true'",
  );
  expect(production).toContain("environment: production");
  expect(production).toMatch(
    /group: coach-jack-production\s+cancel-in-progress: false/,
  );
  expect(production).toContain("deployments: write");
  for (const workflow of [release, legacy]) {
    expect(workflow).toMatch(
      /group: hosted-acceptance\s+queue: max\s+cancel-in-progress: false/,
    );
  }
  expect(release).toMatch(
    /if: github.event_name == 'push'[\s\S]+release-changes.mts verify-current[\s\S]+npm run acceptance:hosted/,
  );
  expect(release).toMatch(
    /uses: actions\/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9\s+with:\s+name: hosted-evidence-\$\{\{ github.run_attempt \}\}\s+path: \$\{\{ runner.temp \}\}\/hosted-evidence.json\s+if-no-files-found: error/,
  );
});

test("configuration preflight reports invalid and missing setting names without their values", () => {
  const result = spawnSync(
    process.execPath,
    ["scripts/run-hosted-acceptance.mjs", "--check-config"],
    {
      encoding: "utf8",
      env: { PILOT_CONVEX_PROJECT: "invalid-project-value" },
    },
  );
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("PILOT_CONVEX_PROJECT");
  expect(result.stderr).toContain("PILOT_CONVEX_ACCESS_TOKEN");
  expect(result.stderr).toContain("PILOT_KILO_API_KEY");
  expect(result.stderr).not.toContain("invalid-project-value");
});

test("valid configuration can be checked before dependencies are installed", async () => {
  const fixture = await mkdtemp(join(tmpdir(), "acceptance-config-test-"));
  try {
    const runner = join(fixture, "scripts/run-hosted-acceptance.mjs");
    await mkdir(join(fixture, "scripts"));
    await cp("scripts/run-hosted-acceptance.mjs", runner);
    const result = spawnSync(process.execPath, [runner, "--check-config"], {
      cwd: fixture,
      encoding: "utf8",
      env: {
        PILOT_CONVEX_PROJECT: "fictional-team:fictional-project",
        PILOT_CONVEX_ACCESS_TOKEN: "fake-token",
        PILOT_KILO_API_KEY: "fake-gateway-key",
      },
    });
    expect(result.status, result.stderr).toBe(0);
    expect(`${result.stdout}${result.stderr}`).not.toMatch(
      /fake-token|fake-gateway-key/,
    );
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("the acceptance runner rejects an unscoped deployment key without disposable-project credentials", async () => {
  const fixture = await mkdtemp(join(tmpdir(), "acceptance-runner-test-"));
  try {
    await mkdir(join(fixture, "scripts/hosted-acceptance/convex"), {
      recursive: true,
    });
    await mkdir(join(fixture, "node_modules/.bin"), { recursive: true });
    await mkdir(join(fixture, "convex"));
    await mkdir(join(fixture, "web"));
    await cp(
      "scripts/run-hosted-acceptance.mjs",
      join(fixture, "scripts/run-hosted-acceptance.mjs"),
    );
    await writeFile(
      join(fixture, "convex/convex.config.ts"),
      'import { defineApp } from "convex/server";\n  env: {\napp.use(staticHosting);',
    );
    await writeFile(
      join(fixture, "web/main.tsx"),
      'import App from "./App";\n      <App />',
    );
    for (const file of [
      "package.json",
      "index.html",
      "vite.config.ts",
      "tsconfig.json",
    ]) {
      await writeFile(join(fixture, file), "{}");
    }
    const marker = join(fixture, "deployment-command-ran");
    const fakeConvex = join(fixture, "node_modules/.bin/convex");
    await writeFile(
      fakeConvex,
      '#!/bin/sh\nprintf called > "$TEST_MARKER"\nexit 1\n',
      { mode: 0o755 },
    );
    const result = spawnSync(
      process.execPath,
      [join(fixture, "scripts/run-hosted-acceptance.mjs")],
      {
        cwd: fixture,
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          TEST_MARKER: marker,
          CONVEX_DEPLOY_KEY: "dev:fictional|fake",
          PILOT_BASE_URL: "https://fictional.convex.site",
        },
      },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Hosted acceptance deployment is disabled");
    expect(existsSync(marker)).toBe(false);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

const runnerPath = "../scripts/run-hosted-acceptance.mjs";

test("only a same-repository branch tip built on main can pin the app and prompt", async () => {
  const directory = await mkdtemp(join(tmpdir(), "acceptance-candidate-"));
  try {
    const git = (...args: string[]) => {
      const result = spawnSync("git", args, {
        cwd: directory,
        encoding: "utf8",
      });
      expect(result.status, result.stderr).toBe(0);
      return result.stdout.trim();
    };
    const commit = async (contents: string) => {
      await writeFile(join(directory, "fixture.txt"), contents);
      git("add", "fixture.txt");
      git("commit", "-qm", contents);
      return git("rev-parse", "HEAD");
    };
    git("init", "-q", "-b", "main");
    git("config", "user.email", "fixture@example.test");
    git("config", "user.name", "Fictional fixture author");
    const main = await commit("main");
    git("update-ref", "refs/remotes/origin/main", main);
    git("switch", "-qc", "reviewed");
    const candidate = await commit("candidate");
    git("update-ref", "refs/remotes/origin/reviewed", candidate);
    git("update-ref", "refs/remotes/fork/foreign", candidate);
    git("switch", "-q", "main");

    const { selectHostedRevision } = await import(runnerPath);
    const select = (
      branch?: string,
      appSource?: string,
      promptSource?: string,
    ) => selectHostedRevision(directory, { branch, appSource, promptSource });
    expect(select(undefined, undefined, candidate)).toEqual({
      appCommit: main,
      source: candidate,
    });
    expect(select("reviewed", candidate)).toEqual({
      appCommit: candidate,
      source: candidate,
    });
    expect(() => select("reviewed")).toThrow(/provided together/);
    expect(() => select("reviewed", "HEAD")).toThrow(/full.*commit SHA/);
    expect(() => select("reviewed", candidate, main)).toThrow(/same commit/);
    expect(() => select("foreign", candidate)).toThrow(/origin branch tip/);
    expect(() => select("reviewed", main)).toThrow(/origin branch tip/);

    const advancedMain = await commit("advanced main");
    git("update-ref", "refs/remotes/origin/main", advancedMain);
    expect(() => select("reviewed", candidate)).toThrow(
      /must contain origin\/main/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("candidate app files and dependency lock are selected before disposable provisioning", async () => {
  const directory = await mkdtemp(join(tmpdir(), "acceptance-candidate-app-"));
  try {
    const git = (...args: string[]) => {
      const result = spawnSync("git", args, {
        cwd: directory,
        encoding: "utf8",
      });
      expect(result.status, result.stderr).toBe(0);
      return result.stdout.trim();
    };
    const save = (name: string, body: string, mode = 0o644) =>
      writeFile(join(directory, name), body, { mode });
    for (const path of [
      "scripts/hosted-acceptance/convex",
      "node_modules/.bin",
      "convex",
      "web",
      "e2e",
      "bin",
    ]) {
      await mkdir(join(directory, path), { recursive: true });
    }
    await cp(
      "scripts/run-hosted-acceptance.mjs",
      join(directory, "scripts/run-hosted-acceptance.mjs"),
    );
    await save(
      "convex/convex.config.ts",
      'import { defineApp } from "convex/server";\napp.use(staticHosting);',
    );
    await save("web/main.tsx", 'import App from "./App";\n      <App />');
    await save("web/revision.txt", "main application");
    await save("convex/coachToolEvidence.ts", "production observer slot");
    await save(
      "scripts/hosted-acceptance/convex/coachToolEvidence.ts",
      "main acceptance adapter",
    );
    await save("scripts/hosted-acceptance/convex/acceptanceAuth.ts", "fixture");
    await save("e2e/fixture.spec.ts", "fixture test");
    for (const file of [
      "package.json",
      "index.html",
      "vite.config.ts",
      "tsconfig.json",
      "playwright.config.ts",
    ]) {
      await save(file, "{}");
    }
    await save("package-lock.json", "main lock");
    git("init", "-q", "-b", "main");
    git("config", "user.email", "fixture@example.test");
    git("config", "user.name", "Fictional fixture author");
    git(
      "add",
      "convex",
      "web",
      "scripts/hosted-acceptance",
      "e2e",
      "package-lock.json",
      "package.json",
      "index.html",
      "vite.config.ts",
      "tsconfig.json",
      "playwright.config.ts",
    );
    git("commit", "-qm", "main");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("switch", "-qc", "reviewed");
    await save("web/revision.txt", "candidate application");
    await save("package-lock.json", "candidate lock");
    await save(
      "scripts/hosted-acceptance/convex/coachToolEvidence.ts",
      "candidate acceptance adapter",
    );
    git("commit", "-qam", "candidate");
    git("update-ref", "refs/remotes/origin/reviewed", "HEAD");
    const sha = git("rev-parse", "HEAD");
    git("switch", "-q", "main");

    const installed = join(directory, "candidate-installed");
    const provisioned = join(directory, "candidate-provisioned");
    await save(
      "bin/npm",
      `#!/bin/sh
set -eu
test "$1" = ci
test -z "\${PILOT_CONVEX_ACCESS_TOKEN-}\${PILOT_KILO_API_KEY-}\${CONVEX_OVERRIDE_ACCESS_TOKEN-}"
test "$(cat package-lock.json)" = 'candidate lock'
test "$(cat web/revision.txt)" = 'candidate application'
mkdir -p node_modules/.bin
printf '#!/bin/sh\\nexit 0\\n' > node_modules/.bin/playwright
chmod +x node_modules/.bin/playwright
printf checked > '${installed}'
`,
      0o700,
    );
    await save(
      "node_modules/.bin/convex",
      `#!/bin/sh
test -e '${installed}' || exit 2
test "$(cat web/revision.txt)" = 'candidate application' || exit 2
test "$(cat convex/coachToolEvidence.ts)" = 'candidate acceptance adapter' || exit 2
printf checked > '${provisioned}'
exit 1
`,
      0o700,
    );
    const result = spawnSync(
      process.execPath,
      [
        "scripts/run-hosted-acceptance.mjs",
        "--candidate-branch",
        "reviewed",
        "--app-source",
        sha,
      ],
      {
        cwd: directory,
        encoding: "utf8",
        env: {
          PATH: `${join(directory, "bin")}:${process.env.PATH}`,
          PILOT_CONVEX_PROJECT: "fictional-team:fictional-project",
          PILOT_CONVEX_ACCESS_TOKEN: "fixture-token",
          PILOT_KILO_API_KEY: "fixture-key",
        },
      },
    );
    expect(result.stderr).toMatch(
      /Hosted acceptance step failed \([^\n]*\/convex deployment\)/,
    );
    expect(await readFile(installed, "utf8")).toBe("checked");
    expect(await readFile(provisioned, "utf8")).toBe("checked");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("stages and activates the committed candidate before the browser suite", async () => {
  const { evaluateCandidate } = await import(runnerPath);
  const events: string[] = [];
  const appCommit = "a".repeat(40);
  const sourceCommit = "b".repeat(40);
  const fingerprint = "c".repeat(64);
  const activationId = "activation";
  const revision = { revisionId: "revision", fingerprint, sourceCommit };
  const selection = { model: "fixture/model", providers: ["fixture"] };
  const active = {
    activationId,
    revision,
    selection,
    private: "fixture-private",
  };
  const closing = { active, selection };
  const options = {
    appCommit,
    source: sourceCommit,
    deployment: "fake-test-123",
    deploy: () => events.push("deploy"),
    operator: {
      stage(source: string) {
        expect(source).toBe(sourceCommit);
        events.push("stage");
        return revision;
      },
      invoke(name: string, input: object) {
        if (name === "coachPrompts:status") return closing;
        expect(name).toBe("acceptancePrompt:activateCandidate");
        expect(input).toMatchObject({
          revisionId: revision.revisionId,
          expectedActivationId: null,
        });
        events.push("activateCandidate");
        return active;
      },
    },
    browser: () => events.push("browser"),
  };
  const metadata = await evaluateCandidate(options);
  expect(events).toEqual(["deploy", "stage", "activateCandidate", "browser"]);
  expect(metadata).toMatchObject({
    appCommit,
    sourceCommit,
    fingerprint,
    activationId,
    gateway: "kilo",
    ...selection,
  });
  expect(JSON.stringify(metadata)).not.toContain("fixture-private");
  closing.selection = { ...selection, providers: ["changed"] };
  await expect(evaluateCandidate(options)).rejects.toThrow(/incomplete/);
  closing.selection = selection;
  closing.active = { ...active, activationId: "changed" };
  await expect(evaluateCandidate(options)).rejects.toThrow(/incomplete/);
  closing.active = active;
  for (const providers of [[], ["fixture", "fixture"]]) {
    selection.providers = providers;
    const browser = vi.fn(() => {
      throw Error("fixture browser failure");
    });
    await expect(evaluateCandidate({ ...options, browser })).rejects.toThrow(
      /candidate activation/,
    );
    expect(browser).not.toHaveBeenCalled();
  }
});

test("a successful browser process must pass every required case in the candidate", async () => {
  const { browserSmoke } = await import(runnerPath);
  const titles = ["first candidate case", "second candidate case"];
  const directory = await mkdtemp(join(tmpdir(), "acceptance-report-"));
  try {
    const executable = join(directory, "fake-playwright");
    await writeFile(
      executable,
      `#!/bin/sh\nprintf "%s" "$REPORT" > "$PLAYWRIGHT_JSON_OUTPUT_FILE"\nexit "\${EXIT_CODE:-0}"\n`,
      { mode: 0o700 },
    );
    await mkdir(join(directory, "e2e"));
    await writeFile(
      join(directory, "e2e/required-cases.json"),
      JSON.stringify(titles),
    );
    const specs = titles.map((title: string) => ({
      title,
      tests: [{ results: [{ status: "passed" }] }],
    }));
    const run = () =>
      browserSmoke(
        directory,
        { REPORT: JSON.stringify({ suites: [{ specs }] }) },
        executable,
      );
    await run();
    await expect(
      browserSmoke(
        directory,
        { REPORT: JSON.stringify({ suites: [{ specs }] }) },
        executable,
        ["an existing required case"],
      ),
    ).rejects.toThrow(/did not pass/);
    specs[0].tests[0].results[0].status = "skipped";
    await expect(run()).rejects.toThrow(/did not pass/);
    specs.shift();
    await expect(run()).rejects.toThrow(/did not pass/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("hosted retries stay separate from evidence and cannot mask duplicate tests", async () => {
  const { browserSmoke } = await import(runnerPath);
  const directory = await mkdtemp(join(tmpdir(), "acceptance-report-"));
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    const executable = join(directory, "fake-playwright");
    await writeFile(
      executable,
      `#!/bin/sh\nprintf "%s" "$REPORT" > "$PLAYWRIGHT_JSON_OUTPUT_FILE"\nexit "\${EXIT_CODE:-0}"\n`,
      { mode: 0o700 },
    );
    await mkdir(join(directory, "e2e"));
    const manifest = join(directory, "e2e/required-cases.json");
    const save = (titles: string[]) =>
      writeFile(manifest, JSON.stringify(titles));
    const results = [
      { status: "failed", errors: [{ message: "private-sentinel" }] },
      { status: "passed", duration: 7 },
    ];
    const spec = { title: "week", tests: [{ results }] };
    const collectEvidence = vi.fn();
    const observeCases = vi.fn();
    const check = (specs = [spec], EXIT_CODE = "0", baseline = ["week"]) =>
      browserSmoke(
        directory,
        { REPORT: JSON.stringify({ suites: [{ specs }] }), EXIT_CODE },
        executable,
        baseline,
        { collectEvidence, observeCases },
      );
    await save(["week"]);
    expect(await check()).toEqual(["passed week 7ms"]);
    expect(collectEvidence).toHaveBeenCalledWith(
      [{ id: "week", status: "passed", durationMs: 7 }],
      ["week"],
    );
    expect(log).toHaveBeenCalledWith("Required browser retries 1");
    expect(JSON.stringify(log.mock.calls)).not.toContain("private-sentinel");
    await expect(check([spec, spec])).rejects.toThrow(/did not pass/);
    await expect(check([spec], "1")).rejects.toThrow(/did not pass/);
    const failed = {
      title: "week",
      tests: [{ results: [{ status: "failed", duration: 5 }] }],
    };
    await expect(check([failed], "1")).rejects.toThrow(/did not pass/);
    expect(observeCases).toHaveBeenLastCalledWith(
      [{ id: "week", status: "failed", durationMs: 5 }],
      { failures: [{ id: "week", status: "failed" }], gaps: [] },
      {
        failures: [{ id: "week", locations: [], coach: [] }],
        cleanupUnconfirmed: [],
      },
    );
    await expect(check([spec], "0", ["week", "week"])).rejects.toThrow(
      /Invalid required/,
    );
    await expect(check([spec], "0", [" "])).rejects.toThrow(/Invalid required/);
    await save(["week", "week"]);
    await expect(check()).rejects.toThrow(/Invalid required/);
    expect(collectEvidence).toHaveBeenCalledTimes(1);
  } finally {
    log.mockRestore();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a failed hosted attempt writes a separate private diagnostic file", async () => {
  const directory = await mkdtemp(join(tmpdir(), "acceptance-diagnostic-"));
  try {
    const diagnostic = join(directory, "failure.json");
    const evidence = join(directory, "evidence.json");
    const result = spawnSync(
      process.execPath,
      [
        "scripts/run-hosted-acceptance.mjs",
        "--failure-diagnostic-file",
        diagnostic,
        "--evidence-file",
        evidence,
      ],
      {
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          GITHUB_ACTIONS: "true",
          GITHUB_RUN_ID: "1234",
          GITHUB_RUN_ATTEMPT: "2",
          PILOT_CONVEX_PROJECT: "fixture-private-sentinel",
        },
      },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Hosted acceptance deployment is disabled");
    const contents = await readFile(diagnostic, "utf8");
    expect(JSON.parse(contents)).toMatchObject({
      version: 1,
      attemptId: expect.stringMatching(
        /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
      ),
      runId: "1234",
      runAttempt: 2,
    });
    expect(contents).not.toContain("fixture-private-sentinel");
    expect(existsSync(evidence)).toBe(false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("the hosted worker trial enforces one or two workers", async () => {
  const { browserSmoke } = await import(runnerPath);
  const directory = await mkdtemp(join(tmpdir(), "acceptance-workers-"));
  try {
    const executable = join(directory, "fake-playwright");
    const invocation = join(directory, "invocation");
    await writeFile(
      executable,
      '#!/bin/sh\nprintf "%s\\n" "$@" "$PILOT_BROWSER_WORKERS" > "$INVOCATION"\nprintf "%s" "$REPORT" > "$PLAYWRIGHT_JSON_OUTPUT_FILE"\n',
      { mode: 0o700 },
    );
    await mkdir(join(directory, "e2e"));
    await writeFile(join(directory, "e2e/required-cases.json"), '["fixture"]');
    const suites = [
      {
        specs: [
          { title: "fixture", tests: [{ results: [{ status: "passed" }] }] },
        ],
      },
    ];
    const env = { INVOCATION: invocation, REPORT: JSON.stringify({ suites }) };
    expect(await browserSmoke(directory, env, executable)).toEqual([
      "passed fixture",
    ]);
    expect(await readFile(invocation, "utf8")).toMatch(
      /--workers(?:=|\n)1\n[\s\S]*1\n$/,
    );
    expect(
      await browserSmoke(directory, env, executable, [], { workers: 2 }),
    ).toEqual(["passed fixture"]);
    expect(await readFile(invocation, "utf8")).toMatch(
      /--workers(?:=|\n)2\n[\s\S]*2\n$/,
    );
    for (const workers of ["0", "3", "02", "two"]) {
      const result = spawnSync(
        process.execPath,
        [
          "scripts/run-hosted-acceptance.mjs",
          "--check-config",
          "--browser-workers",
          workers,
        ],
        {
          encoding: "utf8",
        },
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/Supply --browser-workers 1 or 2/);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
