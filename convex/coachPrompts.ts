import { ConvexError, type Infer, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import {
  env,
  internalMutation,
  internalQuery,
  type QueryCtx,
  type MutationCtx,
} from "./_generated/server";
import {
  decodeCoachPrompt,
  MAX_COACH_PROMPT_BYTES,
} from "./domain/coachPrompt";

import { requestedModel, sameSelection, type ModelSelection } from "./records";
import { activationFields, approvalProof } from "./schema";

export { activationFields };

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
    throw new ConvexError("PROMPT_TARGET_MISMATCH");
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

export async function checkPromptFingerprint(
  bytes: ArrayBuffer,
  expected: string,
) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const fingerprint = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  if (fingerprint !== expected) {
    throw new Error("PROMPT_FINGERPRINT_MISMATCH");
  }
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
    await checkPromptFingerprint(bytes, input.fingerprint);

    const { sourceCommit, storageId, fingerprint } = input;
    const byteLength = bytes.byteLength;
    const revisionId = await ctx.db.insert("coachPromptRevisions", {
      sourceCommit,
      fingerprint,
      byteLength,
      storageId,
    });
    return {
      revisionId,
      sourceCommit,
      fingerprint,
      byteLength,
    };
  },
});

type Activation = Doc<"coachPromptActivations">;
export type ActivationId = Activation["_id"];
export type ActivationInput = Pick<Activation, keyof typeof activationFields>;
export type PassProof = Extract<Infer<typeof approvalProof>, { kind: "pass" }>;
export type ReuseProof = Extract<
  Infer<typeof approvalProof>,
  { kind: "reuse" }
>;
export type ActivationMetadata = {
  activationId: ActivationId;
  revision: RevisionMetadata;
  sequence: number;
  previousRevisionId: RevisionMetadata["revisionId"] | null;
  activatedAt: number;
  operatorId: string;
  selection: ModelSelection;
  reviewReference: string | null;
};

export function currentPromptActivation(
  ctx: QueryCtx | MutationCtx,
): Promise<Activation | null> {
  return ctx.db
    .query("coachPromptActivations")
    .withIndex("by_sequence")
    .order("desc")
    .first();
}

export const verificationArgs = {
  targetUrl: v.string(),
  activationId: v.id("coachPromptActivations"),
};

export const liveVerificationTarget = internalQuery({
  args: verificationArgs,
  handler: async (ctx, { targetUrl, activationId }) => {
    requirePromptTarget(targetUrl);
    const active = await currentPromptActivation(ctx);
    if (active?._id !== activationId)
      throw new ConvexError("STALE_PROMPT_ACTIVATION");
    if (active.targetUrl !== targetUrl)
      throw new ConvexError("PROMPT_TARGET_MISMATCH");
    if (!active.reviewReference || active.proof.kind === "candidate")
      throw new ConvexError("PROMPT_REVIEW_MISMATCH");
    const selection = requestedModel();
    if (!sameSelection(active.selection, selection))
      throw new ConvexError("PROMPT_MODEL_MISMATCH");
    const revision = await ctx.db.get(
      "coachPromptRevisions",
      active.revisionId,
    );
    if (!revision) throw new ConvexError("INVALID_COACH_PROMPT");
    return {
      revisionId: revision._id,
      storageId: revision.storageId,
      fingerprint: revision.fingerprint,
      selection,
    };
  },
});

async function activationMetadata(
  ctx: QueryCtx | MutationCtx,
  row: Activation,
): Promise<ActivationMetadata> {
  const revision = await ctx.db.get("coachPromptRevisions", row.revisionId);
  if (!revision) throw new ConvexError("INVALID_COACH_PROMPT");
  const {
    sequence,
    previousRevisionId,
    activatedAt,
    operatorId,
    selection,
    reviewReference,
  } = row;
  return {
    activationId: row._id,
    sequence,
    previousRevisionId,
    activatedAt,
    operatorId,
    selection,
    reviewReference,
    revision: revisionMetadata(revision),
  };
}

function sameProof(a: Activation["proof"], b: Activation["proof"]) {
  switch (a.kind) {
    case "candidate":
      return b.kind === "candidate";
    case "reuse":
      return b.kind === "reuse" && a.fromActivationId === b.fromActivationId;
    case "pass":
      return (
        b.kind === "pass" &&
        a.reviewReference === b.reviewReference &&
        a.evaluatedFingerprint === b.evaluatedFingerprint &&
        sameSelection(a.evaluatedSelection, b.evaluatedSelection)
      );
  }
}

