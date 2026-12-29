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

function render(active = true) {
  return act(async () =>
    root.render(
      <WeekReflections recordId={recordId} week="2026-W52" active={active} />,
    ),
  );
}

function button(name: string, index = 0) {
  return [...container.querySelectorAll("button")].filter(
    (candidate) => candidate.textContent === name,
  )[index]!;
}

function fill(text: string) {
  const textarea = container.querySelector("textarea")!;
  return act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set?.call(textarea, text);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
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
  await fill("Felt better with company.");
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

test("row changes and a subscription reset preserve drafts, including a stale edit", async () => {
  results = [first, { ...second, date: first.date, editable: true }];
  await render();
  expect(button("Edit").getAttribute("aria-label")).toMatch(
    /^Edit self-reflection 1,/,
  );
  expect(button("Edit", 1).getAttribute("aria-label")).toMatch(
    /^Edit self-reflection 2,/,
  );
  await act(async () => button("Edit", 1).click());
  await fill("Fictional draft from the second page.");
  await act(async () => button("Edit").click());
  expect(container.querySelector("textarea")?.value).toBe(first.text);
  await act(async () => button("Edit", 1).click());
  expect(container.querySelector("textarea")?.value).toBe(
    "Fictional draft from the second page.",
  );
  await render(false);
  results = [first];
  await render();
  expect(container.querySelector("[role=alert]")).toBeNull();
  expect(container.textContent).toContain("Show more self-reflections to find");
  results = [
    first,
    {
      ...second,
      date: first.date,
      editable: true,
      version: 2,
      text: "Latest saved text.",
    },
  ];
  await render();
  await act(async () => button("Edit", 1).click());
  expect(container.querySelector("textarea")?.value).toBe(
    "Fictional draft from the second page.",
  );
  expect(container.textContent).toContain("Latest saved text.");
  expect(
    container.querySelector("textarea")?.getAttribute("aria-describedby"),
  ).toBeTruthy();
  await act(async () => button("Save changes").click());
  expect(correct).toHaveBeenCalledWith({
    recordId,
    reflectionId: second.id,
    expectedVersion: 2,
    text: "Fictional draft from the second page.",
  });
});

test("failed reflection writes keep the action focused and keep the draft", async () => {
  let reject!: (error: Error) => void;
  correct.mockReturnValueOnce(
    new Promise((_, fail) => {
      reject = fail;
    }),
  );
  await render();
  await act(async () => button("Edit").click());
  await fill("Fictional edit.");
  const save = button("Save changes");
  await act(async () => {
    save.focus();
    save.click();
  });
  expect(save.getAttribute("aria-disabled")).toBe("true");
  expect(save.disabled).toBe(false);
  expect(document.activeElement).toBe(save);
  expect(container.querySelector("[role=status]")?.textContent).toBe(
    "Saving self-reflection…",
  );
  await act(async () => reject(new Error("Fixture save failed")));
  expect(document.activeElement).toBe(save);
  expect(container.querySelector("textarea")?.value).toBe("Fictional edit.");
  expect(container.querySelector("[role=alert]")?.textContent).toContain(
    "Please try again.",
  );
});

test("a reactive removal keeps focus until the mutation completes", async () => {
  let complete!: () => void;
  remove.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      complete = resolve;
    }),
  );
  const another = { ...second, date: first.date, editable: true };
  results = [first, another];
  await render();
  await act(async () => button("Remove").click());
  const confirm = button("Remove self-reflection");
  await act(async () => {
    confirm.focus();
    confirm.click();
  });
  results = [another];
  await render();
  expect(document.activeElement).toBe(confirm);
  expect(confirm.closest("li")).toBe(container.querySelector("li"));
  await act(async () => complete());
  expect(document.activeElement?.textContent).toBe("Self-reflection removed");
  expect(container.contains(confirm)).toBe(false);
});

test("reaching the final page hands keyboard focus to the newly loaded reflection", async () => {
  results = [first];
  await render();
  const more = button("Show more self-reflections");
  await act(async () => {
    more.focus();
    more.click();
    more.click();
  });
  expect(loadMore).toHaveBeenCalledTimes(1);
  usePaginatedQuery.mockReturnValue({
    results,
    status: "LoadingMore",
    loadMore,
  });
  await render();
  expect(document.activeElement).toBe(more);
  expect(more.getAttribute("aria-disabled")).toBe("true");
  usePaginatedQuery.mockReturnValue({
    results: [first, second],
    status: "Exhausted",
    loadMore,
  });
  await render();
  expect(container.contains(more)).toBe(false);
  expect(document.activeElement?.tagName).toBe("LI");
  expect(document.activeElement?.textContent).toContain(second.text);
});
