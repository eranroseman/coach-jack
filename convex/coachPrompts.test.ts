import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { internal } from "./_generated/api";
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
