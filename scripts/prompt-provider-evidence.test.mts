import { describe, expect, it } from "vitest";
import {
  lookupRoutes,
  verifyObservedRoutes,
} from "./prompt-provider-evidence.mts";
import defaultPolicy from "./prompt-retention-policy.json";

const first = {
  requestId: "fictional-request-one",
  inferenceIdentity: "fictional-inference",
  model: "fictional-model",
  requestedAt: "2026-12-28T19:00:00.000Z",
};
const second = { ...first, requestId: "fictional-request-two" };
const firstRow = { ...first, provider: "azure", status: "completed" } as const;
const secondRow = {
  ...second,
  provider: "amazon-bedrock",
  status: "completed",
} as const;

const approvals = ["kilo", "azure", "amazon-bedrock"].map((provider) => ({
  provider,
  reference: `https://example.test/policies/${provider}`,
  reviewedOn: "2026-12-01",
  expiresOn: "2026-12-31",
}));
const exactTwoRequestFixture = {
  requests: [first, second],
  records: [secondRow, firstRow],
  expectedModel: first.model,
  allowedProviders: ["azure", "amazon-bedrock"],
  policy: { approvals },
  runStartedAt: new Date("2026-12-28T18:59:00Z"),
  now: new Date("2026-12-28T19:03:00Z"),
};

describe("verifyObservedRoutes", () => {
  it("route matches each request, including two calls in the same second", () => {
    expect(verifyObservedRoutes(exactTwoRequestFixture)).toEqual({
      matchedRequests: 2,
      providerCounts: { azure: 1, "amazon-bedrock": 1 },
      policyReferences: approvals,
    });
  });

  it("rejects aggregate-only evidence and empty observations", () => {
    expect(() =>
      verifyObservedRoutes({ ...exactTwoRequestFixture, records: [] }),
    ).toThrow("ROUTE_EVIDENCE_MISSING");
    expect(() =>
      verifyObservedRoutes({ ...exactTwoRequestFixture, requests: [] }),
    ).toThrow("ROUTE_EVIDENCE_MISSING");
  });

  it("rejects duplicate provider rows or duplicate observations", () => {
    expect(() =>
      verifyObservedRoutes({
        ...exactTwoRequestFixture,
        records: [firstRow, firstRow],
      }),
    ).toThrow("ROUTE_EVIDENCE_AMBIGUOUS");
    expect(() =>
      verifyObservedRoutes({
        ...exactTwoRequestFixture,
        requests: [first, first],
      }),
    ).toThrow("ROUTE_EVIDENCE_AMBIGUOUS");
  });

  it.each([
    { ...firstRow, inferenceIdentity: "other-inference" },
    { ...firstRow, model: "other-model" },
    { ...firstRow, requestedAt: "2026-12-28T19:00:00.500Z" },
    { ...firstRow, status: undefined } as unknown as typeof firstRow,
  ])("rejects inconsistent or incomplete route evidence", (row) => {
    expect(() =>
      verifyObservedRoutes({
        ...exactTwoRequestFixture,
        records: [secondRow, row],
      }),
    ).toThrow("ROUTE_EVIDENCE_MISMATCH");
  });

  it("rejects a different request with identical model and time", () => {
    const unrelated = { ...firstRow, requestId: "other-request" };
    expect(() =>
      verifyObservedRoutes({
        ...exactTwoRequestFixture,
        records: [secondRow, unrelated],
      }),
    ).toThrow("ROUTE_EVIDENCE_MISSING");
  });

  it("rejects observations beyond the run window", () => {
    expect(() =>
      verifyObservedRoutes({
        ...exactTwoRequestFixture,
        now: new Date("2026-12-28T18:59:59Z"),
      }),
    ).toThrow("ROUTE_EVIDENCE_MISMATCH");
  });

  it("rejects matching evidence from before the trusted run started", () => {
    expect(() =>
      verifyObservedRoutes({
        ...exactTwoRequestFixture,
        runStartedAt: new Date("2026-12-28T19:01:00Z"),
      }),
    ).toThrow("ROUTE_EVIDENCE_MISMATCH");
  });

  it.each([
    { runStartedAt: new Date(Number.NaN) },
    { now: new Date(Number.NaN) },
    { runStartedAt: new Date("2026-12-28T19:04:00Z") },
  ])("rejects an invalid trusted run window", (window) => {
    expect(() =>
      verifyObservedRoutes({ ...exactTwoRequestFixture, ...window }),
    ).toThrow("ROUTE_EVIDENCE_MISMATCH");
  });

  it("requires the policy to cover the run before the first request", () => {
    expect(() =>
      verifyObservedRoutes({
        ...exactTwoRequestFixture,
        runStartedAt: new Date("2026-11-30T23:59:59Z"),
      }),
    ).toThrow("RETENTION_EVIDENCE_INVALID");
  });

  it("rejects unknown and disallowed providers", () => {
    expect(() =>
      verifyObservedRoutes({
        ...exactTwoRequestFixture,
        records: [{ ...firstRow, provider: "somewhere" }, secondRow],
        allowedProviders: ["somewhere", "amazon-bedrock"],
      }),
    ).toThrow("ROUTE_PROVIDER_UNKNOWN");
    expect(() =>
      verifyObservedRoutes({
        ...exactTwoRequestFixture,
        allowedProviders: ["amazon-bedrock"],
      }),
    ).toThrow("ROUTE_PROVIDER_DISALLOWED");
  });

  it("requires an approved gateway and provider policy", () => {
    expect(() =>
      verifyObservedRoutes({
        ...exactTwoRequestFixture,
        policy: defaultPolicy,
      }),
    ).toThrow("RETENTION_EVIDENCE_UNAPPROVED");
    expect(() =>
      verifyObservedRoutes({
        ...exactTwoRequestFixture,
        policy: { approvals: approvals.slice(1) },
      }),
    ).toThrow("RETENTION_EVIDENCE_UNAPPROVED");
  });

  it("rejects expired retention evidence", () => {
    expect(() =>
      verifyObservedRoutes({
        ...exactTwoRequestFixture,
        now: new Date("2027-01-01T00:00:00Z"),
      }),
    ).toThrow("RETENTION_EVIDENCE_EXPIRED");
  });

  it.each([
    { reference: "http://example.test/policies/kilo" },
    { reference: "https://example.test/policies/kilo?token=private" },
    { reference: "https://example.test/policies/kilo#token=private" },
    { reviewedOn: "2026-12-29" },
    { expiresOn: "2026-12-32" },
  ])("rejects invalid or out-of-window policy evidence", (override) => {
    expect(() =>
      verifyObservedRoutes({
        ...exactTwoRequestFixture,
        policy: {
          approvals: [{ ...approvals[0], ...override }, ...approvals.slice(1)],
        },
      }),
    ).toThrow("RETENTION_EVIDENCE_INVALID");
  });

  it("never includes extra policy or request fields in approval", () => {
    const approval = verifyObservedRoutes({
      ...exactTwoRequestFixture,
      policy: {
        approvals: approvals.map((entry) => ({
          ...entry,
          privateNote: "private",
        })),
      },
    });
    expect(approval.policyReferences).toEqual(approvals);
    expect(JSON.stringify(approval)).not.toContain("fictional");
  });
});

it("reports unavailable request-level lookup as blocked", async () => {
  await expect(lookupRoutes([first, second])).rejects.toThrow(
    "ROUTE_EVIDENCE_UNAVAILABLE",
  );
});
