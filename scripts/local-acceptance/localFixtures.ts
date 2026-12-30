import { v } from "convex/values";
import { internal } from "./_generated/api";
import { env, internalAction, mutation } from "./_generated/server";
import { requireActiveRecord } from "./records";

function localTarget() {
  const target = env.CONVEX_CLOUD_URL;
  if (
    !target ||
    !/^http:\/\/127\.0\.0\.1:\d+$/.test(target) ||
    env.COACH_MODEL !== "fictional/local"
  ) {
    throw new Error("Expected the disposable local Coach.");
  }
  return target;
}

// One CLI invocation for every persona. Keep the normal username, invitation,
// storage, prompt integrity and activation checks in the setup path.
export const initialize = internalAction({
  args: {
    profiles: v.array(
      v.object({ userId: v.id("users"), username: v.string() }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, { profiles }): Promise<null> => {
    const targetUrl = localTarget();
    for (const profile of profiles) {
      await ctx.runMutation(internal.acceptanceAuth.setFixtureEmail, profile);
      if (!profile.username.startsWith("uninvited-")) {
        await ctx.runMutation(internal.pilot.setInvite, {
          email: `${profile.username}@example.test`,
          enabled: true,
        });
      }
    }
    const template = new Blob([
      "Local Coach fixture {{localDate}} {{isoWeek}}",
    ]);
    const digest = await crypto.subtle.digest(
      "SHA-256",
      await template.arrayBuffer(),
    );
    const fingerprint = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    const storageId = await ctx.storage.store(template);
    const { revisionId } = await ctx.runMutation(internal.coachPrompts.stage, {
      targetUrl,
      storageId,
      fingerprint,
      sourceCommit: fingerprint.slice(0, 40),
    });
    await ctx.runMutation(internal.acceptancePrompt.activateCandidate, {
      targetUrl,
      revisionId,
      expectedActivationId: null,
      operatorId: "local-acceptance",
      requestId: crypto.randomUUID(),
    });
    return null;
  },
});

// Simulate an agreement from before a model change on this account only.
// Both tabs must observe the mismatch and use the ordinary renewal path.
export const expireConsent = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    localTarget();
    const { _id, consent } = await requireActiveRecord(ctx);
    if (consent?.selection.model !== "fictional/local")
      throw new Error("Expected current consent.");
    await ctx.db.patch("records", _id, {
      consent: {
        ...consent,
        selection: { ...consent.selection, model: "fictional/previous" },
      },
    });
    return null;
  },
});
