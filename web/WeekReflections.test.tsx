// @vitest-environment happy-dom
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import type { ReflectionView } from "../convex/reflections";
import { WeekReflections } from "./WeekReflections";

const { useMutation, usePaginatedQuery } = vi.hoisted(() => ({
  useMutation: vi.fn(),
  usePaginatedQuery: vi.fn(),
}));
vi.mock("convex/react", () => ({ useMutation, usePaginatedQuery }));

const recordId = "record" as Id<"records">;
const reflectionId = "first" as Id<"reflections">;
const first: ReflectionView = {
  id: reflectionId,
  date: "2026-12-23",
  text: "The walk felt easier.",
  version: 1,
  editable: true,
  activityLabel: "Entry #1",
};
const second: ReflectionView = {
  id: "second" as Id<"reflections">,
  date: "2026-12-22",
  text: "<strong>Ready to try again.</strong>",
  version: 1,
  editable: false,
};

const correct = vi.fn();
const remove = vi.fn();
const loadMore = vi.fn();
let results = [first, second];
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let previousActEnvironment: unknown;

beforeEach(() => {
  previousActEnvironment = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetAllMocks();
  correct.mockResolvedValue({ reflectionId, version: 2 });
  remove.mockResolvedValue({ reflectionId, status: "removed" });
  useMutation.mockImplementation((operation) =>
    getFunctionName(operation) === "reflections:correct" ? correct : remove,
  );
  results = [first, second];
  usePaginatedQuery.mockImplementation(() => ({
    results,
    status: "CanLoadMore",
    loadMore,
  }));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousActEnvironment);
});

function render() {
  return act(async () =>
    root.render(<WeekReflections recordId={recordId} week="2026-W52" active />),
  );
}

function button(name: string) {
  return [...container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent === name,
  )!;
}

test("editing a self-reflection keeps its ID and version", async () => {
  await render();
  expect(
    [...container.querySelectorAll("time")].map((date) => date.dateTime),
  ).toEqual([first.date, second.date]);
  expect(container.textContent).toContain("Entry #1");
  expect(container.textContent).toContain(second.text);
  expect(container.querySelector("strong")).toBeNull();
  expect(container.textContent).toContain("Saving self-reflection…");
  expect(container.querySelectorAll("li button")).toHaveLength(2);

  await act(async () => button("Edit").click());
  const textarea = container.querySelector("textarea")!;
  expect(textarea.labels?.[0]?.textContent).toBe("Self-reflection");
  expect(document.activeElement).toBe(textarea);
  expect(textarea.value).toBe(first.text);
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!.call(textarea, "Felt better with company.");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Save changes").click());
  expect(correct).toHaveBeenCalledWith({
    recordId,
    reflectionId,
    expectedVersion: 1,
    text: "Felt better with company.",
  });
  expect(document.activeElement).toBe(button("Edit"));
});

test("removal requires a fresh confirmation of the visible version", async () => {
  await render();
  await act(async () => button("Remove").click());
  expect(document.activeElement).toBe(button("Cancel"));
  expect(container.textContent).toContain(first.text);
  await act(async () => button("Cancel").click());
  expect(remove).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(button("Remove"));

  await act(async () => button("Remove").click());
  const outdated = button("Remove self-reflection");
  results = [{ ...first, text: "A newer reflection.", version: 2 }, second];
  await render();
  expect(container.contains(outdated)).toBe(false);
  outdated.click();
  expect(remove).not.toHaveBeenCalled();

  await act(async () => button("Remove").click());
  expect(container.textContent).toContain("A newer reflection.");
  await act(async () => button("Remove self-reflection").click());
  expect(remove).toHaveBeenCalledWith({
    recordId,
    reflectionId,
    expectedVersion: 2,
  });
});

test("a stale mutation asks for a fresh review and guards duplicate submissions", async () => {
  let reject!: (error: Error) => void;
  remove.mockReturnValueOnce(
    new Promise((_, fail) => {
      reject = fail;
    }),
  );
  await render();
  await act(async () => button("Remove").click());
  await act(async () => {
    button("Remove self-reflection").click();
    button("Remove self-reflection").click();
  });
  expect(remove).toHaveBeenCalledTimes(1);
  await act(async () => reject(new ConvexError("STALE_REFLECTION")));
  expect(container.querySelector("[role=alert]")?.textContent).toBe(
    "This self-reflection changed. Open it again to review the latest text.",
  );
  expect(button("Remove").disabled).toBe(false);
});
