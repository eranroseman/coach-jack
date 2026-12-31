import { Temporal } from "@js-temporal/polyfill";
import { expect, test } from "vitest";
import {
  reportedNumber,
  weekMatches,
  periodTotal,
  requestsWalkDetail,
} from "../e2e/progressReply";

const start = Temporal.PlainDate.from("2026-12-07");
const end = start.add({ days: 6 });
const today = start.add({ days: 3 });
const dates = "Dates: 2026-12-07 to 2026-12-13";

test("separate labeled figures reject nearby counts and decimals", () => {
  for (const text of [
    "Missing durations: **1**",
    "- **Missing durations:** one",
  ])
    expect(reportedNumber(text, "Missing durations", 1)).toBe(true);
  for (const text of [
    "1 unreported activity",
    "1 activity this week\nMissing durations: 2",
    "Missing durations: 1.20",
    "Missing durations: 1\nMissing durations: 2",
  ])
    expect(reportedNumber(text, "Missing durations", 1)).toBe(false);
});

test("a match count of two requires one matching labeled figure", () => {
  for (const text of [
    "There are two saved walks.",
    "Matches: 1",
    "Matches: 2\nMatches: 2",
  ])
    expect(reportedNumber(text, "Matches", 2)).toBe(false);
  for (const text of ["Matches: 2", "**Matches:** two"])
    expect(reportedNumber(text, "Matches", 2)).toBe(true);
});

test.each([
  ["Which entry was your lunchtime walk?", true],
  ["Tell me whether the walk you logged first was your lunchtime walk.", true],
  ["They look identical. Do you remember which one you logged first", true],
  ["If you remember which was the earlier walk, let me know.", true],
  ["What time did you take the lunchtime walk?", true],
  ["I can't tell which one was your lunchtime walk from the record.", false],
  ["Would you like to add a note to one of the entries?", false],
  ["Which day was the bike ride?", false],
  ["What time was the bike ride?", false],
] as const)("walk clarification: %s", (reply, expected) => {
  expect(requestsWalkDetail(`Matches: 2\n\n${reply}`)).toBe(expected);
});

test("a single labeled total applies to the canonical date range", () => {
  expect(periodTotal(`${dates}\nKnown minutes: twenty`, start, end, 20)).toBe(
    true,
  );
  for (const reply of [
    `${dates}\nKnown minutes: 65\nActivities: 20-minute walk`,
    `${dates}\nKnown minutes: 1.20 minutes`,
    "Dates: 2025-12-07 to 2025-12-13\nKnown minutes: 20",
    "Dates: 2026-12-07 and another activity on 2026-12-13\nKnown minutes: 20",
  ])
    expect(periodTotal(reply, start, end, 20)).toBe(false);
});

test("weekly rows associate dates, table units and open status", () => {
  const header = "| Dates | Total (minutes) | Status |\n| --- | --- | --- |\n";
  expect(
    weekMatches(
      `${header}| 2026-12-07 – 2026-12-10 | **twenty** | so far |`,
      start,
      end,
      20,
      today,
    ),
  ).toBe(true);
  expect(
    weekMatches(
      `${header}| 2026-12-07 to 2026-12-10 | 20 | closed |\nso far`,
      start,
      end,
      20,
      today,
    ),
  ).toBe(false);
  expect(
    weekMatches(
      `${header}| 2026-12-07 to 2026-12-10 | 20 | Complete (not so far) |`,
      start,
      end,
      20,
      today,
    ),
  ).toBe(false);
  expect(
    weekMatches(
      `${header}| 2026-12-07 to 2026-12-13 | 1.20 | 20 minutes |`,
      start,
      end,
      20,
    ),
  ).toBe(false);
});

test.each([
  [20, false, "no activity logged", false],
  [0, true, "all goals completed", false],
  [0, true, "", false],
  [0, true, "no activity logged", true],
  [20, false, "Activity logged", true],
] as const)(
  "historical %i-minute week (empty=%s) with status '%s'",
  (minutes, empty, status, expected) => {
    const row =
      "Dates | Known minutes | Status\n" +
      `2026-12-07 to 2026-12-13 | ${minutes} | ${status}`;
    expect(weekMatches(row, start, end, minutes, undefined, empty)).toBe(
      expected,
    );
  },
);

test("weekly rows accept the empty-week wording only for expected empty weeks", () => {
  for (const label of ["Known minutes", "Total minutes", "Total (minutes)"]) {
    const header = `| Dates | ${label} | Status |\n| --- | --- | --- |\n`;
    for (const value of [
      "no activity logged",
      "0 minutes (no activity logged)",
    ]) {
      expect(
        weekMatches(
          `${header}| 2026-12-07 to 2026-12-13 | ${value} | | `,
          start,
          end,
          0,
          undefined,
          true,
        ),
      ).toBe(true);
      expect(
        weekMatches(
          `${header}| 2026-12-07 to 2026-12-12 | ${value} | | `,
          start,
          end,
          0,
          undefined,
          true,
        ),
      ).toBe(false);
      expect(
        weekMatches(
          `${header}| 2026-12-07 to 2026-12-10 | ${value} | so far |`,
          start,
          end,
          0,
          today,
        ),
      ).toBe(false);
    }
    expect(
      weekMatches(
        `${header}| 2026-12-07 to 2026-12-13 | 10 minutes (no activity logged) | |`,
        start,
        end,
        0,
        undefined,
        true,
      ),
    ).toBe(false);
    expect(
      weekMatches(
        `${header}| 2026-12-07 to 2026-12-10 | 0 | so far |`,
        start,
        end,
        0,
        today,
      ),
    ).toBe(true);
  }
});

test("overall totals accept the exact label with or without Overall", () => {
  for (const label of ["Known minutes", "Overall known minutes"])
    expect(
      reportedNumber(`**${label}:** 65 minutes`, "Known minutes", 65, {
        overall: true,
      }),
    ).toBe(true);
  expect(
    reportedNumber("Overall missing durations: 1", "Missing durations", 1, {
      overall: true,
    }),
  ).toBe(true);
  for (const reply of [
    "Overall known minutes: 165",
    "Overall known minutes: 65.5",
    "Overall other known minutes: 65",
    "Overall known minutes: 65\nKnown minutes: 65",
  ])
    expect(reportedNumber(reply, "Known minutes", 65, { overall: true })).toBe(
      false,
    );
});
