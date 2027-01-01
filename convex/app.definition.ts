import type auth from "@convex-dev/auth/convex.config.js";
import type authGoogle from "@convex-dev/auth/components/google/convex.config.js";
import type authPassword from "@convex-dev/auth/components/password/convex.config.js";
import type authUsername from "@convex-dev/auth/components/username/convex.config.js";
import type staticHosting from "@convex-dev/static-hosting/convex.config";
import { defineApp } from "convex/server";
import { v } from "convex/values";

export function defineCoachApp(components: {
  auth: typeof auth;
  authGoogle: typeof authGoogle;
  authPassword: typeof authPassword;
  authUsername: typeof authUsername;
  staticHosting: typeof staticHosting;
}) {
  const app = defineApp({
    env: {
      AUTH_GOOGLE_CLIENT_ID: v.string(),
      KILO_API_KEY: v.optional(v.string()),
      COACH_MODEL: v.optional(v.string()),
      AUTH_GOOGLE_CLIENT_SECRET: v.string(),
      SITE_URL: v.optional(v.string()),
      RESEND_API_KEY: v.optional(v.string()),
      REMINDER_FROM: v.optional(v.string()),
    },
  });

  app.use(components.auth);
  app.use(components.authGoogle, {
    httpPrefix: "/oauth/google",
    env: {
      CLIENT_ID: app.env.AUTH_GOOGLE_CLIENT_ID,
      CLIENT_SECRET: app.env.AUTH_GOOGLE_CLIENT_SECRET,
    },
  });
  app.use(components.authPassword, { name: "authPassword" });
  app.use(components.authUsername, { name: "authUsername" });
  app.use(components.staticHosting);
  return app;
}
