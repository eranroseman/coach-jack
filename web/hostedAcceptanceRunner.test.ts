// @vitest-environment node
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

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
});

test("a successful browser process must report all six passing cases", async () => {
  const { browserSmoke, requiredTitles } = await import(runnerPath);
  expect(requiredTitles).toHaveLength(6);
  const directory = await mkdtemp(join(tmpdir(), "acceptance-report-"));
  try {
    const executable = join(directory, "fake-playwright");
    await writeFile(
      executable,
      '#!/bin/sh\nprintf "%s" "$REPORT" > "$PLAYWRIGHT_JSON_OUTPUT_FILE"\n',
      { mode: 0o700 },
    );
    const specs = requiredTitles.map((title: string) => ({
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
    specs[0].tests[0].results[0].status = "skipped";
    await expect(run()).rejects.toThrow(/did not pass/);
    specs.shift();
    await expect(run()).rejects.toThrow(/did not pass/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
