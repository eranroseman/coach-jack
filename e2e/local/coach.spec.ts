import { weekOf } from "../../convex/domain/isoCalendar";
import { Temporal } from "@js-temporal/polyfill";
import { expect, type Locator, type Page } from "@playwright/test";
import { expireLocalConsent } from "../../scripts/local-consent.mts";
import {
  createCoachingRecord,
  activityReceipts,
  completedRow,
  logFromForm,
  openWeek,
  saveReviewedActivities,
} from "../fixtures/record";
import { reportedNumber } from "../progressReply";
import { local, startRecord, timeZone } from "./app";

const composer = (page: Page) => page.getByRole("textbox", { name: "Message" });
const draft = (page: Page) =>
  page.getByRole("region", { name: "Activity log draft" });
const coach = (page: Page) =>
  page.getByRole("link", { name: "Coach", exact: true }).click();

async function send(page: Page, message: string) {
  const replies = page.getByRole("log").locator('[data-author="assistant"]');
  const count = await replies.count();
  await composer(page).fill(message);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(replies).toHaveCount(count + 1);
  return replies.nth(count);
}

local(
  "a reviewed draft saves only edited activities once",
  async ({ signInAs }) => {
    const page = await signInAs("draft");
    await startRecord(page);
    const today = Temporal.Now.plainDateISO(timeZone).toString();
    await send(page, `Draft activities for ${today}`);
    const editor = draft(page);
    await expect(editor.getByLabel("Activity type")).toHaveValue("Walk");
    await expect(editor.getByLabel("Date")).toHaveValue(today);
    const minutes = editor.getByLabel("Minutes (optional)");
    await expect(minutes).toHaveValue("20");
    await minutes.fill("25");
    await expect(activityReceipts(page)).toHaveCount(0);
    const completed = (await openWeek(page)).getByRole("region", {
      name: "Completed activities",
    });
    await expect(completed.getByText("No activity logged")).toBeVisible();
    await coach(page);
    await expect(minutes).toHaveValue("25");
    await saveReviewedActivities(page, 1);
    await expect(editor).toHaveCount(0);
    const week = await openWeek(page);
    await expect(completed.getByRole("listitem")).toHaveCount(1);
    await expect(completedRow(week, today, "Walk", 25)).toHaveCount(1);
    await coach(page);
    const isoWeek = weekOf(today);
    await send(page, `Draft lunch ${isoWeek}`);
    await expect(editor.getByLabel("I only know the week")).toBeChecked();
    await saveReviewedActivities(page, 1);
    const latest = page.getByRole("article", {
      name: "Coach Jack’s reply and status",
    });
    await expect(latest.locator("time")).toHaveAttribute("datetime", isoWeek);
    const review = latest.getByRole("button", { name: "Review entry" });
    await review.click();
    const entry = page.getByRole("region", { name: "Review saved entry" });
    await entry.getByLabel("Action", { exact: true }).fill("Lentil salad");
    await entry.getByText("More details", { exact: true }).click();
    await entry.getByLabel("Notes (optional)").fill("private lunch note");
    await entry.getByRole("button", { name: "Save changes" }).click();
    await expect(entry).toHaveCount(0);
    await expect(latest.locator(".chat-receipt")).toContainText("Lentil salad");
    await review.click();
    await expect(entry.getByLabel("Notes (optional)")).toHaveValue(
      "private lunch note",
    );
    await expect(page.getByRole("log")).not.toContainText("private lunch note");
    page.once("dialog", (dialog) => dialog.accept());
    await entry.getByRole("button", { name: "Remove entry" }).click();
    await expect(latest).toContainText("Activity removed.");
  },
);

