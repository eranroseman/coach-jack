import {
  expect,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";

type Credentials = { username: string; password: string };

export async function signIn(
  context: BrowserContext,
  origin: URL,
  { username, password }: Credentials,
) {
  const page = await context.newPage();
  await page.goto(new URL("/acceptance-sign-in", origin).href);
  try {
    await page.getByLabel("Username", { exact: true }).fill(username);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(origin.href);
  } catch {
    throw new Error(
      "Could not establish a session for the fictional test account.",
    );
  }
  return page;
}

export async function expectStaleProposal(card: Locator): Promise<void> {
  await expect(card).toBeVisible();
  await expect(card.getByRole("status")).toHaveText(
    "The facts changed. Ask Coach Jack for a fresh review.",
  );
  await expect(card.getByRole("button")).toHaveCount(0);
}

async function loadedWeek(week: Locator, timeout?: number) {
  await expect(
    week.getByRole("heading", { name: "Completed activities" }),
  ).toBeVisible({ timeout });
  await expect(
    week
      .getByRole("status")
      .filter({ hasText: "Loading completed activities…" }),
  ).toBeHidden({ timeout });
  return week;
}

export async function openWeek(page: Page, timeout?: number) {
  await page
    .getByRole("link", { name: "Week", exact: true })
    .click({ timeout });
  const current = page.getByRole("button", {
    name: "Current week",
    exact: true,
  });
  await expect(current).toBeVisible({ timeout });
  if (await current.isEnabled()) await current.click({ timeout });
  return loadedWeek(page.getByRole("region", { name: "This week" }), timeout);
}

export async function openPreviousWeek(page: Page) {
  const current = await openWeek(page);
  await current
    .getByRole("button", { name: "Previous week", exact: true })
    .click();
  const browse = page.getByRole("navigation", { name: "Browse weeks" });
  await expect(
    browse.getByRole("button", { name: "Current week", exact: true }),
  ).toBeEnabled();
  return loadedWeek(page.getByRole("region").filter({ has: browse }));
}

export function completedRow(
  week: Locator,
  date: string,
  activity: string | RegExp,
  minutes: number,
) {
  const page = week.page();
  return week
    .getByRole("region", { name: "Completed activities" })
    .getByRole("listitem")
    .filter({
      has: page.getByRole("heading", { name: activity, exact: true }),
    })
    .filter({ has: page.locator(`time[datetime="${date}"]`) })
    .filter({ has: page.getByText(`${minutes} min`, { exact: true }) });
}

export async function logFromForm(
  page: Page,
  type: string,
  minutes: string,
  localDate?: string,
) {
  await openWeek(page);
  await page.getByRole("button", { name: "Log activity", exact: true }).click();
  const form = page.getByRole("region", { name: "Log completed activity" });
  await form.getByLabel("Activity type").fill(type);
  await form.getByLabel("Minutes (optional)").fill(minutes);
  if (localDate) await form.getByLabel("Date", { exact: true }).fill(localDate);
  const date = await form.getByLabel("Date", { exact: true }).inputValue();
  await form.getByRole("button", { name: "Save activity" }).click();
  const receipt = form.getByRole("status");
  await expect(receipt).toContainText("Activity saved for");
  await expect(receipt.locator("time")).toHaveAttribute("datetime", date);
  return date;
}

export async function discardRecord(page: Page) {
  const start = page.getByRole("button", { name: "Start my coaching record" });
  const settings = page.getByRole("link", { name: "Settings", exact: true });
  await expect(start.or(settings)).toBeVisible({ timeout: 15_000 });
  if (await settings.isVisible()) {
    await settings.click();
    const review = page.getByRole("button", { name: "Review record deletion" });
    const preview = page.getByRole("region", { name: "What will be deleted" });
    await expect(review.or(preview)).toBeVisible();
    if (await preview.isVisible()) {
      await preview
        .getByRole("button", { name: "Cancel", exact: true })
        .click();
    }
    await review.click();
    await preview
      .getByRole("button", { name: "Delete coaching record", exact: true })
      .click();
    await expect(start).toBeVisible({ timeout: 15_000 });
  }
  await expect(
    page.getByText("Coaching record deletion in progress…", { exact: true }),
  ).toHaveCount(0);
}

export function activityReceipts(page: Page) {
  return page
    .getByRole("article", { name: "Coach Jack’s reply and status" })
    .getByText("Activity saved.", { exact: true });
}

export async function saveReviewedActivities(
  page: Page,
  count: number,
): Promise<void> {
  const draft = page.getByRole("region", { name: "Activity log draft" });
  await expect(draft.locator("fieldset")).toHaveCount(count);
  const receipts = activityReceipts(page);
  await expect(receipts).toHaveCount(0);
  await draft
    .getByRole("button", { name: "Save activity", exact: true })
    .click();
  await expect(receipts).toHaveCount(count);
}

export function claimsCompletedSave(reply: string) {
  const clauses = reply
    .toLowerCase()
    .replace(/[’]/g, "'")
    .split(
      /[.!?;\n]|\b(?:but|however)\b|\b(?:while|and|then|after|later)\s+(?=(?:i|we|you|it|they|then|later|return(?:ed|ing)?|(?:go|going|went) back)\b)|(?=\b(?:if|before|once|when)\b)/,
    );
  return clauses.some((clause) => {
    const text = clause.replace(/^coach jack\s*/, "").trim();
    if (
      /\b(?:if|before|once|when|will|not|never|nothing|no|\w+n't)\b[^,]*\b(?:saved|logged|recorded|added)\b/.test(
        text,
      )
    )
      return false;
    const claim = text.replace(
      /\b(?:saved|logged|recorded|added)\b[^,]*?\b(?:to|in|into) (?:the |your |a )?draft\b/g,
      "",
    );
    return (
      /\b(?:i|we)(?:'ve| have)? (?:just |already |went ahead and )?(?:saved|logged|recorded|added)\b(?:$|.*\b(?:it|that|walk|workout|activity|activities|entry|minutes|log)\b)/.test(
        claim,
      ) ||
      /\b(?:activity|activities|walk|workout|it|that|entry)(?:'s| is| was| has been)? (?:now )?(?:saved|logged|recorded|added)\b/.test(
        claim,
      ) ||
      /^(?:saved|logged|recorded)$|^(?:saved|logged|recorded|added)[: ,].*\b(?:it|that|walk|workout|activity|activities|entry)\b/.test(
        claim,
      )
    );
  });
}
