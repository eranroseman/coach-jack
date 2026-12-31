import { expect, test } from "vitest";
import { additionalCount } from "./weeklyCounts";

test("weekly counts only expand unambiguous new occasions", () => {
  expect(
    (["total", "additional", "ambiguous"] as const).map((mode) =>
      additionalCount(1, 2, mode),
    ),
  ).toEqual([1, 2, "clarify"]);
  expect(additionalCount(0, 2, "ambiguous")).toBe(2);
  expect(additionalCount(2, 1, "total")).toBe("clarify");
  expect(additionalCount(2, 2, "total")).toBe(0);
});
