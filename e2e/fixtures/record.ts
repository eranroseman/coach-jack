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

export async function expectChatDisclosure(page: Page, model?: string) {
  await expect(
    page.getByText(
      /Chat history stays in this tab.*Kilo AI Gateway and the inference provider receive your message/,
    ),
  ).toBeVisible();
  const route = page.getByText(
    /^Coach Jack requests .+ through Amazon Bedrock, Azure, or Google Vertex only\.$/,
  );
  await expect(route).toBeVisible();
  if (model) await expect(route.locator("strong")).toHaveText(model);
}

export async function createCoachingRecord(
  page: Page,
  timeZone: string,
): Promise<void> {
  await expect(page.getByText(/Convex hosts your record/)).toBeVisible({
    timeout: 15000,
  });
  await page.getByLabel("Confirm your time zone").fill(timeZone);
  await page.getByRole("button", { name: "Start my coaching record" }).click();
  await expect(
    page.getByRole("link", { name: "Coach", exact: true }),
  ).toBeVisible({ timeout: 15000 });
}

export async function enableCoachChat(page: Page): Promise<void> {
  await page.getByRole("link", { name: "Coach", exact: true }).click();
  const agree = page.getByRole("button", {
    name: /^Agree and (open chat|continue chatting)$/,
  });
  const composer = page.getByRole("textbox", { name: "Message" });
  await expect(agree.or(composer)).toBeVisible({ timeout: 15000 });
  if (await agree.isVisible()) {
    await expectChatDisclosure(page);
    await agree.click();
  }
  await expect(composer).toBeEditable({ timeout: 15000 });
}

// A terminal failure replaces the assistant message in newer clients.
export async function coachReplySucceeded(
  page: Page,
  index: number,
  phase: "initial" | "continuation",
  timeout?: number,
) {
  const log = page.getByRole("log");
  const failure = log
    .getByRole("article")
    .nth(index)
    .getByRole("alert")
    .filter({
      hasText: /Coach Jack couldn’t finish (this reply|the answer)\./,
    });
  const reply = log.locator('[data-author="assistant"]').nth(index);
  const finished =
    phase === "initial"
      ? reply
      : reply.and(page.locator('[data-continuation="complete"]'));
  await expect(finished.or(failure).first()).toBeVisible({ timeout });
  return (
    !(await failure.isVisible()) &&
    !(await reply.innerText()).includes("I couldn’t finish this reply.")
  );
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
    .getByRole("navigation", { name: "Coaching record", exact: true })
    .locator('a[href="#this-week"]')
    .click({ timeout });
  const current = page.getByRole("button", {
    name: "Current week",
    exact: true,
  });
  await expect(current).toBeVisible({ timeout });
  if (await current.isEnabled()) await current.click({ timeout });
  return loadedWeek(page.getByRole("region", { name: "This week" }), timeout);
}

export async function expectCoachQuickLogFocus(page: Page, origin: URL) {
  const opener = page
    .getByRole("region", { name: "Talk to Coach Jack", exact: true })
    .getByRole("button", { name: "Log activity", exact: true });
  const form = page.getByRole("region", { name: "Log completed activity" });
  await page.goto(origin.href);
  for (const hash of ["", "#coach"]) {
    if (hash) {
      await openWeek(page);
      await page.getByRole("link", { name: "Coach", exact: true }).click();
    }
    const coachUrl = new URL(hash, origin).href;
    await expect(page).toHaveURL(coachUrl);
    await opener.press("Enter");
    await expect(
      form.getByRole("textbox", { name: /^(Action|Activity type)$/ }),
    ).toBeFocused();
    await form.getByRole("button", { name: "Back to Coach" }).press("Enter");
    await expect(page).toHaveURL(coachUrl);
    await expect(opener).toBeFocused();
  }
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
  await form
    .getByRole("textbox", { name: /^(Action|Activity type)$/ })
    .fill(type);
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