function requireIdentifier(value: string) {
  if (!value.length || value.length > 128 || /[^A-Za-z0-9._-]/.test(value)) {
    throw new ConvexError("INVALID_PROMPT_IDENTIFIER");
  }
}

async function approvedReview(
  ctx: MutationCtx,
  proof: Activation["proof"],
  revision: Doc<"coachPromptRevisions">,
  selection: ModelSelection,
) {
  if (proof.kind === "candidate") return null;
  if (proof.kind === "pass") {
    requireIdentifier(proof.reviewReference);
    if (proof.evaluatedFingerprint !== revision.fingerprint)
      throw new ConvexError("PROMPT_FINGERPRINT_MISMATCH");
    if (!sameSelection(proof.evaluatedSelection, selection))
      throw new ConvexError("PROMPT_MODEL_MISMATCH");
    return proof.reviewReference;
  }
  const prior = await ctx.db.get(
    "coachPromptActivations",
    proof.fromActivationId,
  );
  if (!prior?.reviewReference || prior.revisionId !== revision._id)
    throw new ConvexError("PROMPT_REVIEW_MISMATCH");
  if (!sameSelection(prior.selection, selection))
    throw new ConvexError("PROMPT_MODEL_MISMATCH");
  return prior.reviewReference;
}

export async function activateCoachPrompt(
  ctx: MutationCtx,
  args: ActivationInput & { proof: Activation["proof"] },
): Promise<ActivationMetadata> {
  requirePromptTarget(args.targetUrl);
  const saved = await ctx.db
    .query("coachPromptActivations")
    .withIndex("by_request_id", (q) => q.eq("requestId", args.requestId))
    .unique();
  if (saved) {
    if (
      saved.targetUrl !== args.targetUrl ||
      saved.expectedActivationId !== args.expectedActivationId ||
      saved.revisionId !== args.revisionId ||
      saved.operatorId !== args.operatorId ||
      !sameProof(saved.proof, args.proof)
    ) {
      throw new ConvexError("PROMPT_REQUEST_MISMATCH");
    }
    return activationMetadata(ctx, saved);
  }
  requireIdentifier(args.requestId);
  requireIdentifier(args.operatorId);
  const head = await currentPromptActivation(ctx);
  if ((head?._id ?? null) !== args.expectedActivationId)
    throw new ConvexError("STALE_PROMPT_ACTIVATION");
  const revision = await ctx.db.get("coachPromptRevisions", args.revisionId);
  if (!revision) throw new ConvexError("INVALID_COACH_PROMPT");
  try {
    await readCoachPromptBlob(await ctx.storage.get(revision.storageId));
  } catch {
    throw new ConvexError("INVALID_COACH_PROMPT");
  }
  const selection = requestedModel();
  const reviewReference = await approvedReview(
    ctx,
    args.proof,
    revision,
    selection,
  );
  const metadata = {
    sequence: (head?.sequence ?? 0) + 1,
    previousRevisionId: head?.revisionId ?? null,
    activatedAt: Date.now(),
    selection,
    reviewReference,
  };
  const activationId = await ctx.db.insert("coachPromptActivations", {
    ...args,
    ...metadata,
  });
  return {
    activationId,
    ...metadata,
    operatorId: args.operatorId,
    revision: revisionMetadata(revision),
  };
}

export const activate = internalMutation({
  args: { ...activationFields, proof: approvalProof },
  handler: activateCoachPrompt,
});

export const status = internalQuery({
  args: { targetUrl: v.string(), beforeSequence: v.optional(v.number()) },
  handler: async (ctx, { targetUrl, beforeSequence }) => {
    requirePromptTarget(targetUrl);
    const rows = await ctx.db
      .query("coachPromptActivations")
      .withIndex("by_sequence", (q) =>
        beforeSequence === undefined ? q : q.lt("sequence", beforeSequence),
      )
      .order("desc")
      .take(20);
    const history = await Promise.all(
      rows.map((row) => activationMetadata(ctx, row)),
    );
    let active: ActivationMetadata | null = history[0] ?? null;
    if (beforeSequence !== undefined) {
      const head = await currentPromptActivation(ctx);
      active = head ? await activationMetadata(ctx, head) : null;
    }
    return { targetUrl, selection: requestedModel(), active, history };
  },
});
