import { expect, test } from "vitest";
import { weekOf } from "./calendar";
import { decodeCoachPrompt, renderCoachPrompt } from "./coachPrompt";

const encode = (text: string) => new TextEncoder().encode(text);
const valid = "{{localDate}} / {{isoWeek}}";

test("fills the local date and ISO week across a calendar-year boundary", () => {
  expect(renderCoachPrompt(valid, "2027-01-01", weekOf("2027-01-01"))).toBe(
    "2027-01-01 / 2026-W53",
  );
});

test("replaces every occurrence while preserving line endings", () => {
  const template = `${valid}\r\n${valid}\n`;
  expect(
    renderCoachPrompt(
      decodeCoachPrompt(encode(template)),
      "2027-01-01",
      "2026-W53",
    ),
  ).toBe("2027-01-01 / 2026-W53\r\n2027-01-01 / 2026-W53\n");
});

test("accepts a template at the inclusive byte limit", () => {
  const template = valid.padEnd(65_536, " ");
  expect(decodeCoachPrompt(encode(template))).toBe(template);
});

test("rejects empty, malformed, unknown and oversized templates", () => {
  for (const text of [
    "",
    "   ",
    "{{localDate}}",
    "{{isoWeek}}",
    `${valid} {{other}}`,
    `${valid} {{isoWeek`,
    `${valid} isoWeek}}`,
    `${valid} {{{isoWeek}}}`,
    `\uFEFF${valid}`,
    `${valid}\0`,
  ]) {
    expect(() => decodeCoachPrompt(encode(text))).toThrow(
      "INVALID_COACH_PROMPT",
    );
  }
  expect(() => decodeCoachPrompt(Uint8Array.of(0xff))).toThrow(
    "INVALID_COACH_PROMPT",
  );
  expect(() => decodeCoachPrompt(new Uint8Array(65_537))).toThrow(
    "INVALID_COACH_PROMPT",
  );
});
