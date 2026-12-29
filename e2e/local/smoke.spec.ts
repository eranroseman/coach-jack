import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { z } from "zod";
import {
  completedRow,
  logFromForm,
  openWeek,
  signIn,
} from "../fixtures/record";

const credential = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});
const testAccounts = z.object({
  alice: credential,
  bob: credential,
  uninvited: credential,
});
let origin: URL;
let accounts: z.infer<typeof testAccounts>;

test.beforeAll(() => {
  const input = process.env.LOCAL_ACCEPTANCE_BASE_URL ?? "";
  if (!/^http:\/\/127\.0\.0\.1:\d+\/?$/.test(input) || !URL.canParse(input)) {
    throw new Error("Local browser acceptance requires a loopback origin.");
  }
  origin = new URL(input);
  try {
    accounts = testAccounts.parse(
      JSON.parse(process.env.LOCAL_ACCEPTANCE_ACCOUNTS ?? ""),
    );
  } catch {
    throw new Error(
      "Run npm run acceptance:local to provision fictional accounts.",
    );
  }
});

const smoke = test.extend<{
  signInAs: (role: keyof typeof accounts) => Promise<Page>;
}>({
  signInAs: async ({ browser }, use) => {
    const contexts: BrowserContext[] = [];
    try {
      await use(async (role) => {
        const context = await browser.newContext();
        contexts.push(context);
        return signIn(context, origin, accounts[role]);
      });
    } finally {
      await Promise.all(contexts.map((context) => context.close()));
    }
  },
});

async function startRecord(page: Page) {
  const start = page.getByRole("button", { name: "Start my coaching record" });
  await expect(start).toBeVisible();
  await page.getByLabel("Confirm your time zone").fill("America/Chicago");
  await start.click();
  await expect(
    page.getByRole("heading", { name: "Talk to Coach Jack" }),
  ).toBeVisible();
}

smoke(
  "an invited account shares a saved activity across sessions and keeps it private",
  async ({ signInAs }) => {
    const [alice, bob] = await Promise.all([
      signInAs("alice"),
      signInAs("bob"),
    ]);
    await Promise.all([startRecord(alice), startRecord(bob)]);
    const aliceSecond = await signInAs("alice");
    const [aliceWeek, bobWeek] = await Promise.all([
      openWeek(aliceSecond),
      openWeek(bob),
    ]);
    await expect(
      aliceSecond.getByRole("heading", { name: "Completed activities" }),
    ).toBeVisible();

    const activity = "Fictional smoke walk";
    const date = await logFromForm(alice, activity, "20");
    await expect(completedRow(aliceWeek, date, activity, 20)).toHaveCount(1);
    await expect(completedRow(bobWeek, date, activity, 20)).toHaveCount(0);
  },
);

smoke(
  "a signed-in uninvited account cannot start a record",
  async ({ signInAs }) => {
    const uninvited = await signInAs("uninvited");
    await expect(
      uninvited.getByRole("heading", { name: "Invitation required" }),
    ).toBeVisible();
    await expect(
      uninvited.getByRole("button", { name: "Sign out" }),
    ).toBeVisible();
    await expect(
      uninvited.getByRole("button", { name: "Start my coaching record" }),
    ).toHaveCount(0);
  },
);
