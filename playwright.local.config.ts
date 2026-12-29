import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e/local",
  timeout: 30_000,
  workers: 1,
  retries: 0,
  use: {
    browserName: "chromium",
    trace: "off",
    screenshot: "off",
    video: "off",
  },
});
