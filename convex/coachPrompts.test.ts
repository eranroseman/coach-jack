import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { internal } from "./_generated/api";
import { activateCoachPrompt } from "./coachPrompts";
import { MAX_COACH_PROMPT_BYTES } from "./domain/coachPrompt";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const bytes = new TextEncoder().encode(
  "Date: {{localDate}}\r\nWeek: {{isoWeek}}\r\n",
);
const input = {
  targetUrl: "https://deployment.example.test",
  sourceCommit: "a".repeat(40),
  // SHA-256 of the exact CRLF fixture, computed with Node crypto.
  fingerprint:
    "43171579832f257b3ef19e35b6ad2e5681120c4796f9fb3abf54d365393c3ebf",
};

function setup() {
  const t = convexTest(schema, modules);
  return {
    t,
    prepareStage: (stageInput = input) =>
      t.mutation(internal.coachPrompts.prepareStage, stageInput),
    stage: (
      stageInput: typeof input,
      storageId: Awaited<ReturnType<typeof store>>,
    ) => t.mutation(internal.coachPrompts.stage, { ...stageInput, storageId }),
    store,
    remove: (storageId: Awaited<ReturnType<typeof store>>) =>
      t.run((ctx) => ctx.storage.delete(storageId)),
    revisions: () =>
      t.run((ctx) => ctx.db.query("coachPromptRevisions").take(3)),
  };

  function store(blob = new Blob([bytes])) {
    return t.run((ctx) => ctx.storage.store(blob));
  }
}

describe("private coaching prompt staging", () => {
  beforeEach(() => vi.stubEnv("CONVEX_CLOUD_URL", input.targetUrl));
  afterEach(() => vi.unstubAllEnvs());

  it("stages exact bytes and reuses the revision for a repeated source", async () => {
    const { prepareStage, stage, store, revisions } = setup();
    expect(await prepareStage()).toHaveProperty(
      "uploadUrl",
      expect.any(String),
    );
    const storageId = await store();
    const revision = await stage(input, storageId);

    expect(revision).toMatchObject({
      sourceCommit: input.sourceCommit,
      fingerprint: input.fingerprint,
      byteLength: bytes.length,
    });
    expect(revision).not.toHaveProperty("storageId");
    expect(await prepareStage()).toEqual({ revision });
    expect(await stage(input, storageId)).toEqual(revision);
    expect(await revisions()).toHaveLength(1);
  });

  it("can restage an identical source after its storage object is lost", async () => {
    const { prepareStage, stage, store, remove, revisions } = setup();
    const storageId = await store();
    const revision = await stage(input, storageId);
    await remove(storageId);

    expect(await prepareStage()).toHaveProperty(
      "uploadUrl",
      expect.any(String),
    );
    const restaged = await stage(input, await store());

    expect(restaged.revisionId).not.toBe(revision.revisionId);
    expect(restaged.fingerprint).toBe(revision.fingerprint);
    expect(await prepareStage()).toEqual({ revision: restaged });
    expect(await revisions()).toHaveLength(2);
  });

  it("rejects wrong target, missing and invalid uploads, and mismatched fingerprints", async () => {
    const { prepareStage, stage, store, remove, revisions } = setup();
    const storageId = await store();
    const missingId = await store();
    await remove(missingId);
    const oversizedId = await store(
      new Blob([bytes, new Uint8Array(MAX_COACH_PROMPT_BYTES)]),
    );
    const invalidUtf8Id = await store(
      new Blob([bytes, new Uint8Array([0xff])]),
    );
    const wrongTarget = { ...input, targetUrl: "https://other.example.test" };
    const wrongFingerprint = { ...input, fingerprint: "0".repeat(64) };

    await expect(prepareStage(wrongTarget)).rejects.toThrow(
      "PROMPT_TARGET_MISMATCH",
    );
    await expect(stage(wrongTarget, storageId)).rejects.toThrow(
      "PROMPT_TARGET_MISMATCH",
    );
    await expect(stage(input, missingId)).rejects.toThrow(
      "INVALID_COACH_PROMPT",
    );
    await expect(stage(input, oversizedId)).rejects.toThrow(
      "INVALID_COACH_PROMPT",
    );
    await expect(stage(input, invalidUtf8Id)).rejects.toThrow(
      "INVALID_COACH_PROMPT",
    );
    await expect(stage(wrongFingerprint, storageId)).rejects.toThrow(
      "PROMPT_FINGERPRINT_MISMATCH",
    );
    expect(await revisions()).toHaveLength(0);
  });

  it("rejects another fingerprint for a staged source even after storage is lost", async () => {
    const { prepareStage, stage, store, remove, revisions } = setup();
    const storageId = await store();
    await stage(input, storageId);
    await remove(storageId);
    const wrongFingerprint = { ...input, fingerprint: "0".repeat(64) };

    await expect(prepareStage(wrongFingerprint)).rejects.toThrow(
      "PROMPT_FINGERPRINT_MISMATCH",
    );
    await expect(stage(wrongFingerprint, await store())).rejects.toThrow(
      "PROMPT_FINGERPRINT_MISMATCH",
    );
    expect(await revisions()).toHaveLength(1);
  });

  it.each([
    { ...input, sourceCommit: input.sourceCommit.toUpperCase() },
    { ...input, sourceCommit: input.sourceCommit.slice(1) },
    { ...input, fingerprint: input.fingerprint.toUpperCase() },
    { ...input, fingerprint: input.fingerprint.slice(1) },
  ])(
    "requires full lowercase source and fingerprint hashes (%#)",
    async (malformed) => {
      const { prepareStage, stage, store, revisions } = setup();

      await expect(prepareStage(malformed)).rejects.toThrow(
        "INVALID_COACH_PROMPT",
      );
      await expect(stage(malformed, await store())).rejects.toThrow(
        "INVALID_COACH_PROMPT",
      );
      expect(await revisions()).toHaveLength(0);
    },
  );
});

