import { api } from "../../convex/_generated/api";
import { weekOf } from "../../convex/domain/isoCalendar";
import { withLocalAccount } from "../../scripts/local-consent.mts";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { z } from "zod";
import { signIn } from "../fixtures/record";

const credential = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});
const testAccounts = z.object({
  alice: credential,
  bob: credential,
  uninvited: credential,
  draft: credential,
  consent: credential,
  progress: credential,
  movement: credential,
  nutrition: credential,
  sleep: credential,
  stress: credential,
  connection: credential,
  substances: credential,
  beforeIntake: credential,
  movementHistory: credential,
  privacy: credential,
});
export const timeZone = "America/Chicago";

function localAccounts() {
  const input = process.env.LOCAL_ACCEPTANCE_BASE_URL ?? "";
  if (!/^http:\/\/127\.0\.0\.1:\d+\/?$/.test(input) || !URL.canParse(input)) {
    throw new Error("Local browser acceptance requires a loopback origin.");
  }
  const origin = new URL(input);
  try {
    const accounts = testAccounts.parse(
      JSON.parse(process.env.LOCAL_ACCEPTANCE_ACCOUNTS ?? ""),
    );
    return { origin, accounts };
  } catch {
    throw new Error(
      "Run npm run acceptance:local to provision fictional accounts.",
    );
  }
}

export const local = test.extend<{
  signInAs: (role: keyof z.infer<typeof testAccounts>) => Promise<Page>;
}>({
  signInAs: async ({ browser }, use) => {
    const { origin, accounts } = localAccounts();
    const contexts: BrowserContext[] = [];
    try {
      await use(async (role) => {
        const context = await browser.newContext({ timezoneId: timeZone });
        contexts.push(context);
        return signIn(context, origin, accounts[role]);
      });
    } finally {
      await Promise.all(contexts.map((context) => context.close()));
    }
  },
});

export async function startRecord(page: Page) {
  const start = page.getByRole("button", { name: "Start my coaching record" });
  await expect(start).toBeVisible();
  await page.getByLabel("Confirm your time zone").fill(timeZone);
  await start.click();
  await expect(
    page.getByRole("heading", { name: "Talk to Coach Jack" }),
  ).toBeVisible();
}

export function savedWeek(
  role: keyof z.infer<typeof testAccounts>,
  asOf: string,
) {
  return withLocalAccount(role, (client) =>
    client.query(api.weekly.get, { week: weekOf(asOf), asOf }),
  );
}
