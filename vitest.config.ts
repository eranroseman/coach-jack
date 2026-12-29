import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  test: {
    include: [
      "convex/**/*.test.ts",
      "web/**/*.test.{ts,tsx}",
      "scripts/**/*.test.mts",
    ],
    environment: "edge-runtime",
  },
});
