import {
  setupGoogle,
  vGoogleProfile,
} from "@convex-dev/auth/methods/google/server";
import {
  setupUsernamePassword,
  type SignInResult,
  type SignUpResult,
} from "@convex-dev/auth/methods/username-password/server";
import { setupConvexAuth } from "@convex-dev/auth/server";
import type { RegisteredMutation } from "convex/server";
import { v } from "convex/values";
import { components, internal } from "./_generated/api";
import { env, internalMutation } from "./_generated/server";

const googleMethod = v.object({
  name: v.literal("google"),
  profile: vGoogleProfile,
});

export const createGoogleUser = internalMutation({
  args: { method: googleMethod },
  returns: v.id("users"),
  handler: async (ctx) => ctx.db.insert("users", {}),
});

export const syncGoogleEmail = internalMutation({
  args: { userId: v.id("users"), method: googleMethod },
  returns: v.null(),
  handler: async (ctx, { userId, method: { profile } }) => {
    await ctx.db.patch("users", userId, {
      verifiedEmail: profile.emailVerified ? profile.email : undefined,
    });
    return null;
  },
});

const auth = setupConvexAuth({ component: components.auth });

export const { signOut, refreshSession, isAuthenticated } = auth;
export const { startSignInWithGoogle, completeSignInWithGoogle } = setupGoogle(
  auth,
  {
    component: components.authGoogle,
    allowedRedirectOrigins: [env.SITE_URL ?? "http://localhost:5173"],
  },
).attachUserCallbacks({
  createUser: internal.auth.createGoogleUser,
  onSignIn: internal.auth.syncGoogleEmail,
});

/** Creates an account with no access. It can use the app after redeeming an invite code. */
export const createPasswordUser = internalMutation({
  args: {
    method: v.object({
      name: v.literal("usernamePassword"),
      profile: v.object({}),
    }),
  },
  returns: v.id("users"),
  handler: (ctx) => ctx.db.insert("users", {}),
});

const password = setupUsernamePassword(auth, {
  component: components.authPassword,
  usernameComponent: components.authUsername,
}).attachUserCallbacks({ createUser: internal.auth.createPasswordUser });

type Credentials = { username: string; password: string };

export const signUpWithUsernamePassword: RegisteredMutation<
  "public",
  Credentials,
  Promise<SignUpResult>
> = password.signUpWithUsernamePassword;
export const signInWithUsernamePassword: RegisteredMutation<
  "public",
  Credentials,
  Promise<SignInResult>
> = password.signInWithUsernamePassword;
