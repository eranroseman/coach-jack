import { defineConfig } from "@playwright/test";
import { coachingEnvironment } from "./scripts/prompt-playwright.mts";

export default defineConfig({
  testDir: "./e2e/coaching",
  timeout: 0,
  workers: 1,
  retries: 0,
  maxFailures: 1,
  use: {
    browserName: "chromium",
    trace: "off",
    video: "off",
    screenshot: "off",
    launchOptions: { env: coachingEnvironment(process.env, false) },
  },
});
