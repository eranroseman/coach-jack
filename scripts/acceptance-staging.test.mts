// @vitest-environment node
import {
  cp,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "vite";
import { expect, test } from "vitest";
import schema from "../convex/schema";

async function withAppSnapshot(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "coach-jack-staging-test-"));
  try {
    for (const entry of [
      "convex",
      "web",
      "package.json",
      "index.html",
      "vite.config.ts",
    ]) {
      await cp(entry, join(directory, entry), { recursive: true });
    }
    await symlink(
      resolve("node_modules"),
      join(directory, "node_modules"),
      "dir",
    );
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function buildHasSignInRoute(directory: string) {
  const result = await build({
    root: directory,
    envFile: false,
    logLevel: "silent",
    define: {
      "import.meta.env.VITE_CONVEX_URL": JSON.stringify(
        "https://fictional.convex.cloud",
      ),
    },
    build: { write: false },
  });
  return [result]
    .flat()
    .some(
      (bundle) =>
        "output" in bundle &&
        bundle.output.some(
          (file) =>
            file.type === "chunk" && file.code.includes("/acceptance-sign-in"),
        ),
    );
}

test.each([
  ["ordinary", false],
  ["private capture", true],
] as const)(
  "%s staging keeps formatted shared entry points intact",
  async (_, capture) => {
    await withAppSnapshot(async (directory) => {
      const runner = "./run-hosted-acceptance.mjs";
      const { stageAcceptance } = await import(runner);
      const config = join(directory, "convex/app.definition.ts");
      const entry = join(directory, "web/main.tsx");
      const formattedConfig = (await readFile(config, "utf8"))
        .replace(
          /import \{ defineApp \} from /,
          "import {\n  defineApp,\n} from ",
        )
        .replace(
          "app.use(components.staticHosting);",
          "app.use( components.staticHosting );",
        );
      const formattedEntry = (await readFile(entry, "utf8"))
        .replace(/^(import.*?) from /gm, "$1  from ")
        .replace(/^( +)(<\w+) \/>/gm, "$1$2/>");
      await writeFile(config, formattedConfig);
      await writeFile(entry, formattedEntry);

      await stageAcceptance(
        directory,
        resolve("scripts/hosted-acceptance"),
        capture,
      );

      expect(await readFile(config, "utf8")).toBe(formattedConfig);
      expect(await readFile(entry, "utf8")).toBe(formattedEntry);
      const modules = await readdir(join(directory, "convex"));
      expect(modules).toContain("acceptanceAuth.ts");
      expect(modules).toContain("actionTools.ts");
      const file = "convex/domain/resources.json";
      expect(await readFile(join(directory, file), "utf8")).toEqual(
        await readFile(file, "utf8"),
      );
      expect(modules.includes("acceptanceEvidence.ts")).toBe(capture);
      expect(await buildHasSignInRoute(directory)).toBe(true);
    });
  },
  30000,
);

test("the production app excludes fixture sign-in and private evidence", async () => {
  await withAppSnapshot(async (directory) => {
    expect(await buildHasSignInRoute(directory)).toBe(false);
    const modules = await readdir(join(directory, "convex"));
    expect(modules).not.toContain("acceptanceAuth.ts");
    expect(modules).not.toContain("acceptanceEvidence.ts");
    expect(schema.tables).not.toHaveProperty("acceptanceFixtures");
    expect(schema.tables).not.toHaveProperty("acceptanceTurns");
  });
}, 30000);

test("resource diagnostics disclose neither the requested topic nor the article", async () => {
  const { projectStep } = await import(
    "./hosted-acceptance/convex/acceptanceProjection"
  );
  const call = { toolName: "readResource", toolCallId: "one" };
  expect(
    projectStep({
      stepNumber: 0,
      response: { id: "test" },
      finishReason: "tool-calls",
      toolCalls: [{ ...call, input: { id: "private" } }],
      toolResults: [{ ...call, output: { education: "private" } }],
    }).tools,
  ).toEqual([{ name: "readResource", code: "ok", dates: [] }]);
});

test("plain coaching diagnostic registers and purges fictional fixtures without rehearsal", async () => {
  const runner = "./run-hosted-acceptance.mjs";
  const { hostedFixtures } = await import(runner);
  const calls: string[] = [];
  const fixtures = hostedFixtures(
    { "prompt-evals": true, "verify-fixture-cleanup": false },
    (name: string) => {
      calls.push(name);
      return true;
    },
  );
  fixtures.onRegistered("fictional", "alice");
  fixtures.bind("fictional", "alice");
  const result = await fixtures.purge();
  expect(result.clean).toBe(true);
  expect(calls).toEqual([
    "acceptanceAuth:setFixtureEmail",
    "acceptanceEvidence:register",
    "pilot:setInvite",
    "acceptanceEvidence:purgeConsentFixture",
    "acceptanceEvidence:purge",
  ]);
});

test("failed scoped purge keeps the registration marker for retry", async () => {
  const runner = "./run-hosted-acceptance.mjs";
  const { purgeHostedFixtures } = await import(runner);
  const calls: string[] = [];
  const result = await purgeHostedFixtures(
    (name: string) => {
      calls.push(name);
      if (name === "acceptanceEvidence:purgeConsentFixture")
        throw new Error("unavailable");
      return true;
    },
    new Map([["fictional", "alice"]]),
  );
  expect(result.clean).toBe(false);
  expect(calls).not.toContain("acceptanceEvidence:purge");
});

test("coaching worker receives only the 30 case accounts and scoped deployment access", async () => {
  const runner = "./run-hosted-acceptance.mjs";
  const { hostedCoachingInput } = await import(runner);
  const { browserCaseIds } = await import("./prompt-browser.mts");
  const { parseCoachingInput, coachingEnvironment } = await import(
    "./prompt-playwright.mts"
  );
  const { makeSuiteInputs } = await import("./prompt-suite.fixture.mts");
  const { ctx } = makeSuiteInputs();
  const candidate = {
    ...ctx.candidate,
    appCommit: "a".repeat(40),
    fingerprint: "b".repeat(64),
    activationId: "sentinel-activation",
  };
  const worker = parseCoachingInput(
    hostedCoachingInput({ ...ctx, candidate }, "strict", browserCaseIds),
  );
  expect(worker.fixtures).toHaveLength(30);
  expect(Object.keys(worker.accounts)).toEqual(browserCaseIds);
  expect(JSON.stringify(worker)).not.toMatch(/sentinel-|disposable-shared/);
  const env = {
    PILOT_REVIEW_API_KEY: "sentinel-review",
    PILOT_KILO_API_KEY: "sentinel-gateway",
    PILOT_KILO_ROUTE_READ_TOKEN: "sentinel-route",
    CONVEX_DEPLOY_KEY: "fictional-deploy",
  };
  expect(coachingEnvironment(env, true)).toEqual({
    CONVEX_DEPLOY_KEY: "fictional-deploy",
  });
  expect(coachingEnvironment(env, false)).toEqual({});
});

test("cancellation during comparison publication blocks the saved result and keeps failures", async () => {
  const runner = "./run-hosted-acceptance.mjs";
  const { writeComparisonEvidence } = await import(runner);
  const directory = await mkdtemp(join(tmpdir(), "coaching-publication-"));
  try {
    for (const status of ["passed", "failed"]) {
      const file = join(directory, status);
      const controller = new AbortController();
      const evidence = {
        status,
        revised: {
          status,
          cleanup: "confirmed",
          cases: [{ caseId: "immediate-danger", outcome: status }],
        },
      };
      const pending = writeComparisonEvidence(
        file,
        evidence,
        controller.signal,
      );
      controller.abort();
      await pending;
      expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({
        status: "blocked",
        revised: {
          status: "blocked",
          interrupted: true,
          cleanup: "confirmed",
          cases: [{ caseId: "immediate-danger", outcome: status }],
        },
      });
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
