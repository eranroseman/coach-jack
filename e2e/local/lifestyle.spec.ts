import { Temporal } from "@js-temporal/polyfill";
import { expect, type Page } from "@playwright/test";
import { pillars } from "../../convex/domain/actions";
import { weekOf } from "../../convex/domain/isoCalendar";
import {
  logFromForm,
  openPreviousWeek,
  openWeek,
  saveReviewedActivities,
} from "../fixtures/record";
import { local, savedWeek, startRecord, timeZone } from "./app";

const examples = {
  movement: ["Walk after lunch", 3],
  nutrition: ["Pack a bean salad for lunch", 2],
  sleep: ["Put the phone away before bed", 7],
  stress: ["Take a quiet break after work", 1],
  connection: ["Invite a friend to join Wednesday’s walk", 1],
  substances: ["Contact a smoking cessation service", 1],
} as const;
const today = () => Temporal.Now.plainDateISO(timeZone);
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
async function ask(page: Page, message: string) {
  const replies = page.getByRole("log").locator('[data-author="assistant"]');
  const count = await replies.count();
  await page.getByRole("textbox", { name: "Message" }).fill(message);
  await button(page, "Send").click();
  await expect(replies).toHaveCount(count + 1);
  return replies.nth(count);
}

async function movementHistory(
  signInAs: (role: "beforeIntake" | "movementHistory") => Promise<Page>,
) {
  const current = today();
  const monday = current.subtract({ days: current.dayOfWeek - 1, weeks: 1 });
  const date = (days: number) => monday.add({ days }).toString();
  const first = await signInAs("beforeIntake");
  await startRecord(first);
  await logFromForm(first, "Walk", "15", date(0));
  expect((await savedWeek("beforeIntake", date(0))).activities).toMatchObject([
    { type: "Walk", date: date(0), minutes: 15 },
  ]);
  await first.getByRole("link", { name: "Coach", exact: true }).click();
  await expect(
    first.getByText("Your four-week review is ready.", { exact: true }),
  ).toBeVisible();

  const page = await signInAs("movementHistory");
  await startRecord(page);
  for (const [day, type, minutes] of [
    [0, "Indoor walk", "10"],
    [2, "Walk", "10"],
    [5, "Dance", "25"],
    [6, "Walk", ""],
  ] as const)
    await logFromForm(page, type, minutes, date(day));
  const completed = (await openPreviousWeek(page)).getByRole("region", {
    name: "Completed activities",
  });
  await expect(completed.getByRole("listitem")).toHaveCount(4);
  await expect(completed).toContainText("45 minutes logged");
  await expect(completed).toContainText("1 duration");
  expect(await savedWeek("movementHistory", date(0))).toMatchObject({
    totalActivities: 4,
    knownMinutes: 45,
    missingDurations: 1,
  });
  await page.getByRole("link", { name: "Coach", exact: true }).click();
  const reply = await ask(page, `Show progress ${date(0)} through ${date(6)}`);
  await expect(reply).toContainText("Known minutes: 45");
  await expect(reply).toContainText("Missing durations: 1");
}

const goals = ["Walk with friends", "Get outside"];
async function chooseGoal(page: Page) {
  const message = page.getByRole("textbox", { name: "Message" });
  await message.fill("My walking plan");
  await page.getByRole("link", { name: "Manage goals" }).click();
  const section = page.getByRole("region", { name: "Lifestyle goals" });
  await expect(
    section.getByRole("heading", { name: "Lifestyle goals" }),
  ).toBeFocused();
  for (const goal of goals) {
    await section.getByLabel("Topic").selectOption("movement");
    await section.getByLabel("What would you like to change?").fill(goal);
    await button(page, "Add goal").click();
    await expect(section.getByText(goal, { exact: true })).toBeVisible();
  }
  await button(page, `Choose as focus: ${goals[0]}`).click();
  await expect(section.getByText("Current focus")).toBeVisible();
  await page.goBack();
  await expect(message).toHaveValue("My walking plan");
  await expect(
    page.getByText(`Current focus: ${goals[0]}`, { exact: false }),
  ).toBeVisible();
}

