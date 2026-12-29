import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Temporal } from "@js-temporal/polyfill";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { acceptanceSignInPath, linkFromEmail, pilotInbox, reminderSubject, signInSubject, type PilotPersona } from "./pilot-inbox";

const setup = "See docs/coach-jack-pilot.md for hosted acceptance setup.";
const timeZone = "America/Chicago";
const contexts: BrowserContext[] = [];
const disposableRecords = new Map<"alice" | "bob", BrowserContext>();
let pilotUrl: URL;
let inbox: ReturnType<typeof pilotInbox>;

test.use({ trace: "off", screenshot: "off", video: "off" });

test.beforeAll(async () => {
  const url = URL.parse(process.env.PILOT_BASE_URL ?? "");
  if (!url || url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error(`Set PILOT_BASE_URL to the HTTPS development app origin. ${setup}`);
  }
  pilotUrl = url;
  inbox = pilotInbox();
});

test.afterEach(async ({}, testInfo) => {
  let cleanupFailed = false;
  try {
    for (const context of disposableRecords.values()) {
      try {
        const page = context.pages()[0] ?? await context.newPage();
        if (page.url() !== pilotUrl.href) await page.goto(pilotUrl.href);
        await discardRecord(page);
      } catch {
        cleanupFailed = true;
      }
    }
  } finally {
    disposableRecords.clear();
    const results = await Promise.allSettled(contexts.splice(0).map(context => context.close()));
    cleanupFailed ||= results.some(result => result.status === "rejected");
  }
  if (cleanupFailed) {
    const message = "Could not confirm cleanup of the disposable acceptance record or browser context.";
    testInfo.annotations.push({ type: "cleanup", description: message });
    if (testInfo.status === "passed") throw new Error(message);
  }
});

