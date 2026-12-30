import { expect } from "@playwright/test";
import { completedRow, logFromForm, openWeek } from "../fixtures/record";
import { local as smoke, startRecord } from "./app";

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
