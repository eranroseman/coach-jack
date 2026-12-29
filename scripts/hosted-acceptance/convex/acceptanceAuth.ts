import {
  setupUsernamePassword,
  type SignInResult,
  type SignUpResult,
} from "@convex-dev/auth/methods/username-password/server";
import { setupConvexAuth } from "@convex-dev/auth/server";
import type { RegisteredMutation } from "convex/server";
import { ConvexError, v } from "convex/values";
import { components, internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";

const fixtureUsername =
  /^(?:alice|bob|uninvited)-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export const createUser = internalMutation({
  args: {
    method: v.object({
      name: v.literal("usernamePassword"),
      profile: v.object({}),
    }),
  },
  returns: v.id("users"),
  handler: (ctx) => ctx.db.insert("users", {}),
});

export const setFixtureEmail = internalMutation({
  args: { userId: v.id("users"), username: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId, username }) => {
    if (!fixtureUsername.test(username))
      throw new ConvexError("PILOT_FIXTURE_USERNAME_REQUIRED");
    const registeredUsername = await ctx.runQuery(
      components.acceptanceUsername.public.getUsername,
      { userId },
    );
    if (registeredUsername !== username)
      throw new ConvexError("PILOT_FIXTURE_ACCOUNT_MISMATCH");

    // Only the deployment runner assigns the fictional email used by the invitation gate.
    await ctx.db.patch("users", userId, {
      verifiedEmail: `${username}@example.test`,
    });
    return null;
  },
});

const auth = setupConvexAuth({ component: components.auth });
const usernamePassword = setupUsernamePassword(auth, {
  component: components.acceptancePassword,
  usernameComponent: components.acceptanceUsername,
}).attachUserCallbacks({ createUser: internal.acceptanceAuth.createUser });

type Credentials = { username: string; password: string };

export const signUpWithUsernamePassword: RegisteredMutation<
  "public",
  Credentials,
  Promise<SignUpResult>
> = usernamePassword.signUpWithUsernamePassword;
export const signInWithUsernamePassword: RegisteredMutation<
  "public",
  Credentials,
  Promise<SignInResult>
> = usernamePassword.signInWithUsernamePassword;
