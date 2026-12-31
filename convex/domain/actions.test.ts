import { expect, test } from "vitest";
import { assessCriteria } from "./outcomes";

test("strength needs reported work, not a clock", () => {
  const strength = { kind: "strength", sets: 2, reps: 10 } as const;
  expect(assessCriteria(strength, { repsBySet: [10, 10] })).toBe("fulfilled");
  expect(assessCriteria(strength, { repsBySet: [10] })).toBe("partial");
  expect(assessCriteria(strength, { repsBySet: [20, 0] })).toBe("partial");
  expect(assessCriteria(strength, { repsBySet: [10, null] })).toBe("unknown");
  expect(assessCriteria(strength, { minutes: 20 })).toBe("unknown");
  expect(assessCriteria(strength, { repsBySet: [10, 10, null] })).toBe(
    "fulfilled",
  );
  expect(assessCriteria(strength, { repsBySet: [0, null] })).toBe("partial");
});

test("duration and occurrence use their own reports", () => {
  const timed = { kind: "minutes", minutes: 20 } as const;
  expect(assessCriteria(timed, { minutes: null })).toBe("unknown");
  expect(assessCriteria(timed, { repsBySet: [20] })).toBe("unknown");
  expect(assessCriteria({ kind: "done" }, {})).toBe("fulfilled");
});

test("criteria reject invalid thresholds and reported repetitions", () => {
  expect(() => assessCriteria({ kind: "minutes", minutes: 0 }, {})).toThrow(
    "INVALID_CRITERIA",
  );
  expect(() =>
    assessCriteria({ kind: "strength", sets: 1.5, reps: 10 }, {}),
  ).toThrow("INVALID_CRITERIA");
  expect(() =>
    assessCriteria({ kind: "strength", sets: 2, reps: 0 }, {}),
  ).toThrow("INVALID_CRITERIA");
  expect(() =>
    assessCriteria(
      { kind: "strength", sets: 2, reps: 10 },
      { repsBySet: [-1] },
    ),
  ).toThrow("INVALID_REPORTED_REPS");
});
