import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { env, internalMutation, type MutationCtx } from "./_generated/server";
import {
  decodeCoachPrompt,
  MAX_COACH_PROMPT_BYTES,
} from "./domain/coachPrompt";

export type RevisionMetadata = {
  revisionId: Id<"coachPromptRevisions">;
  sourceCommit: string;
  fingerprint: string;
  byteLength: number;
};

export type StageInput = {
  targetUrl: string;
  sourceCommit: string;
  fingerprint: string;
};

const stageArgs = {
  targetUrl: v.string(),
  sourceCommit: v.string(),
  fingerprint: v.string(),
};

export function requirePromptTarget(targetUrl: string): void {
  if (!env.CONVEX_CLOUD_URL || targetUrl !== env.CONVEX_CLOUD_URL) {
    throw new Error("PROMPT_TARGET_MISMATCH");
  }
}

export async function readCoachPromptBlob(
  blob: Blob | null,
): Promise<{ bytes: ArrayBuffer; template: string }> {
  if (!blob || blob.size > MAX_COACH_PROMPT_BYTES) {
    throw new Error("INVALID_COACH_PROMPT");
  }
  const bytes = await blob.arrayBuffer();
  return { bytes, template: decodeCoachPrompt(new Uint8Array(bytes)) };
}

async function reusableRevision(
  ctx: MutationCtx,
  input: StageInput,
): Promise<RevisionMetadata | null> {
  requirePromptTarget(input.targetUrl);
  if (
    !/^[0-9a-f]{40}$/.test(input.sourceCommit) ||
    !/^[0-9a-f]{64}$/.test(input.fingerprint)
  ) {
    throw new Error("INVALID_COACH_PROMPT");
  }

  const latest = await ctx.db
    .query("coachPromptRevisions")
    .withIndex("by_source_commit", (q) =>
      q.eq("sourceCommit", input.sourceCommit),
    )
    .order("desc")
    .first();
  if (!latest) {
    return null;
  }
  if (latest.fingerprint !== input.fingerprint) {
    throw new Error("PROMPT_FINGERPRINT_MISMATCH");
  }
  return (await ctx.db.system.get("_storage", latest.storageId))
    ? revisionMetadata(latest)
    : null;
}

function revisionMetadata(row: Doc<"coachPromptRevisions">): RevisionMetadata {
  return {
    revisionId: row._id,
    sourceCommit: row.sourceCommit,
    fingerprint: row.fingerprint,
    byteLength: row.byteLength,
  };
}

export const prepareStage = internalMutation({
  args: stageArgs,
  handler: async (
    ctx,
    input,
  ): Promise<{ revision: RevisionMetadata } | { uploadUrl: string }> => {
    const revision = await reusableRevision(ctx, input);
    return revision
      ? { revision }
      : { uploadUrl: await ctx.storage.generateUploadUrl() };
  },
});

export const stage = internalMutation({
  args: { ...stageArgs, storageId: v.id("_storage") },
  handler: async (ctx, input): Promise<RevisionMetadata> => {
    const revision = await reusableRevision(ctx, input);
    if (revision) {
      return revision;
    }

    const metadata = await ctx.db.system.get("_storage", input.storageId);
    if (!metadata || metadata.size > MAX_COACH_PROMPT_BYTES) {
      throw new Error("INVALID_COACH_PROMPT");
    }

    const { bytes } = await readCoachPromptBlob(
      await ctx.storage.get(input.storageId),
    );
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const fingerprint = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    if (fingerprint !== input.fingerprint) {
      throw new Error("PROMPT_FINGERPRINT_MISMATCH");
    }

    const { sourceCommit, storageId } = input;
    const byteLength = bytes.byteLength;
    const revisionId = await ctx.db.insert("coachPromptRevisions", {
      sourceCommit,
      fingerprint,
      byteLength,
      storageId,
    });
    return { revisionId, sourceCommit, fingerprint, byteLength };
  },
});
