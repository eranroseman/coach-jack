import { getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError, v } from "convex/values";
import { internalMutation, mutation } from "./_generated/server";
import { digest } from "./activities";

// No 0/O or 1/I/L, because people type these codes by hand.
const alphabet = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const length = 20;

function normalize(code: string) {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/** Operators run this from the command line. The code is shown once and stored only as a hash. */
export const create = internalMutation({
  args: {},
  returns: v.string(),
  handler: async (ctx) => {
    let code = "";
    while (code.length < length) {
      for (const byte of crypto.getRandomValues(new Uint8Array(length))) {
        // Skip the uneven tail so every character is equally likely.
        if (byte < 256 - (256 % alphabet.length) && code.length < length)
          code += alphabet[byte % alphabet.length];
      }
    }
    await ctx.db.insert("inviteCodes", { hash: await digest(normalize(code)) });
    return code.match(/.{5}/g)!.join("-");
  },
});

/** Sign-up accepts no extra fields, so a new account redeems its code in a second step. */
export const redeem = mutation({
  args: { code: v.string() },
  returns: v.union(v.literal("admitted"), v.literal("invalid")),
  handler: async (ctx, { code }) => {
    const userId = await getAuthUserId(ctx);
    const user = userId && (await ctx.db.get("users", userId));
    if (!user) throw new ConvexError("SIGN_IN_REQUIRED");
    if (user.inviteCodeId) return "admitted";
    // Email invitations admit Google accounts, and can be turned off.
    if (user.verifiedEmail) return "invalid";
    const hash = await digest(normalize(code));
    const invite = await ctx.db
      .query("inviteCodes")
      .withIndex("by_hash", (q) => q.eq("hash", hash))
      .unique();
    if (!invite || invite.usedBy) return "invalid";
    await ctx.db.patch("inviteCodes", invite._id, { usedBy: user._id });
    await ctx.db.patch("users", user._id, { inviteCodeId: invite._id });
    return "admitted";
  },
});
