import { expect, test } from "@playwright/test";

function hostedUrl() {
  const url = process.env.PILOT_BASE_URL;
  if (!url || new URL(url).protocol !== "https:") {
    throw new Error("Set PILOT_BASE_URL to the HTTPS development app URL.");
  }
  return new URL(url);
}

test("the published sign-in loads and applies the app stylesheet", async ({
  page,
}) => {
  const url = hostedUrl();
  await page.goto(url.href);
  const signIn = page.getByRole("button", { name: "Continue with Google" });
  await expect(signIn).toBeVisible();
  const stylesheets = await page.evaluate(() =>
    Array.from(document.styleSheets, (sheet) => sheet.href),
  );
  expect(
    stylesheets.some((href) => href && new URL(href).origin === url.origin),
  ).toBe(true);
  await expect(signIn).toHaveCSS("appearance", "none");
});

test("Google sign-in starts OAuth and the callback rejects incomplete requests", async ({
  page,
  request,
}) => {
  const url = hostedUrl();
  const callback = new URL("/oauth/google/callback", url);
  await page.route(
    (destination) => destination.origin !== url.origin,
    async (route) => {
      if (route.request().isNavigationRequest()) {
        await route.fulfill({
          status: 200,
          body: "Authorization navigation captured.",
        });
        return;
      }
      await route.continue();
    },
  );
  await page.goto(url.href);

  const [navigation] = await Promise.all([
    page.waitForRequest(
      (candidate) =>
        candidate.isNavigationRequest() &&
        new URL(candidate.url()).origin !== url.origin,
    ),
    page.getByRole("button", { name: "Continue with Google" }).click(),
  ]);
  const authorization = new URL(navigation.url());
  expect(authorization.origin).toBe("https://accounts.google.com");
  expect(authorization.pathname).toBe("/o/oauth2/v2/auth");
  expect(authorization.searchParams.get("client_id")).toMatch(
    /\.apps\.googleusercontent\.com$/,
  );
  expect(authorization.searchParams.get("redirect_uri")).toBe(callback.href);
  expect(authorization.searchParams.get("response_type")).toBe("code");
  expect(authorization.searchParams.get("scope")?.split(" ").sort()).toEqual([
    "email",
    "openid",
    "profile",
  ]);
  expect(
    Boolean(authorization.searchParams.get("state")),
    "OAuth state is present",
  ).toBe(true);
  expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
  expect(
    Boolean(authorization.searchParams.get("code_challenge")),
    "PKCE challenge is present",
  ).toBe(true);

  const response = await request.get(callback.href, { maxRedirects: 0 });
  expect(response.status()).toBe(400);
  expect(await response.text()).toContain("This sign-in link is invalid.");
});
