import { shiftWeek, weekBounds, weekOf } from "../../convex/domain/isoCalendar";
import { expect } from "@playwright/test";
import {
  createCoachingRecord,
  completedRow,
  enableCoachChat,
  expectCoachQuickLogFocus,
  openPreviousWeek,
  logFromForm,
  openWeek,
} from "../fixtures/record";
import { local as smoke, timeZone } from "./app";

smoke(
  "an invited account shares a saved activity across sessions and keeps it private",
  async ({ signInAs }) => {
    const [alice, bob] = await Promise.all([
      signInAs("alice"),
      signInAs("bob"),
    ]);
    await alice.setViewportSize({ width: 390, height: 844 });
    const zone = alice.getByLabel("Confirm your time zone");
    await zone.fill("Fictional/Invalid");
    await zone.press("Tab");
    const start = alice.getByRole("button", {
      name: "Start my coaching record",
    });
    await expect(start).toBeFocused();
    await start.press("Enter");
    await expect(zone).toHaveAttribute("aria-invalid", "true");
    await expect(zone).toBeFocused();
    await Promise.all([
      createCoachingRecord(alice, timeZone),
      createCoachingRecord(bob, timeZone),
    ]);
    const aliceSecond = await signInAs("alice");
    for (const page of [alice, aliceSecond])
      await expect(
        page.getByRole("link", { name: "Plan & progress", exact: true }),
      ).toHaveAttribute("aria-current", "page");
    const [aliceWeek, bobWeek] = await Promise.all([
      openWeek(aliceSecond),
      openWeek(bob),
    ]);
    await expect(
      aliceSecond.getByRole("heading", { name: "Completed activities" }),
    ).toBeVisible();

    const activity = "Fictional smoke walk";
    const date = await logFromForm(alice, activity, "20");
    const current = weekBounds(weekOf(date));
    await alice.getByRole("button", { name: "Reflect with Coach" }).click();
    const composer = alice.getByRole("textbox", {
      name: "Message",
      exact: true,
    });
    await expect(composer).toHaveCount(0);
    await alice.getByRole("button", { name: "Agree and open chat" }).click();
    await expect(composer).toHaveValue(
      `Help me reflect on my week from ${current.start} through ${current.end}.`,
    );
    await expect(alice.getByRole("log").getByRole("article")).toHaveCount(0);
    await expect(completedRow(aliceWeek, date, activity, 20)).toHaveCount(1);
    await expect(completedRow(bobWeek, date, activity, 20)).toHaveCount(0);
    await enableCoachChat(bob);
    const previous = weekBounds(shiftWeek(date, -1));
    const previousWeek = await openPreviousWeek(bob);
    await previousWeek
      .getByRole("button", { name: "Reflect with Coach" })
      .click();
    await expect(
      bob.getByRole("textbox", { name: "Message", exact: true }),
    ).toHaveValue(
      `Help me reflect on my week from ${previous.start} through ${previous.end}.`,
    );
    await expect(bob.getByRole("log").getByRole("article")).toHaveCount(0);
    await expectCoachQuickLogFocus(bob, new URL("/", bob.url()));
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
      uninvited.getByText(/^Signed in as uninvited-[\w-]+@example\.test\.$/),
    ).toBeVisible();
    await expect(
      uninvited.getByRole("button", { name: "Switch Google account" }),
    ).toBeEnabled();
    await expect(
      uninvited.getByRole("button", { name: "Sign out" }),
    ).toBeVisible();
    await expect(
      uninvited.getByRole("button", { name: "Start my coaching record" }),
    ).toHaveCount(0);
  },
);