local(
  "a consent change pauses coaching until renewal in another session",
  async ({ signInAs }) => {
    const first = await signInAs("consent");
    await createCoachingRecord(first, timeZone);
    await expect(
      first.getByRole("link", { name: "Plan & progress", exact: true }),
    ).toHaveAttribute("aria-current", "page");
    const second = await signInAs("consent");

    const actions: string[] = [];
    const requests: string[] = [];
    for (const page of [first, second]) {
      page.on("console", (event) => {
        const marker =
          /\[CONVEX A\(coach:(sendTurn|continueAfterSave)\)\] \[LOG\].*COACH_ACCEPTANCE_(TOOLS|GATEWAY_TIMING)/.exec(
            event.text(),
          );
        if (!marker) return;
        // The fetch timer also fires on failures, before a turn can complete.
        (marker[2] === "TOOLS" ? actions : requests).push(marker[1]);
      });
    }
    for (const page of [first, second]) {
      await coach(page);
      await expect(
        page.getByRole("button", { name: "Agree and open chat" }),
      ).toBeVisible();
      await expect(composer(page)).toHaveCount(0);
    }
    expect(requests).toEqual([]);
    await second.getByRole("button", { name: "Agree and open chat" }).click();
    for (const page of [first, second])
      await expect(composer(page)).toBeEditable();
    expect(requests).toEqual([]);
    const today = Temporal.Now.plainDateISO(timeZone).toString();
    const reply = await send(
      first,
      `Draft activities for ${today} and show progress ${today} through ${today}`,
    );
    await expect(draft(first)).toBeVisible();
    // Coach requests access, prepares the draft, and replies.
    await expect
      .poll(() => requests)
      .toEqual(["sendTurn", "sendTurn", "sendTurn"]);
    await expireLocalConsent();
    for (const page of [first, second]) {
      await expect(
        page.getByRole("heading", { name: "Review your chat settings" }),
      ).toBeVisible();
      await expect(composer(page)).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Send" })).toHaveCount(0);
    }
    await saveReviewedActivities(first, 1);
    await expect(
      completedRow(await openWeek(second), today, "Walk", 20),
    ).toHaveCount(1);
    await coach(second);
    await expect.poll(() => actions).toEqual(["sendTurn"]);
    expect(requests).toEqual(["sendTurn", "sendTurn", "sendTurn"]);
    await second
      .getByRole("button", { name: "Agree and continue chatting" })
      .click();
    for (const page of [first, second])
      await expect(composer(page)).toBeEditable();
    await expect(await send(first, "Check consent")).toContainText(
      "Consent check complete.",
    );
    await expect(reply).toBeVisible();
    await expect(reply).not.toHaveAttribute("data-continuation", "complete");
    await expect.poll(() => actions).toEqual(["sendTurn", "sendTurn"]);
    expect(requests).toEqual(["sendTurn", "sendTurn", "sendTurn", "sendTurn"]);
  },
);

