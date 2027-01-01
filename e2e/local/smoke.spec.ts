import { expect } from "@playwright/test";
import {
  createCoachingRecord,
  completedRow,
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
    await alice.getByRole("link", { name: "Coach", exact: true }).click();
    await expect(
      alice.getByRole("button", { name: "Agree and open chat" }),
    ).toBeVisible();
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
