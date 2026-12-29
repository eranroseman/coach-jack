import { Temporal } from "@js-temporal/polyfill";
import { expect, test } from "vitest";
import {
  hasRange,
  missingOne,
  periodTotal,
  weekMatches,
} from "../e2e/progressReply";

const start = Temporal.PlainDate.from("2026-12-07");
const end = start.add({ days: 6 });
const today = start.add({ days: 3 });

test("missing duration counts belong to the reported measure", () => {
  for (const text of [
    "Missing durations: 1",
    "1 entry has no duration",
    "one walk was untimed",
    "One missing duration",
  ])
    expect(missingOne(text)).toBe(true);
  expect(missingOne("1 activity this week\nMissing durations: 2")).toBe(false);
});

test("weekly rows associate table units and open dates with the same week", () => {
  expect(hasRange("Dec 7th–13th", start, end)).toBe(true);
  const table = "| Week | Known minutes | Activities |\n| --- | --- | --- |\n";
  expect(
    weekMatches(
      table + "| Dec 7th–13th (so far) | 20 | 1 |",
      start,
      end,
      20,
      today,
    ),
  ).toBe(true);
  expect(
    weekMatches(table + "| Dec 7–10 | 20 | 1 |", start, end, 20, today),
  ).toBe(true);
  expect(
    weekMatches(
      table + "| Dec 7–13 | 20 | 1 |\nEarlier results so far",
      start,
      end,
      20,
      today,
    ),
  ).toBe(false);
  expect(weekMatches(table + "| Dec 7–13 | 1 | 20 |", start, end, 20)).toBe(
    false,
  );
});

test("the dated single total excludes conflicting activity figures", () => {
  expect(
    periodTotal("Dec 7th–13th: twenty known minutes.", start, end, 20),
  ).toBe(true);
  expect(
    periodTotal(
      "Dec 7–13: 65 minutes total, including a 20-minute walk.",
      start,
      end,
      20,
    ),
  ).toBe(false);
});
