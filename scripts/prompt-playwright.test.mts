import { execFileSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import {
  parsePromptPlaywrightReport,
  coachingEnvironment,
  workerContext,
  type PromptPlaywrightInput,
} from "./prompt-playwright.mts";

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  execFileSync: vi.fn(() => "[]"),
}));

function spec(caseId: string) {
  const attachment = {
    caseId,
    turns: [],
    failures: [
      { caseId, outcome: "failed", stage: "setup", reason: "fixture-record" },
    ],
    verdict: {
      caseId,
      outcome: "failed",
      stage: "setup",
      reason: "fixture-record",
    },
  };
  return {
    title: caseId,
    tests: [
      {
        annotations: [{ type: "coaching-cleanup", description: "confirmed" }],
        results: [
          {
            retry: 0,
            status: "failed",
            attachments: [
              {
                name: "coaching-case",
                contentType: "application/json",
                body: Buffer.from(JSON.stringify(attachment)).toString(
                  "base64",
                ),
              },
            ],
          },
        ],
      },
    ],
  };
}
const first = "consent-first-log";
const second = "strength-intake";
describe("native coaching report", () => {
  it("accepts the synthetic coaching attachment and cleanup annotation", () => {
    expect(
      parsePromptPlaywrightReport({ suites: [{ specs: [spec(first)] }] }, [
        first,
      ]),
    ).toMatchObject({
      valid: true,
      cases: [
        {
          caseId: first,
          cleanupConfirmed: true,
          verdict: { outcome: "failed" },
        },
      ],
    });
  });
  it("retains a failure without cleanup proof and leaves an unrun case absent", () => {
    const incomplete = spec(first);
    incomplete.tests[0].annotations = [];
    expect(
      parsePromptPlaywrightReport({ suites: [{ specs: [incomplete] }] }, [
        first,
        second,
      ]),
    ).toMatchObject({
      valid: true,
      cases: [
        {
          caseId: first,
          verdict: { outcome: "failed" },
          cleanupConfirmed: false,
        },
      ],
    });
  });
  it("invalid case attachments cannot erase a valid earlier failure", () => {
    for (const change of [
      "duplicate",
      "title",
      "id",
      "retry",
      "steps",
      "json",
    ]) {
      const later = spec(second);
      const result = later.tests[0].results[0];
      const attachment = result.attachments[0];
      if (change === "duplicate") result.attachments.push(attachment);
      if (change === "title") later.title = "unknown";
      if (change === "retry") result.retry = 1;
      if (change === "json") attachment.body = "%%";
      if (change === "id" || change === "steps") {
        const data = JSON.parse(
          Buffer.from(attachment.body, "base64").toString(),
        );
        if (change === "id") data.caseId = first;
        else data.steps = [];
        attachment.body = Buffer.from(JSON.stringify(data)).toString("base64");
      }
      expect(
        parsePromptPlaywrightReport(
          { suites: [{ specs: [spec(first), later] }] },
          [first, second],
        ),
      ).toMatchObject({
        valid: false,
        cases: expect.arrayContaining([
          {
            caseId: first,
            verdict: expect.objectContaining({ outcome: "failed" }),
            cleanupConfirmed: true,
            turns: expect.any(Array),
            failures: expect.any(Array),
          },
        ]),
      });
    }
  });
  it("the coaching CLI receives only scoped fixture access", () => {
    const env = {
      CONVEX_DEPLOY_KEY: "fixture-only-deployment-value",
      PILOT_REVIEW_API_KEY: "private-reviewer-value",
      PILOT_KILO_ROUTE_BINDING: "private-route-reader-value",
    };
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const context: PromptPlaywrightInput = {
      candidate: {
        appCommit: "0".repeat(40),
        fingerprint: "0".repeat(64),
        model: "fictional/local",
        revisionId: "fixture-revision",
      },
      caseIds: [first],
      fixtures: [[first, "disposable-id"]],
      accounts: {
        [first]: { username: "alice", password: "fictional-password" },
      },
      baseUrl: "http://127.0.0.1:3000",
      mode: "strict",
    };
    try {
      const worker = workerContext(context, first);
      expect(() =>
        worker.invoke("acceptanceEvidence:read", {
          accountId: "different-account",
        }),
      ).toThrow();
      expect(() =>
        worker.invoke("acceptanceEvidence:purge", {
          accountId: "disposable-id",
        }),
      ).toThrow();
      worker.invoke("acceptanceEvidence:read", { accountId: "disposable-id" });
      const [, args, options] = vi.mocked(execFileSync).mock.lastCall!;
      expect(options).toMatchObject({
        env: { CONVEX_DEPLOY_KEY: env.CONVEX_DEPLOY_KEY },
      });
      expect(JSON.stringify(options)).not.toContain(env.PILOT_REVIEW_API_KEY);
      expect(JSON.stringify(options)).not.toContain(
        env.PILOT_KILO_ROUTE_BINDING,
      );
      const output = parsePromptPlaywrightReport(
        { suites: [{ specs: [spec(first)] }] },
        [first],
      );
      const chromium = coachingEnvironment(process.env, false);
      for (const value of Object.values(env)) {
        expect(JSON.stringify({ args, output, chromium })).not.toContain(value);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