describe("coaching prompt activation", () => {
  beforeEach(() => vi.stubEnv("CONVEX_CLOUD_URL", input.targetUrl));
  afterEach(() => vi.unstubAllEnvs());

  async function fixture() {
    const { t, store, stage, remove } = setup();
    const storageId = await store();
    const a = await stage(input, storageId);
    const b = await stage(
      { ...input, sourceCommit: "b".repeat(40) },
      await store(),
    );
    const status = (beforeSequence?: number) =>
      t.query(internal.coachPrompts.status, {
        targetUrl: input.targetUrl,
        beforeSequence,
      });
    const { selection } = await status();
    const publish = {
      targetUrl: input.targetUrl,
      revisionId: a.revisionId,
      expectedActivationId: null,
      requestId: "first",
      operatorId: "operator",
      proof: {
        kind: "pass" as const,
        reviewReference: "review-1",
        evaluatedFingerprint: a.fingerprint,
        evaluatedSelection: selection,
        compatible: true as const,
      },
    };
    const activate = (
      args: import("convex/server").FunctionArgs<
        typeof internal.coachPrompts.activate
      >,
    ) => t.mutation(internal.coachPrompts.activate, args);
    return {
      t,
      a,
      b,
      publish,
      activate,
      status,
      removeBlob: () => remove(storageId),
    };
  }

  it("requires a passing review before a candidate can be reused", async () => {
    const { t, activate, publish } = await fixture();
    const candidate = await t.run((ctx) =>
      activateCoachPrompt(ctx, { ...publish, proof: { kind: "candidate" } }),
    );
    expect(candidate.reviewReference).toBeNull();
    await expect(
      activate({
        ...publish,
        requestId: "reuse",
        expectedActivationId: candidate.activationId,
        proof: {
          kind: "reuse",
          fromActivationId: candidate.activationId,
          compatible: true,
        },
      }),
    ).rejects.toThrow("PROMPT_REVIEW_MISMATCH");
  });

  it("returns the latest 20 activations and keeps the head on older pages", async () => {
    const { activate, status, publish } = await fixture();
    expect(await status()).toMatchObject({ active: null, history: [] });
    let latest = await activate(publish);
    for (let sequence = 2; sequence <= 21; sequence++) {
      latest = await activate({
        ...publish,
        requestId: String(sequence),
        expectedActivationId: latest.activationId,
      });
    }
    const { history } = await status();
    expect(history).toHaveLength(20);
    expect(history[0]).toEqual(latest);
    expect(await status(history[19].sequence)).toMatchObject({
      active: latest,
      history: [{ sequence: 1 }],
    });
  });

  it("only one concurrent activation replaces the same head", async () => {
    const { publish, activate, status, b } = await fixture();
    const first = await activate(publish);
    const next = {
      ...publish,
      expectedActivationId: first.activationId,
      revisionId: b.revisionId,
    };
    const results = await Promise.allSettled(
      ["b", "c"].map((requestId) => activate({ ...next, requestId })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect((await status()).history.map((row) => row.sequence)).toEqual([2, 1]);
  });

  it("an exact retry returns the old result after rollback", async () => {
    const { publish, activate, status, b } = await fixture();
    const first = await activate(publish);
    const publishB = {
      ...publish,
      expectedActivationId: first.activationId,
      revisionId: b.revisionId,
      requestId: "second",
    };
    const second = await activate(publishB);
    const rollback = await activate({
      ...publish,
      expectedActivationId: second.activationId,
      requestId: "rollback",
      proof: {
        kind: "reuse",
        fromActivationId: first.activationId,
        compatible: true,
      },
    });
    expect(rollback.reviewReference).toBe(first.reviewReference);
    expect(rollback.previousRevisionId).toBe(second.revision.revisionId);
    expect(await activate(publishB)).toEqual(second);
    expect(
      await activate({
        ...publishB,
        proof: {
          ...publishB.proof,
          evaluatedSelection: {
            ...publishB.proof.evaluatedSelection,
            providers: [
              ...publishB.proof.evaluatedSelection.providers,
            ].reverse(),
          },
        },
      }),
    ).toEqual(second);
    expect(await status(2)).toMatchObject({
      active: rollback,
      history: [first],
    });
    await expect(activate({ ...publishB, requestId: "fresh" })).rejects.toThrow(
      "STALE_PROMPT_ACTIVATION",
    );
    await expect(
      activate({ ...publishB, operatorId: "other-operator" }),
    ).rejects.toThrow("PROMPT_REQUEST_MISMATCH");
    await expect(
      activate({
        ...publishB,
        proof: { ...publishB.proof, reviewReference: "different" },
      }),
    ).rejects.toThrow("PROMPT_REQUEST_MISMATCH");
  });

  it("activation binds approval to the bytes, model and retained revision", async () => {
    const { publish, activate, removeBlob, b, status } = await fixture();
    const { proof } = publish;
    await expect(
      activate({
        ...publish,
        proof: { ...proof, evaluatedFingerprint: "0".repeat(64) },
      }),
    ).rejects.toThrow("PROMPT_FINGERPRINT_MISMATCH");
    await expect(
      activate({
        ...publish,
        proof: {
          ...proof,
          evaluatedSelection: { ...proof.evaluatedSelection, model: "other" },
        },
      }),
    ).rejects.toThrow("PROMPT_MODEL_MISMATCH");
    await expect(
      // @ts-expect-error Candidate proof is restricted to the disposable overlay.
      activate({ ...publish, proof: { kind: "candidate" } }),
    ).rejects.toThrow();
    for (const bad of [
      { operatorId: "" },
      { requestId: "x".repeat(129) },
      { proof: { ...proof, reviewReference: "bad/ref" } },
    ]) {
      await expect(activate({ ...publish, ...bad })).rejects.toThrow(
        "INVALID_PROMPT_IDENTIFIER",
      );
    }
    const first = await activate(publish);
    const reuse = {
      ...publish,
      expectedActivationId: first.activationId,
      requestId: "reuse",
      proof: {
        kind: "reuse" as const,
        compatible: true as const,
        fromActivationId: first.activationId,
      },
    };
    await expect(
      activate({ ...reuse, revisionId: b.revisionId }),
    ).rejects.toThrow("PROMPT_REVIEW_MISMATCH");
    vi.stubEnv("COACH_MODEL", "other");
    await expect(activate(reuse)).rejects.toThrow("PROMPT_MODEL_MISMATCH");
    vi.stubEnv("COACH_MODEL", proof.evaluatedSelection.model);
    await removeBlob();
    await expect(activate(reuse)).rejects.toThrow("INVALID_COACH_PROMPT");
    expect((await status()).history).toEqual([first]);
  });
});
