import { convexTest } from "convex-test";
import { vi } from "vitest";
import schema from "./schema";
import type { Auth, FunctionArgs, FunctionReturnType } from "convex/server";
import { api, internal } from "./_generated/api";
import type { GenericId } from "convex/values";
import type { Turn } from "./turnAccess";

vi.mock(import("@convex-dev/auth/server"), async (importOriginal) => ({
  ...(await importOriginal()),
  getAuthUserId: async <UsersTable extends string = "users">(ctx: {
    auth: Auth;
  }) => {
    const identity = await ctx.auth.getUserIdentity();
    return identity ? (identity.subject as GenericId<UsersTable>) : null;
  },
}));

const modules = import.meta.glob("./**/*.ts");

export async function newPilot({
  initialPrompt = "Fixture {{localDate}} {{isoWeek}}",
}: {
  initialPrompt?: string | null;
} = {}) {
  const t = convexTest(schema, modules);
  const [aliceId, bobId, uninvitedId] = await t.run(async (ctx) => [
    await ctx.db.insert("users", { verifiedEmail: "Alice@example.test" }),
    await ctx.db.insert("users", { verifiedEmail: "bob@example.test" }),
    await ctx.db.insert("users", { verifiedEmail: "uninvited@example.test" }),
  ]);
  await t.mutation(internal.pilot.setInvite, {
    email: "alice@example.test",
    enabled: true,
  });
  await t.mutation(internal.pilot.setInvite, {
    email: "bob@example.test",
    enabled: true,
  });

  const targetUrl = "https://fixture.example.test";
  async function stagePrompt(template: string) {
    vi.stubEnv("CONVEX_CLOUD_URL", targetUrl);
    const blob = new Blob([template]);
    const digest = await crypto.subtle.digest(
      "SHA-256",
      await blob.arrayBuffer(),
    );
    const fingerprint = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    const storageId = await t.run((ctx) => ctx.storage.store(blob));
    const revision = await t.mutation(internal.coachPrompts.stage, {
      targetUrl,
      sourceCommit: fingerprint.slice(0, 40),
      fingerprint,
      storageId,
    });
    return { ...revision, storageId };
  }
  async function activatePrompt(
    revision: Awaited<ReturnType<typeof stagePrompt>>,
  ) {
    const { active, selection } = await t.query(internal.coachPrompts.status, {
      targetUrl,
    });
    return t.mutation(internal.coachPrompts.activate, {
      targetUrl,
      revisionId: revision.revisionId,
      expectedActivationId: active?.activationId ?? null,
      operatorId: "fixture",
      requestId: crypto.randomUUID(),
      proof: {
        kind: "pass",
        compatible: true,
        evaluatedFingerprint: revision.fingerprint,
        evaluatedSelection: selection,
        reviewReference: "fixture",
      },
    });
  }
  const initialRevision =
    initialPrompt === null ? null : await stagePrompt(initialPrompt);
  if (initialRevision) await activatePrompt(initialRevision);

  return {
    t,
    stagePrompt,
    activatePrompt,
    initialRevision,
    aliceId,
    alice: t.withIdentity({ subject: aliceId }),
    bob: t.withIdentity({ subject: bobId }),
    uninvited: t.withIdentity({ subject: uninvitedId }),
  };
}

export async function startFixtureRecord(
  actor: Awaited<ReturnType<typeof newPilot>>["alice"],
  timeZone = "America/Chicago",
) {
  const { selection } = await actor.query(api.records.current);
  const recordId = await actor.mutation(api.records.start, { timeZone });
  // Already-consented fixtures start at revision zero.
  await actor.run(async ({ db }) => {
    const record = await db.get("records", recordId);
    if (record && !record.consent)
      await db.patch("records", recordId, {
        consent: { selection, version: 1 },
      });
  });
  return recordId;
}

export async function startFixtureWork(
  actor: Awaited<ReturnType<typeof newPilot>>["alice"],
  args: FunctionArgs<typeof internal.coachTurns.reserve>,
): Promise<FunctionReturnType<typeof internal.coachTurns.reserve>> {
  const reservation = await actor.mutation(internal.coachTurns.reserve, args);
  if (!("result" in reservation)) {
    const { recordId, conversationId, turnId } = args;
    const turn: Turn = { recordId, conversationId, turnId };
    await actor.mutation(internal.coachTurns.grantWork, turn);
  }
  return reservation;
}

export async function reviewRemoval(
  actor: Awaited<ReturnType<typeof newPilot>>["alice"],
  target: FunctionArgs<typeof api.activities.previewRemoval>,
) {
  const { revision, expectedVersion } = await actor.query(
    api.activities.previewRemoval,
    target,
  );
  return { ...target, revision, expectedVersion };
}