local(
  "progress reflects saved minutes across weeks and an empty week",
  async ({ signInAs }) => {
    const page = await signInAs("progress");
    const phone = { width: 390, height: 844 };
    const desktop = { width: 1280, height: 900 };
    await page.setViewportSize(phone);
    await startRecord(page);
    const message = composer(page);
    await expect(message).toBeInViewport({ ratio: 1 });
    await page.getByRole("button", { name: "Choose a topic" }).click();
    await page.getByRole("button", { name: "Sleep", exact: true }).click();
    await expect(message).toBeFocused();
    await expect(message).toHaveValue(/sleep/i);
    await expect(page.locator(".chat-turn")).toHaveCount(0);
    await page.setViewportSize(desktop);
    const answer = await send(page, "Check consent");
    await expect(answer).toContainText("Consent check complete.");
    const log = page.getByRole("log");
    const conversationBox = (await log.boundingBox())!;
    const composerBox = (await page.locator(".coach-composer").boundingBox())!;
    expect(
      Math.abs(conversationBox.width - composerBox.width),
    ).toBeLessThanOrEqual(1);
    expect(Math.abs(conversationBox.x - composerBox.x)).toBeLessThanOrEqual(1);
    const question = log.getByText("Check consent");
    await expect(question).toBeInViewport({ ratio: 1 });
    await expect(answer).toBeInViewport({ ratio: 1 });
    expect(conversationBox.width).toBeLessThan(750);
    const replyShortcut = page.getByRole("button", { name: "Write a reply" });
    await expect(replyShortcut).toHaveCount(0);

    async function uncovered(target: Locator) {
      await target.evaluate((node) => node.scrollIntoView({ block: "end" }));
      await expect(target).toBeInViewport({ ratio: 1 });
      return target.evaluate((node) => {
        const rect = node.getBoundingClientRect();
        return node.contains(
          document.elementFromPoint(
            rect.x + rect.width / 2,
            rect.y + rect.height / 2,
          ),
        );
      });
    }
    const today = Temporal.Now.plainDateISO(timeZone);
    const start = today.subtract({ days: today.dayOfWeek - 1, weeks: 11 });
    await logFromForm(page, "Walk", "20", start.toString());
    await logFromForm(page, "Dance", "45", start.add({ weeks: 1 }).toString());
    await logFromForm(page, "Stretch", "", today.toString());
    await coach(page);

    async function checkProgress(reply: Locator, added: number) {
      const table = reply.getByRole("table");
      await expect(table.getByRole("columnheader")).toHaveText([
        "Dates",
        "Known minutes",
        "Status",
      ]);
      const labels: string[] = [];
      const cells: string[] = [];
      for (let week = 0; week < 12; week++) {
        const first = start.add({ weeks: week });
        const last = week === 11 ? today : first.add({ days: 6 });
        labels.push(`${first} to ${last}`);
        if (week < 2) cells.push(week === 0 ? "20" : "45", "activity logged");
        else if (week === 11) cells.push(String(added), "so far");
        else cells.push("0", "no activity logged");
      }
      await expect(table.getByRole("rowheader")).toHaveText(labels);
      await expect(table.getByRole("cell")).toHaveText(cells);
      const answer = await reply.innerText();
      expect(reportedNumber(answer, "Known minutes", 65 + added)).toBe(true);
      expect(reportedNumber(answer, "Missing durations", 1)).toBe(true);
    }

    const range = `${start} through ${today}`;
    const progress = await send(page, `Show progress ${range}`);
    await checkProgress(progress, 0);
    const lastReplyLine = progress.getByText(/Missing durations: 1/);
    for (const size of [desktop, phone]) {
      await page.setViewportSize(size);
      await log.evaluate((node) => node.scrollIntoView({ block: "start" }));
      if (size === phone) {
        await expect(message).not.toBeInViewport();
        await expect(replyShortcut).toBeInViewport();
      }
      expect(await uncovered(lastReplyLine)).toBe(true);
    }
    const reviewed = await send(
      page,
      `Draft activities for ${today} and show progress ${range}`,
    );
    await expect(reviewed.getByRole("table")).toHaveCount(0);
    const response = page.getByRole("article", {
      name: "Coach Jack’s reply and status",
    });
    const save = draft(page).getByRole("button", {
      name: "Save activity",
      exact: true,
    });
    for (const size of [phone, desktop]) {
      await page.setViewportSize(size);
      await reviewed.evaluate((node) =>
        node.scrollIntoView({ block: "start" }),
      );
      await expect(message).not.toBeInViewport();
      await expect(replyShortcut).toBeInViewport();
      if (size === desktop) await response.focus();
      await expect(response).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(replyShortcut).toBeFocused();
      await expect(replyShortcut).toBeInViewport({ ratio: 1 });
      await page.keyboard.press("Enter");
      await expect(message).toBeFocused();
      await expect(message).toBeInViewport();
      await expect(save).toBeEnabled();
      await reviewed.evaluate((node) =>
        node.scrollIntoView({ block: "start" }),
      );
      const explanation = reviewed.getByText(/Week 12: Review each entry/);
      await expect(explanation).toContainText("Review the activities below");
      await explanation.evaluate((node) =>
        node.scrollIntoView({ block: "end" }),
      );
      expect(
        await explanation.evaluate((node) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          const lastLine = Array.from(range.getClientRects()).at(-1)!;
          return node.contains(
            document.elementFromPoint(
              lastLine.x + lastLine.width / 2,
              lastLine.y + lastLine.height / 2,
            ),
          );
        }),
      ).toBe(true);
      await replyShortcut.click();
      await expect(message).toBeFocused();
      await expect(message).toBeInViewport();
      await reviewed.evaluate((node) =>
        node.scrollIntoView({ block: "start" }),
      );
      await replyShortcut.focus();
      await message.evaluate((node) => node.scrollIntoView());
      await expect(replyShortcut).toBeFocused();
      await replyShortcut.click();
      await expect(message).toBeFocused();
      await expect(message).toBeInViewport();
      await expect(replyShortcut).toHaveCount(0);
      await save.focus();
      await expect(save).toBeFocused();
      expect(await uncovered(save)).toBe(true);
      await expect(save).toBeFocused();
    }
    await draft(page).getByLabel("Minutes (optional)").fill("10");
    await saveReviewedActivities(page, 1);
    await expect(reviewed).toHaveAttribute("data-continuation", "complete");
    await checkProgress(reviewed, 10);
    for (const size of [desktop, phone]) {
      await page.setViewportSize(size);
      expect(await uncovered(activityReceipts(page))).toBe(true);
    }
    await expect(
      completedRow(await openWeek(page), today.toString(), "Walk", 10),
    ).toHaveCount(1);
  },
);
