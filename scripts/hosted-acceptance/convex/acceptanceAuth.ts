import { setupEmailMagicLink, type SendResult, type SignInResult } from "@convex-dev/auth/methods/email-magic-link/server";
import { setupConvexAuth } from "@convex-dev/auth/server";
import type { FunctionReturnType, RegisteredMutation } from "convex/server";
import { ConvexError, v } from "convex/values";
import { components, internal } from "./_generated/api";
import { env, internalMutation, type MutationCtx } from "./_generated/server";

function requiredSetting(value: string | undefined, name: string): string {
  if (!value) throw new Error(`${name} is required on the hosted acceptance deployment.`);
  return value;
}

const inboxDomain = requiredSetting(env.PILOT_INBOX_DOMAIN, "PILOT_INBOX_DOMAIN");
const fixtureAddress = /^(?:alice|bob|uninvited)-([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})/;
const method = v.object({ name: v.literal("emailMagicLink"), profile: v.object({}) });

async function requireFixtureRecipient(ctx: MutationCtx, email: string | null): Promise<string> {
  const match = email?.match(fixtureAddress);
  if (!match || email !== `${match[0]}@${inboxDomain}`) throw new ConvexError("PILOT_RECIPIENT_REQUIRED");

  // The runner enables Alice's invite first to authorize this set of fixture addresses.
  const aliceEmail = `alice-${match[1]}@${inboxDomain}`;
  const invite = await ctx.db.query("invitations").withIndex("by_email", (q) => q.eq("email", aliceEmail)).unique();
  if (!invite?.enabled) throw new ConvexError("PILOT_RECIPIENT_REQUIRED");
  return email;
}

export const createUser = internalMutation({
  args: { method },
  returns: v.id("users"),
  handler: (ctx) => ctx.db.insert("users", {}),
});

export const syncVerifiedEmail = internalMutation({
  args: { userId: v.id("users"), method },
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    const primaryEmail = await ctx.runQuery(components.acceptanceEmail.verifiedEmails.getPrimaryEmail, { userId });
    const verifiedEmail = await requireFixtureRecipient(ctx, primaryEmail);
    await ctx.db.patch("users", userId, { verifiedEmail });
    return null;
  },
});

type EmailId = FunctionReturnType<typeof components.acceptanceResend.lib.sendEmail>;

// The challenge calls this in the same transaction that creates the link.
export const queueEmail = internalMutation({
  args: {
    options: v.object({
      apiKey: v.string(),
      testMode: v.boolean(),
      initialBackoffMs: v.number(),
      retryAttempts: v.number(),
    }),
    from: v.string(),
    to: v.array(v.string()),
    subject: v.string(),
    text: v.string(),
  },
  returns: v.string(),
  handler: async (ctx, args): Promise<EmailId> => {
    if (args.to.length !== 1) throw new ConvexError("PILOT_RECIPIENT_REQUIRED");
    await requireFixtureRecipient(ctx, args.to[0]);
    return ctx.runMutation(components.acceptanceResend.lib.sendEmail, args);
  },
});

const site = new URL(requiredSetting(env.SITE_URL, "SITE_URL"));
if (site.protocol !== "https:") throw new Error("Hosted acceptance SITE_URL must use HTTPS.");

const auth = setupConvexAuth({ component: components.auth });

const magicLink = setupEmailMagicLink(auth, {
  component: components.acceptanceEmail,
  emailSender: {
    kind: "resend",
    sendEmail: internal.acceptanceAuth.queueEmail,
    apiKey: requiredSetting(env.RESEND_API_KEY, "RESEND_API_KEY"),
    from: requiredSetting(env.REMINDER_FROM, "REMINDER_FROM"),
  },
  url: new URL("/acceptance-sign-in", site).href,
}).attachUserCallbacks({
  createUser: internal.acceptanceAuth.createUser,
  onSignIn: internal.acceptanceAuth.syncVerifiedEmail,
});

export const sendEmailMagicLink: RegisteredMutation<"public", { email: string }, Promise<SendResult>> =
  magicLink.sendEmailMagicLink;
export const signInWithEmailMagicLink: RegisteredMutation<
  "public",
  { emailCode: string; browserSecret: string },
  Promise<SignInResult>
> = magicLink.signInWithEmailMagicLink;
