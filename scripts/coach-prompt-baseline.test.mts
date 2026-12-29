// @vitest-environment node

import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { instructions } from "../convex/coach";
import { weekOf } from "../convex/domain/calendar";
import {
  decodeCoachPrompt,
  renderCoachPrompt,
} from "../convex/domain/coachPrompt";

const failureRule =
  "If a tool returns error OPERATION_UNAVAILABLE, say that operation could not be completed and never claim success for it. Preserve any earlier successful receipts. When retrying a failed read after a successful save, retry only the read.";

test("the committed template renders the legacy baseline and tool failure rule", async () => {
  const bytes = await readFile(
    new URL("../prompts/coach-system.md", import.meta.url),
  );
  const candidate = renderCoachPrompt(
    decodeCoachPrompt(bytes),
    "2027-01-01",
    weekOf("2027-01-01"),
  );
  expect(
    candidate === `${instructions("2027-01-01")}\n\n${failureRule}\n`,
  ).toBe(true);
});
