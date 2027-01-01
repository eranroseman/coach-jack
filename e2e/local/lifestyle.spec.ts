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
    first.getByText(/optional four-week lifestyle review is available/),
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
    await button(page, "Open private lifestyle review").press("Enter");
    await button(page, "Save private review").click();
    await expect(page.getByText(/— Unrated/)).toHaveCount(6);
    const [type, times] = examples[pillar];
    const week = await openWeek(page);
    const plan = week.getByRole("region", { name: "Plan", exact: true });
    await plan.getByRole("button", { name: "Plan an action" }).press("Enter");
    const form = plan.getByRole("form", { name: "Plan an action" });
    if (pillar === "movement")
      await expect(form.getByLabel("Pillar")).toBeFocused();
    await form.getByLabel("Pillar").selectOption(pillar);
    await form.getByLabel("Action", { exact: true }).fill(type);
    await form.getByLabel("Times this week").fill(String(times));
    if (pillar === "movement") {
      const repetitions = form.getByLabel("Times this week");
      await repetitions.clear();
      await repetitions.pressSequentially("1e");
      await form.getByLabel("Schedule (optional)").fill("After lunch");
      await page.getByRole("link", { name: "Settings" }).click();
      await openWeek(page);
      await expect(form.getByLabel("Action", { exact: true })).toHaveValue(
        type,
      );
      await openPreviousWeek(page);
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
    await expect(editor.getByLabel("Pillar")).toHaveValue(pillar);
    for (const field of [/Intensity/i, /Reps per set/i])
      await expect(editor.getByLabel(field)).toHaveCount(
        pillar === "movement" ? 1 : 0,
      );
    const date = await editor.getByLabel("Date", { exact: true }).inputValue();
    await editor.getByRole("button", { name: "Save activity" }).press("Enter");
    const expectedProgress = `1 of ${times}`;
    await expect(row).toContainText(expectedProgress);
    const entries = week
      .getByRole("region", { name: "Completed activities" })
      .getByRole("listitem");
    await expect(entries).toHaveCount(1);
    await expect(entries).toContainText(type);
    expect(await savedWeek(pillar, date)).toMatchObject({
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
    await button(first, "Open private lifestyle review").click();
    await first.getByLabel("Restorative sleep", { exact: true }).fill("8");
    await button(first, "Save private review").click();
    await button(first, "Remember this").click();
    await expect(button(first, "Withdraw permission")).toBeVisible();
    await expect(await ask(first, "Echo shared rating")).toContainText(
      "Sleep echo",
    );
    const second = await signInAs("privacy");
    await button(second, "Open private lifestyle review").click();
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
    await button(second, "Withdraw permission").click();
    const rating = second.getByRole("form", {
      name: "Restorative sleep rating",
    });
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
    await button(second, "Delete rating").click();
    await expect(
      second.getByRole("group", { name: "Review rating deletion" }),
    ).toContainText(date);
    await button(second, "Cancel").press("Enter");
    await expect(button(second, "Delete rating")).toBeFocused();
    await button(second, "Delete rating").click();
    await button(second, "Delete Restorative sleep rating").click();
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
