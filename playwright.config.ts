import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  testIgnore: ["**/local/**", "**/coaching/**"],
  timeout: 180_000,
  expect: { timeout: 45_000 },
  workers: 1,
  retries: 0,
  use: { browserName: "chromium" },
});
