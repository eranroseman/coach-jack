import { expect, test } from "@playwright/test";

test("the published sign-in loads and applies the app stylesheet", async ({ page }) => {
  const url = process.env.PILOT_BASE_URL;
  if (!url || new URL(url).protocol !== "https:") {
    throw new Error("Set PILOT_BASE_URL to the HTTPS development app URL.");
  }

  await page.goto(url);
  const signIn = page.getByRole("button", { name: "Continue with Google" });
  await expect(signIn).toBeVisible();
  const stylesheets = await page.evaluate(() => Array.from(document.styleSheets, (sheet) => sheet.href));
  expect(stylesheets.some((href) => href && new URL(href).origin === new URL(url).origin)).toBe(true);
  await expect(signIn).toHaveCSS("appearance", "none");
});