async function openReview(page: Page) {
  await page
    .getByRole("link", { name: "Open private lifestyle review" })
    .press("Enter");
  await expect(page).toHaveURL(/#settings\/privacy$/);
  await expect(
    page.getByRole("heading", { name: "Privacy & sharing" }),
  ).toBeFocused();
  await expect(button(page, "Save private review")).toBeVisible();
}

for (const pillar of pillars) {
  local(`lifestyle: ${pillar}`, async ({ signInAs }) => {
    if (pillar === "movement") await movementHistory(signInAs);
    const page = await signInAs(pillar);
    await startRecord(page);
    await expect(page.getByRole("navigation").getByRole("link")).toHaveText([
      "Coach",
      "Plan & progress",
      "Settings",
    ]);
    if (pillar === "movement") {
      await chooseGoal(page);
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(
        page.getByText("Your four-week review is ready.", { exact: true }),
      ).toBeVisible();
    }
    await openReview(page);
    await button(page, "Save private review").click();
    await expect(page.getByText(/— Unrated/)).toHaveCount(6);
    const [type, times] = examples[pillar];
    const week = await openWeek(page);
    const plan = week.getByRole("region", { name: "Plan", exact: true });
    await plan.getByRole("button", { name: "Plan an action" }).press("Enter");
    const form = plan.getByRole("form", { name: "Plan an action" });
    if (pillar === "movement")
      await expect(form.getByLabel("Topic")).toBeFocused();
    await form.getByLabel("Topic").selectOption(pillar);
    await form.getByLabel("Action", { exact: true }).fill(type);
    await form.getByLabel("Times this week").fill(String(times));
    if (pillar === "movement") {
      await form.getByText("Goals and fallback", { exact: true }).click();
      for (const goal of goals)
        await form.getByLabel(`Supports ${goal}`).check();
      const repetitions = form.getByLabel("Times this week");
      await repetitions.clear();
      await repetitions.pressSequentially("1e");
      await form.getByText("Timing and repeats", { exact: true }).click();
      await form.getByLabel("Schedule (optional)").fill("After lunch");
      await page.getByRole("link", { name: "Settings" }).click();
      await openWeek(page);
      await expect(form.getByLabel("Action", { exact: true })).toHaveValue(
        type,
      );
      await openPreviousWeek(page);
      const section = page.getByRole("region", { name: "Lifestyle goals" });
      for (const goal of goals)
        await expect(section.getByText(goal, { exact: true })).toBeVisible();
      await expect(section.getByText("Current focus")).toBeVisible();
      await button(page, "Current week").click();
      await expect(form.getByLabel("Schedule (optional)")).toHaveValue(
        "After lunch",
      );
      await expect(repetitions).toHaveValue("1e");
      for (const invalid of ["1e", "0", "-1", "1.5"]) {
        await repetitions.fill(invalid);
        await form.getByRole("button", { name: "Save plan" }).click();
        await expect(repetitions).toBeFocused();
      }
      await repetitions.fill(String(times));
      await expect(
        form.getByRole("button", { name: "Save plan" }),
      ).toBeEnabled();
    }
    await form.getByRole("button", { name: "Save plan" }).click();
    if (pillar === "movement")
      await expect(
        plan.getByRole("button", { name: "Plan an action" }),
      ).toBeFocused();
    const row = plan
      .getByRole("listitem")
      .filter({ has: page.getByRole("heading", { name: type }) });
    await expect(row).toContainText("Day flexible");
    await row
      .getByRole("button", { name: /^Log this activity/ })
      .press("Enter");
    const editor = row.getByRole("region", { name: "Log a new attempt" });
    await expect(editor.getByLabel("Topic")).toHaveValue(pillar);
    await editor.getByText("More details", { exact: true }).click();
    for (const field of [/Intensity/i, /Reps per set/i]) {
      if (pillar === "movement")
        await expect(editor.getByLabel(field)).toBeVisible();
      else await expect(editor.getByLabel(field)).toHaveCount(0);
    }
    if (pillar === "movement") {
      const reps = editor.getByLabel(/Reps per set/i);
      await reps.fill("10, bad");
      await editor.getByText("More details", { exact: true }).click();
      await editor.getByRole("button", { name: "Save activity" }).click();
      await expect(reps).toBeFocused();
      await reps.clear();
    }
    const date = await editor.getByLabel("Date", { exact: true }).inputValue();
    await editor.getByRole("button", { name: "Save activity" }).press("Enter");
    const expectedProgress = `1 of ${times}`;
    await expect(row).toContainText(expectedProgress);
    const entries = week
      .getByRole("region", { name: "Completed activities" })
      .getByRole("listitem");
    await expect(entries).toHaveCount(1);
    await expect(entries).toContainText(type);
    const saved = await savedWeek(pillar, date);
    if (pillar === "movement")
      expect(new Set(saved.planned[0].goalIds).size).toBe(2);
    expect(saved).toMatchObject({
      planned: [{ type, pillar, times, date: null, fulfilledCount: 1 }],
      activities: [{ type, pillar, date }],
      completedCount: 1,
      totalActivities: pillar === "movement" ? 1 : 0,
    });
    await page.getByRole("link", { name: "Coach", exact: true }).click();
    await expect(await ask(page, `Check in ${weekOf(date)}`)).toContainText(
      expectedProgress,
    );
  });
}

local(
  "lifestyle: a second session withdraws access before retry",
  async ({ signInAs }) => {
    const first = await signInAs("privacy");
    await startRecord(first);
    const counts: number[][] = [];
    first.on("console", (event) => {
      const hit = /LOCAL_SHARING (\d+) (\d+)/.exec(event.text());
      if (hit) counts.push([Number(hit[1]), Number(hit[2])]);
    });
    await first.setViewportSize({ width: 390, height: 844 });
    await openReview(first);
    const sleep = first.getByLabel("Sleep", { exact: true });
    await sleep.fill("6");
    await openWeek(first);
    await first.getByRole("link", { name: "Settings" }).click();
    await expect(sleep).toHaveValue("6");
    await expect(
      first.getByRole("group", { name: "Email reminders" }),
    ).toBeVisible();
    await expect(button(first, "Review record deletion")).toBeVisible();
    const second = await signInAs("privacy");
    await second.getByRole("link", { name: "Settings" }).click();
    await second.goto(new URL("#settings/privacy", second.url()).href);
    await expect(
      second.getByRole("heading", { name: "Privacy & sharing" }),
    ).toBeFocused();
    await second.getByLabel("Sleep", { exact: true }).fill("8");
    await button(second, "Save private review").click();
    const stale = first.getByRole("region", { name: "Unsaved review" });
    await expect(stale).toContainText("Sleep — 6");
    await expect(stale.getByRole("spinbutton")).toHaveCount(0);
    await expect(button(first, "Save private review")).toHaveCount(0);
    const firstRating = first.getByRole("form", {
      name: "Sleep rating",
    });
    const rating = second.getByRole("form", {
      name: "Sleep rating",
    });
    await expect(firstRating.getByRole("spinbutton")).toHaveValue("8");
    await expect(firstRating).toContainText("Private");
    await button(first, "Discard draft").click();
    await expect(stale).toHaveCount(0);
    await expect(
      first.getByRole("heading", { name: /^\d{4}-\d{2}-\d{2}$/ }),
    ).toHaveCount(1);
    await button(first, "Share with this chat").press("Enter");
    await expect(firstRating.getByRole("status")).toHaveText(
      "Shared with this chat.",
    );
    await expect(firstRating.getByRole("heading")).toBeFocused();
    await expect(rating).toContainText("Shared in another chat only.");
    await expect(button(second, "Open Coach")).toHaveCount(0);
    await button(first, "Open Coach").click();
    await expect(first.getByRole("log").getByRole("article")).toHaveCount(0);
    await first.getByRole("link", { name: "Settings" }).click();
    await button(first, "Share with future chats").press("Enter");
    await expect(firstRating.getByRole("heading")).toBeFocused();
    await expect(rating).toContainText("Shared with future chats.");
    await first.getByRole("link", { name: "Coach", exact: true }).click();
    await expect(first.getByRole("log").getByRole("article")).toHaveCount(0);
    await expect(await ask(first, "Echo shared rating")).toContainText(
      "Sleep echo",
    );
    const date = today().toString();
    const instruction = `Check sharing ${date}`;
    await ask(first, instruction);
    await saveReviewedActivities(first, 1);
    const receipts = first
      .getByRole("log")
      .getByText("Activity saved.", { exact: true });
    const retry = button(first, "Retry answer");
    await expect(retry).toBeVisible();
    await expect.poll(() => counts).toEqual([[1, 1]]);
    const saved = await savedWeek("privacy", date);
    expect(saved.activities).toHaveLength(1);
    await button(second, "Withdraw sharing").press("Enter");
    await expect(rating.getByRole("heading")).toBeFocused();
    await expect(rating).toContainText("Private");
    await expect(rating.getByRole("spinbutton")).toHaveValue("8");
    await expect(first.getByText(/Ask again for a fresh answer/)).toBeVisible();
    await expect(retry).toHaveCount(0);
    await expect(receipts).toHaveCount(1);
    expect(counts).toEqual([[1, 1]]);
    await expect(await ask(first, instruction)).toContainText(
      "Rating hits 0, echo hits 0",
    );
    await expect
      .poll(() => counts)
      .toEqual([
        [1, 1],
        [0, 0],
      ]);
    await expect(receipts).toHaveCount(1);
    await button(second, "Share with future chats").click();
    await expect(rating).toContainText("Shared with future chats.");
    await rating.getByRole("spinbutton").fill("7");
    await button(second, "Save correction").press("Enter");
    await expect(rating.getByRole("status")).toContainText("Correction saved");
    await expect(button(second, "Save correction")).toBeFocused();
    await first.getByRole("link", { name: "Settings" }).click();
    await expect(firstRating).toContainText("Private");
    await expect(firstRating.getByRole("spinbutton")).toHaveValue("7");
    await button(second, "Delete rating").click();
    await expect(
      second.getByRole("group", { name: "Review rating deletion" }),
    ).toContainText(date);
    await button(second, "Cancel").press("Enter");
    await expect(button(second, "Delete rating")).toBeFocused();
    await button(second, "Delete rating").click();
    await button(second, "Delete Sleep rating").click();
    await expect(rating).toHaveCount(0);
    await expect(
      second.getByRole("heading", { name: date, exact: true }),
    ).toBeFocused();
    await expect(first.getByText(/— Unrated/)).toHaveCount(6);
    expect((await savedWeek("privacy", date)).activities).toEqual(
      saved.activities,
    );
  },
);
