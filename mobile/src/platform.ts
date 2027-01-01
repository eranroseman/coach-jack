import { getRandomValues } from "expo-crypto";
import { withTimeLimit } from "./retry";

// React Native has no secure random source of its own, and Convex would fall
// back to Math.random() for the session IDs that stop a request running twice.
if (!globalThis.crypto)
  Object.defineProperty(globalThis, "crypto", { value: { getRandomValues } });

globalThis.fetch = withTimeLimit(globalThis.fetch, 30_000);
