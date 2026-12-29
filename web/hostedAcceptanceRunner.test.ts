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
