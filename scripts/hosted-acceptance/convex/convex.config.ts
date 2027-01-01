import auth from "@convex-dev/auth/convex.config.js";
import authGoogle from "@convex-dev/auth/components/google/convex.config.js";
import authPassword from "@convex-dev/auth/components/password/convex.config.js";
import authUsername from "@convex-dev/auth/components/username/convex.config.js";
import acceptancePassword from "@convex-dev/auth/components/password/convex.config.js";
import acceptanceUsername from "@convex-dev/auth/components/username/convex.config.js";
import staticHosting from "@convex-dev/static-hosting/convex.config";
import { defineCoachApp } from "./app.definition";

// Convex discovers component dependencies through the root configuration's imports.
const app = defineCoachApp({
  auth,
  authGoogle,
  authPassword,
  authUsername,
  staticHosting,
});
app.use(acceptancePassword, { name: "acceptancePassword" });
app.use(acceptanceUsername, { name: "acceptanceUsername" });

export default app;
