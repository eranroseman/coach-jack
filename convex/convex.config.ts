import auth from "@convex-dev/auth/convex.config.js";
import authGoogle from "@convex-dev/auth/components/google/convex.config.js";
import staticHosting from "@convex-dev/static-hosting/convex.config";
import { defineCoachApp } from "./app.definition";

export default defineCoachApp({ auth, authGoogle, staticHosting });