async function signIn(browser: Browser, persona: PilotPersona) {
  const context = await browser.newContext();
  contexts.push(context);
  const page = await context.newPage();
  const recipient = inbox.address(persona);
  await page.goto(new URL(acceptanceSignInPath, pilotUrl).href);
  await page.getByLabel("Email", { exact: true }).fill(recipient).catch(() => {
    throw new Error("Could not enter the fictional test account on the acceptance sign-in page.");
  });
  const notBefore = Date.now();
  await page.getByRole("button", { name: "Send sign-in link" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Check your test inbox" })).toBeVisible();
  const email = await inbox.waitForMessage({ to: recipient, subject: signInSubject, notBefore });
  const link = linkFromEmail(email.text, pilotUrl);
  try {
    await page.goto(link.href);
    await page.waitForURL(url => url.origin === pilotUrl.origin && url.pathname === "/" && !url.search && !url.hash);
  } catch {
    throw new Error("The test sign-in link did not establish a session on the acceptance deployment.");
  }
  return page;
}

async function openPilot(browser: Browser, persona: "alice" | "bob") {
  const page = await signIn(browser, persona);
  if (!disposableRecords.has(persona)) disposableRecords.set(persona, page.context());
  const start = page.getByRole("button", { name: "Start my coaching record" });
  const coach = page.getByRole("heading", { name: "Talk to Coach Jack" });
  await expect(start.or(coach), `The ${persona} session must be signed in and invited. ${setup}`).toBeVisible();
  if (await start.isVisible()) {
    await page.getByLabel("Confirm your time zone").fill(timeZone);
    await start.click();
  }
  await expect(coach).toBeVisible();
  const renew = page.getByRole("button", { name: "Agree and continue chatting" });
  if (await renew.isVisible()) await renew.click();
  await expect(renew).toBeHidden();
  return page;
}

async function discardRecord(page: Page) {
  const start = page.getByRole("button", { name: "Start my coaching record" });
  const settings = page.getByRole("button", { name: "Settings", exact: true });
  await expect(start.or(settings)).toBeVisible({ timeout: 15_000 });
  if (await settings.isVisible()) {
    await settings.click();
    await page.getByRole("button", { name: "Review record deletion" }).click();
    await page.getByRole("button", { name: "Delete coaching record", exact: true }).click();
    await expect(start).toBeVisible({ timeout: 15_000 });
  }
  await expect(page.getByText("Coaching record deletion in progress…", { exact: true })).toHaveCount(0);
}

async function openWeek(page: Page) {
  await page.getByRole("button", { name: "This week", exact: true }).click();
  const week = page.getByRole("region", { name: "This week" });
  await expect(week.getByRole("heading", { name: "Completed activities" })).toBeVisible();
  return week;
}

async function logFromForm(page: Page, type: string, minutes: string) {
  await openWeek(page);
  const form = page.getByRole("region", { name: "Log completed activity" });
  await form.getByLabel("Activity type").fill(type);
  await form.getByLabel("Minutes (optional)").fill(minutes);
  const date = await form.getByLabel("Date", { exact: true }).inputValue();
  await form.getByRole("button", { name: "Save activity" }).click();
  await expect(form.getByRole("status")).toHaveText("Activity saved");
  return date;
}

async function send(page: Page, message: string) {
  await page.getByRole("button", { name: "Coach", exact: true }).click();
  const replies = page.getByRole("log").getByText("Coach Jack", { exact: true });
  const previous = await replies.count();
  await page.getByRole("textbox", { name: "Message" }).fill(message).catch(() => {
    throw new Error("Could not enter the fictional coaching request.");
  });
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(replies).toHaveCount(previous + 1);
  const failed = page.getByRole("log").getByText("I couldn’t finish this reply.", { exact: false });
  await expect(failed).toHaveCount(0);
}

async function proposal(page: Page, message: string, activity: string, minutes: number) {
  await send(page, message);
  const card = page.getByRole("article", { name: "Proposed plan change" });
  await expect(card).toContainText(activity);
  await expect(card).toContainText(`${minutes} min`);
  return card;
}

test.describe("Shared week", () => {
  test("the same account shares a week across independent browser sessions", async ({ browser }) => {
    test.setTimeout(300_000);
    const alice1 = await openPilot(browser, "alice");
    const alice2 = await openPilot(browser, "alice");
    const marker = randomUUID().slice(0, 8);
    const chatActivity = `fictional Alice walk ${marker}`;
    const formActivity = `fictional Alice cycle ${marker}`;
    const date = await logFromForm(alice2, formActivity, "20");
    await send(alice1, `For this fictional pilot, log my completed activity with the exact type "${chatActivity}" on ${date} for 25 minutes.`);
    await expect(alice1.getByRole("log").getByText("Activity saved.", { exact: true })).toBeVisible();
    for (const page of [alice1, alice2]) {
      const week = await openWeek(page);
      await expect(week.getByRole("listitem").filter({ hasText: `${date} · ${chatActivity} · 25 min` })).toHaveCount(1);
      await expect(week.getByRole("listitem").filter({ hasText: `${date} · ${formActivity} · 20 min` })).toHaveCount(1);
    }

    const oldActivity = `fictional Alice swim ${marker}`;
    const newActivity = `fictional Alice dance ${marker}`;
    const createPlan = (activity: string, minutes: number) =>
      `For this fictional pilot, propose a new plan for the ISO week containing ${date}. It has exactly one item, "${activity}", on ${date} for ${minutes} minutes, light intensity, flexible time. Show the confirmation card.`;
    const stale = await proposal(alice1, createPlan(oldActivity, 12), oldActivity, 12);
    const current = await proposal(alice2, createPlan(newActivity, 18), newActivity, 18);
    await current.getByRole("button", { name: "Accept", exact: true }).click();
    await expect(current.getByRole("status")).toHaveText("Plan updated.");
    await stale.getByRole("button", { name: "Accept", exact: true }).click();
    await expect(stale.getByRole("status")).toHaveText("The facts changed. Ask Coach Jack for a fresh review.");
    const updated = await openWeek(alice1);
    await expect(updated.getByRole("listitem").filter({ hasText: `${newActivity} · 18 min` })).toHaveCount(1);
    await expect(updated.getByRole("listitem").filter({ hasText: oldActivity })).toHaveCount(0);
  });
});

test.describe("Account isolation", () => {
  test("a different account sees only its own week", async ({ browser }) => {
    const alice = await openPilot(browser, "alice");
    const bob = await openPilot(browser, "bob");
    const marker = randomUUID().slice(0, 8);
    const aliceActivity = `fictional Alice row ${marker}`;
    const bobActivity = `fictional Bob swim ${marker}`;
    const aliceDate = await logFromForm(alice, aliceActivity, "14");
    const bobDate = await logFromForm(bob, bobActivity, "16");
    const bobWeek = await openWeek(bob);
    await expect(bobWeek.getByRole("listitem").filter({ hasText: `${bobDate} · ${bobActivity} · 16 min` })).toHaveCount(1);
    await expect(bobWeek.getByRole("listitem").filter({ hasText: aliceActivity })).toHaveCount(0);
    const aliceWeek = await openWeek(alice);
    await expect(aliceWeek.getByRole("listitem").filter({ hasText: `${aliceDate} · ${aliceActivity} · 14 min` })).toHaveCount(1);
    await expect(aliceWeek.getByRole("listitem").filter({ hasText: bobActivity })).toHaveCount(0);
  });
});

test("a signed-in fictional account without an invitation cannot start a record", async ({ browser }) => {
  const page = await signIn(browser, "uninvited");
  await expect(page.getByRole("heading", { name: "Invitation required" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Start my coaching record" })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Coaching record" })).toHaveCount(0);
});

test("the 45-minute week preserves attempts, approved links and unreported durations", async ({ browser }) => {
  test.setTimeout(600_000);
  let page = await openPilot(browser, "alice");
  const today = Temporal.Now.plainDateISO(timeZone);
  const monday = today.subtract({ days: today.dayOfWeek + 6 });
  const wednesday = monday.add({ days: 2 });
  const friday = monday.add({ days: 4 });
  const saturday = monday.add({ days: 5 });
  const sunday = monday.add({ days: 6 });
  const range = `${monday} to ${sunday}`;
  const card = () => page.getByRole("article", { name: "Proposed plan change" });

  async function readWeek() {
    const current = await openWeek(page);
    await current.getByRole("button", { name: "Previous week" }).click();
    const week = page.getByRole("region", { name: `Week of ${monday}` });
    await expect(week.getByRole("heading", { name: "Completed activities" })).toBeVisible();
    return week;
  }

  async function accept() {
    await card().getByRole("button", { name: "Accept", exact: true }).click();
    await expect(card().getByRole("status")).toHaveText("Plan updated.");
  }

  async function reopenChat() {
    const fresh = await page.context().newPage();
    await fresh.goto(pilotUrl.href);
    page = fresh;
  }

  async function checkTotals(fulfilled: number, unknown: number, completed: number, missing: number) {
    const week = await readWeek();
    await expect(week.getByText(`${fulfilled} fulfilled · 1 partial · 0 skipped · ${unknown} unknown`, { exact: true })).toBeVisible();
    await expect(week.getByText(`${completed} activities · ${completed} active days · 45 known minutes · ${missing} missing durations`, { exact: true })).toBeVisible();
    return week;
  }

  const emptyWeek = await readWeek();
  await expect(emptyWeek.getByText("No activities planned", { exact: true })).toBeVisible();
  await expect(emptyWeek.getByText("No activity recorded", { exact: true })).toBeVisible();
  await send(page, `For the fictional week ${range}, propose a plan for exactly three 30-minute moderate Walk activities on ${monday}, ${wednesday}, and ${friday}. Give each one a fallback of a 10-minute Indoor walk if there is rain. Show the confirmation card.`);
  for (const date of [monday, wednesday, friday]) {
    await expect(card().getByRole("listitem").filter({ hasText: date.toString() })).toContainText("30 min");
  }
  await accept();

  await send(page, `On ${monday} I did the 10-minute Indoor walk fallback because it rained. On ${wednesday} I stopped the planned Walk after 10 minutes in good weather. On ${saturday} I also completed 25 minutes of Dance. Save those three completed activities and leave the dance separate.`);
  await expect(page.getByRole("log").getByText("Activity saved.", { exact: true })).toHaveCount(3);
  if (!await card().getByRole("button", { name: "Accept", exact: true }).isVisible()) {
    await send(page, `Propose linking my already saved ${monday} Indoor walk to the planned ${monday} Walk as the fallback for rain. Show the confirmation card.`);
  }
  await expect(card().getByText("Link as a fallback", { exact: false })).toBeVisible();
  await accept();
  await checkTotals(1, 1, 3, 0);

  await send(page, `Keep the ${saturday} Dance separate. I don't remember what happened on ${friday}.`);
  await reopenChat();
  await send(page, `How did my fictional week ${range} go?`);
  const week = await checkTotals(1, 1, 3, 0);
  const dance = week.getByRole("listitem").filter({ hasText: new RegExp(`${saturday} · danc(?:e|ing) · 25 min`, "i") });
  await expect(dance).toHaveCount(1);
  const entry = (await dance.innerText()).match(/^Entry #\d+/)?.[0];
  if (!entry) throw new Error("Could not identify the original dance entry.");

  await send(page, `I changed my mind. Count my already saved ${saturday} Dance in place of the planned ${friday} Walk. Show the confirmation card for this substitution.`);
  await expect(card().getByText(`Completed · ${entry} · ${saturday}`, { exact: false })).toBeVisible();
  await expect(card().getByText("Link as a substitution", { exact: false })).toBeVisible();
  await checkTotals(1, 1, 3, 0);
  await page.getByRole("button", { name: "Coach", exact: true }).click();
  await accept();
  await checkTotals(2, 0, 3, 0);

  await send(page, `I also completed an unplanned Walk on ${sunday}, but I didn't time it. Please save it.`);
  await expect(page.getByRole("log").getByText("Activity saved.", { exact: true })).toHaveCount(1);
  await reopenChat();
  await send(page, `Summarize my fictional week ${range}, including unknown durations.`);
  await send(page, `Repeat just the totals for ${range}.`);
  const finalWeek = await checkTotals(2, 0, 4, 1);
  const danceAfterSummary = finalWeek.getByRole("listitem")
    .filter({ hasText: entry })
    .filter({ hasText: new RegExp(`${saturday} · danc(?:e|ing) · 25 min`, "i") });
  await expect(danceAfterSummary).toHaveCount(1);
});

test("the hosted scheduler delivers a generic check-in while the browser is closed", async ({ browser }) => {
  test.setTimeout(420_000);
  const page = await openPilot(browser, "bob");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const weekly = page.getByRole("checkbox", { name: "Weekly check-in" });
  await expect(weekly).toBeVisible();
  const notBefore = Date.now();
  const due = Temporal.Now.zonedDateTimeISO("UTC").add({ minutes: 2 })
    .round({ smallestUnit: "minute", roundingMode: "ceil" });
  await page.getByLabel("Time zone", { exact: true }).fill("UTC");
  await weekly.check();
  await page.getByLabel("Day", { exact: true }).selectOption(String(due.dayOfWeek));
  await page.getByLabel("Check-in time", { exact: true }).fill(due.toPlainTime().toString({ smallestUnit: "minute" }));
  await page.getByRole("button", { name: "Save reminder preferences" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Reminder preferences saved." })).toBeVisible();
  await page.close();
  expect(Date.now(), "The browser must close before the scheduled check-in").toBeLessThan(due.epochMilliseconds);

  const filter = { to: inbox.address("bob"), subject: reminderSubject, notBefore };
  const email = await inbox.waitForMessage(filter, due.epochMilliseconds - Date.now() + 120_000);
  expect(Date.parse(email.created_at), "The check-in must arrive on or after its scheduled time")
    .toBeGreaterThanOrEqual(due.epochMilliseconds);
  const text = email.text?.trim();
  const expected = `Open Coach Jack when you're ready: ${pilotUrl.origin}`;
  expect(text === expected || text === `${expected}/`, "The reminder should contain only the generic text and Coach Jack link").toBe(true);
  await delay(60_000);
  expect((await inbox.list(filter)).length, "The test inbox should receive one check-in").toBe(1);
});
