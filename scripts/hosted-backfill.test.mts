import { expect, test } from "vitest";
import { rehearseHostedBackfill } from "./hosted-backfill.mjs";

test("rehearses dry run, apply, and replay with each pass starting at the beginning", () => {
  const pages = [
    { continueCursor: "dry-next", isDone: false, eligible: 1, inserted: 0 },
    { continueCursor: "", isDone: true, eligible: 1, inserted: 0 },
    { continueCursor: "", isDone: true, eligible: 2, inserted: 2 },
    { continueCursor: "", isDone: true, eligible: 0, inserted: 0 },
  ];
  const calls: unknown[] = [];
  const result = rehearseHostedBackfill((args) => {
    calls.push(args);
    return pages.shift();
  });
  expect(calls).toEqual([
    { dryRun: true, paginationOpts: { cursor: null, numItems: 25 } },
    { dryRun: true, paginationOpts: { cursor: "dry-next", numItems: 25 } },
    { dryRun: false, paginationOpts: { cursor: null, numItems: 25 } },
    { dryRun: false, paginationOpts: { cursor: null, numItems: 25 } },
  ]);
  expect(result).toEqual({
    dryRun: { pages: 2, eligible: 2, inserted: 0 },
    apply: { pages: 1, eligible: 2, inserted: 2 },
    replay: { pages: 1, eligible: 0, inserted: 0 },
  });
});

test("rejects a dry run or replay that writes", () => {
  const inserted = {
    continueCursor: "",
    isDone: true,
    eligible: 1,
    inserted: 1,
  };
  expect(() => rehearseHostedBackfill(() => inserted)).toThrow("dry run");
  expect(() =>
    rehearseHostedBackfill(({ dryRun }) =>
      dryRun ? { ...inserted, inserted: 0 } : inserted,
    ),
  ).toThrow("replay");
});

test("rejects an unusable continuation from the hosted adapter", () => {
  expect(() =>
    rehearseHostedBackfill(() => ({
      continueCursor: "same",
      isDone: false,
      eligible: 0,
      inserted: 0,
    })),
  ).toThrow("cursor");
});
