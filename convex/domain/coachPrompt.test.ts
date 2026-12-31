// @vitest-environment node
import { expect, test } from "vitest";
import authoredTemplate from "../../prompts/coach-system.md?raw";
import { weekOf } from "./calendar";
import { decodeCoachPrompt, renderCoachPrompt } from "./coachPrompt";

const encode = (text: string) => new TextEncoder().encode(text);
const valid = "{{localDate}} / {{isoWeek}}";

test("fills the local date and ISO week across a calendar-year boundary", () => {
  expect(renderCoachPrompt(valid, "2027-01-01", weekOf("2027-01-01"))).toBe(
    "2027-01-01 / 2026-W53",
  );
});

test("the authored template renders with separate app and coaching sections", () => {
  expect(encode(authoredTemplate).byteLength).toBeLessThanOrEqual(65_536);
  expect(
    authoredTemplate.match(/^### Weekly check-in questions$/gm),
  ).toHaveLength(1);
  const rendered = renderCoachPrompt(
    decodeCoachPrompt(encode(authoredTemplate)),
    "2027-01-01",
    "2026-W53",
  );

  expect(rendered.match(/^## App behavior$/gm)).toHaveLength(1);
  expect(rendered.match(/^## Coaching guidance$/gm)).toHaveLength(1);
  expect(rendered).toContain("2027-01-01");
  expect(rendered).toContain("2026-W53");
  expect(rendered).not.toContain("{{localDate}}");
  expect(rendered).not.toContain("{{isoWeek}}");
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
