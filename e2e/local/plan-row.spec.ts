import { expect, test } from "@playwright/test";
import { plannedRow } from "../../scripts/prompt-record-cases.mts";

test("plan entries exclude the separate status list", async ({ page }) => {
  for (const [activity, minutes, status] of [
    ["Dance", 18, "unconfirmed"],
    ["Walk", 30, "upcoming"],
  ] as const) {
    await page.setContent(`
      <section aria-label="Week">
        <section aria-label="Plan">
          <ul aria-label="Planned activity statuses"><li>1 ${status}</li></ul>
          <ul><li><h4>${activity}</h4><time datetime="2026-12-21">Monday</time> · ${minutes} min</li></ul>
        </section>
      </section>`);
    const week = page.getByRole("region", { name: "Week" });
    const item = plannedRow(week, activity);
    expect(await item.count()).toBe(1);
    await expect(item.locator('time[datetime="2026-12-21"]')).toBeVisible();
    await expect(item).toContainText(`${minutes} min`);
  }
});
