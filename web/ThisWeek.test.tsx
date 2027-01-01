// @vitest-environment happy-dom
import type { UsePaginatedQueryResult } from "convex/react";
import { act } from "react";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, test, vi } from "vitest";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import type { CompletedActivity, WeekOverview } from "../convex/weekly";
import { PlanEditor } from "./PlanEditor";
import { RoutineEditor } from "./RoutineEditor";
import { ThisWeek, WeekDetails } from "./ThisWeek";

const { query, mockQuery, useMutation, usePaginatedQuery } = vi.hoisted(() => ({
  query: vi.fn(),
  mockQuery: vi.fn(),
  useMutation: vi.fn(),
  usePaginatedQuery:
    vi.fn<
      (
        operation: Parameters<typeof getFunctionName>[0],
        args: "skip" | { week: string },
      ) => { results: unknown[]; status: string; loadMore: (n: number) => void }
    >(),
}));
vi.mock("convex/react", () => ({
  useConvex: () => ({ query }),
  useQuery: (op: Parameters<typeof getFunctionName>[0], args: unknown) =>
    getFunctionName(op) === "goals:list"
      ? args === "skip"
        ? undefined
        : goalList
      : mockQuery(op, args),
  useMutation,
  usePaginatedQuery,
}));

const emptyPage: UsePaginatedQueryResult<never> = {
  results: [],
  status: "Exhausted",
  isLoading: false,
  loadMore: vi.fn(),
};

let goalList: { goals: { id: string; words: string; status: string }[] };
beforeEach(() => {
  goalList = { goals: [] };
  query
    .mockReset()
    .mockResolvedValue({ expectedVersion: 1, revision: 12, affected: [] });
  usePaginatedQuery.mockReset().mockReturnValue(emptyPage);
});

const empty: WeekOverview = {
  revision: 0,
  completedCount: 0,
  undatedCount: 0,
  excludedUndatedCount: 0,
  recorded: false,
  hasPlan: false,
  week: "2026-W51",
  start: "2026-12-14",
  end: "2026-12-20",
  open: true,
  planned: [],
  rescheduled: [],
  counts: { fulfilled: 0, partial: 0, skipped: 0, unknown: 0 },
  totalActivities: 0,
  knownMinutes: 0,
  missingDurations: 0,
  activeDays: 0,
};
const recordId = "record" as Id<"records">;

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

test("an empty week shows its empty state", () => {
  const html = renderToStaticMarkup(
    <WeekDetails summary={empty} activityPage={emptyPage} />,
  );
  expect(html).toContain("No activity logged");
});

test("activity pages preserve the complete totals and the final page retains keyboard position", async () => {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const loadMore = vi.fn();
  const summary = {
    ...empty,
    totalActivities: 2,
    activeDays: 1,
    knownMinutes: 40,
  };
  const activities: CompletedActivity[] = ["Walk", "Dance"].map((type) => ({
    id: type as Id<"activities">,
    entryLabel: type,
    pillar: "movement",
    week: empty.week,
    type,
    date: empty.start,
    minutes: 20,
    version: 1,
  }));
  const render = (activityPage: UsePaginatedQueryResult<CompletedActivity>) =>
    act(async () =>
      root.render(
        <WeekDetails summary={summary} activityPage={activityPage} />,
      ),
    );
  const section = () =>
    container.querySelector('section[aria-labelledby="week-completed"]')!;

  expect(
    renderToStaticMarkup(
      <WeekDetails
        summary={empty}
        activityPage={{ ...emptyPage, results: activities.slice(0, 1) }}
      />,
    ),
  ).not.toContain("No activity logged");

  try {
    await render({
      results: activities.slice(0, 1),
      status: "CanLoadMore",
      isLoading: false,
      loadMore,
    });
    expect(section().textContent).toContain("40 minutes logged");
    expect(section().textContent).toContain("2 activities across 1 day");
    expect(section().querySelectorAll("li")).toHaveLength(1);
    const button = section().querySelector("button")!;
    button.focus();
    await act(async () => button.click());
    expect(loadMore).toHaveBeenCalledOnce();
    expect(loadMore).toHaveBeenCalledWith(20);
    await render({
      results: activities.slice(0, 1),
      status: "LoadingMore",
      isLoading: true,
      loadMore,
    });
    expect(document.activeElement).toBe(button);
    await render({
      results: activities,
      status: "Exhausted",
      isLoading: false,
      loadMore,
    });
    const rows = section().querySelectorAll("li");
    expect(rows).toHaveLength(2);
    expect(document.activeElement).toBe(rows[1]);
    expect(section().textContent).toContain("40 minutes logged");
    expect(section().textContent).toContain("2 activities across 1 day");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
});

test("the Coach planning action follows the selected week's plan", async () => {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-22T12:00Z"));
  const container = document.createElement("div");
  const root = createRoot(container);
  const onCoachDraft = vi.fn();
  mockQuery.mockImplementation((_, { week }) =>
    week === empty.week
      ? {
          ...empty,
          open: false,
          planned: [
            {
              id: "walk" as Id<"plannedActivities">,
              type: "Walk",
              date: empty.start,
              pillar: "movement",
              goalIds: [],
              times: 1,
              fulfilledCount: 0,
              schedule: "",
              criteria: { kind: "minutes", minutes: 20, intensity: "easy" },
              outcome: { status: "unknown", reason: "no_link" },
            },
          ],
          counts: { ...empty.counts, unknown: 1 },
        }
      : { ...empty, week, start: "2026-12-21", end: "2026-12-27" },
  );
  const button = (name: string) =>
    [...container.querySelectorAll("button")].find(
      (button) =>
        (button.getAttribute("aria-label") ?? button.textContent) === name,
    );

  try {
    await act(async () =>
      root.render(
        <ThisWeek
          recordId={recordId}
          timeZone="UTC"
          onCoachDraft={onCoachDraft}
        />,
      ),
    );
    expect(button("Review plan with Coach")).toBeUndefined();
    button("Start a plan with Coach")!.click();
    expect(onCoachDraft).toHaveBeenLastCalledWith(
      "Help me plan my activities for this week.",
    );
    await act(async () => button("Previous week")!.click());
    expect(button("Start a plan with Coach")).toBeUndefined();
    button("Review plan with Coach")!.click();
    expect(onCoachDraft).toHaveBeenLastCalledWith(
      "Help me review my activity plan for the week starting 2026-12-14.",
    );
    expect(onCoachDraft).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
});

test("the admitted view refreshes at local midnight and after returning to the tab", async () => {
  const previousActEnvironment = Reflect.get(
    globalThis,
    "IS_REACT_ACT_ENVIRONMENT",
  );
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-21T05:59:59Z"));
  const root = createRoot(document.createElement("div"));
  mockQuery.mockReturnValue(empty);

  try {
    await act(async () =>
      root.render(<ThisWeek recordId={recordId} timeZone="America/Chicago" />),
    );
    expect(mockQuery).toHaveBeenLastCalledWith(api.weekly.overview, {
      recordId,
      week: "2026-W51",
      asOf: "2026-12-20",
    });

    await act(async () => vi.advanceTimersByTime(1000));
    expect(mockQuery).toHaveBeenLastCalledWith(api.weekly.overview, {
      recordId,
      week: "2026-W52",
      asOf: "2026-12-21",
    });

    vi.setSystemTime(new Date("2026-12-22T06:05:00Z"));
    await act(async () =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    expect(mockQuery).toHaveBeenLastCalledWith(api.weekly.overview, {
      recordId,
      week: "2026-W52",
      asOf: "2026-12-22",
    });
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousActEnvironment);
  }
});

test("a direct log started in a historical week keeps its activity in that week", async () => {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-22T12:00Z"));
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const save = vi.fn().mockResolvedValue({ status: "saved" });
  const confirm = vi.fn().mockReturnValue(false);
  vi.stubGlobal("confirm", confirm);
  mockQuery.mockReturnValue(empty);
  useMutation.mockReturnValue(save);
  const click = (name: string) =>
    act(async () =>
      [...container.querySelectorAll("button")]
        .find(
          (button) =>
            (button.getAttribute("aria-label") ?? button.textContent) === name,
        )!
        .click(),
    );
  const input = (name: string) =>
    container.querySelector<HTMLInputElement>(
      `#week-activity-log input[name="${name}"]`,
    )!;

  try {
    await act(async () =>
      root.render(<ThisWeek recordId={recordId} timeZone="UTC" />),
    );
    expect(input("date").min).toBe("");
    await click("Previous week");
    await click("Log activity");
    const date = input("date");
    expect(date.value).toBe("2026-12-20");
    expect(date.min).toBe("2026-12-14");
    expect(date.max).toBe("2026-12-20");
    await act(async () => {
      const type = input("type");
      type.value = "Walk";
      type.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("Current week");
    expect(confirm).toHaveBeenCalledOnce();
    expect(input("type").value).toBe("Walk");
    await act(async () => {
      date.value = "2026-12-22";
      date.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("Save activity");
    expect(save).not.toHaveBeenCalled();
    await act(async () => {
      date.value = "2026-12-20";
      date.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("Save activity");
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        activity: expect.objectContaining({ date: "2026-12-20", type: "Walk" }),
      }),
    );
    expect(
      container
        .querySelector('#week-activity-log [role="status"] time')
        ?.getAttribute("datetime"),
    ).toBe("2026-12-20");
    await click("Current week");
    expect(confirm).toHaveBeenCalledOnce();
    expect(input("date").value).toBe("2026-12-22");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
});

test("a direct log keeps its shown date and retry through the start of a new week", async () => {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-20T23:59:59Z"));
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const save = vi
    .fn()
    .mockRejectedValueOnce(new Error("Lost response"))
    .mockResolvedValueOnce({ status: "saved" });
  mockQuery.mockReturnValue(empty);
  useMutation.mockReturnValue(save);
  try {
    await act(async () =>
      root.render(<ThisWeek recordId={recordId} timeZone="UTC" />),
    );
    const date = container.querySelector<HTMLInputElement>('[name="date"]')!;
    const type = container.querySelector<HTMLInputElement>('[name="type"]')!;
    const submit = container.querySelector<HTMLButtonElement>(
      'button[type="submit"]',
    )!;
    await act(async () => {
      type.value = "Walk";
      type.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(date.value).toBe("2026-12-20");
    await act(async () => vi.advanceTimersByTime(1000));
    expect(date.value).toBe("2026-12-20");
    expect(mockQuery).toHaveBeenLastCalledWith(api.weekly.overview, {
      recordId,
      week: "2026-W51",
      asOf: "2026-12-21",
    });
    await act(async () => submit.click());
    await act(async () => submit.click());
    expect(save.mock.calls[1][0]).toEqual(save.mock.calls[0][0]);
    expect(save.mock.calls[1][0].activity.date).toBe("2026-12-20");
    expect(
      container
        .querySelector('#week-activity-log [role="status"] time')
        ?.getAttribute("datetime"),
    ).toBe("2026-12-20");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
});

test("a completed activity opens prefilled editing and can be removed only after confirmation", async () => {
  const previousActEnvironment = Reflect.get(
    globalThis,
    "IS_REACT_ACT_ENVIRONMENT",
  );
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const activityId = "walk" as Id<"activities">;
  const activity = {
    type: "Walk",
    date: "2026-12-20",
    minutes: 15,
    start: "after lunch",
    intensity: "easy",
    notes: "Park",
  };
  const correct = vi.fn().mockResolvedValue({ activityId, version: 4 });
  const remove = vi.fn().mockResolvedValue({ activityId, status: "removed" });
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
  vi.stubGlobal("confirm", confirm);
  mockQuery.mockImplementation((operation) =>
    getFunctionName(operation) === "activities:matches"
      ? [{ id: "two", type: "Walk", label: "Walk · 2026-W51 · 30 min" }]
      : { ...empty, totalActivities: 1 },
  );
  usePaginatedQuery.mockImplementation((operation) =>
    getFunctionName(operation) === "weekly:listActivities"
      ? {
          ...emptyPage,
          results: [
            { id: activityId, entryLabel: "Entry #1", version: 3, ...activity },
          ],
        }
      : emptyPage,
  );
  useMutation.mockImplementation((operation) =>
    getFunctionName(operation) === "activities:correct" ? correct : remove,
  );
  const button = (name: string) =>
    Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent === name,
    )!;
  const input = (name: string) =>
    container.querySelector<HTMLInputElement>(
      `.edit-activity input[name="${name}"]`,
    )!;
  query.mockResolvedValue({
    expectedVersion: 3,
    revision: 12,
    affected: [
      { id: "one", type: "Walk", label: "Walk · 2026-12-18 · 10 min" },
      { id: "two", type: "Walk", label: "Walk · 2026-W51 · 30 min" },
    ],
  });
  const expected = { recordId, activityId, expectedVersion: 3 };

  try {
    await act(async () =>
      root.render(<ThisWeek recordId={recordId} timeZone="America/Chicago" />),
    );
    expect(container.textContent).toContain("after lunch");
    await act(async () => button("Log activity").click());
    expect(document.activeElement).toBe(
      container.querySelector('#week-activity-log input[name="type"]'),
    );
    await act(async () => button("Close form").click());
    expect(document.activeElement).toBe(button("Log activity"));
    await act(async () => button("Edit").click());
    expect(document.activeElement).toBe(input("type"));
    expect(input("type").closest("li")).toBe(button("Edit").closest("li"));
    await act(async () => button("Cancel").click());
    expect(document.activeElement).toBe(button("Edit"));
    await act(async () => button("Edit").click());
    expect(input("type").value).toBe("Walk");
    expect(input("intensity").value).toBe("easy");
    expect(container.textContent).toContain("Walk · 2026-W51 · 30 min");
    input("minutes").value = "18";
    await act(async () => button("Save changes").click());
    expect(correct).toHaveBeenCalledWith({
      ...expected,
      activity: { ...activity, pillar: "movement", minutes: 18 },
    });
    expect(container.textContent).toContain("Activity updated");

    await act(async () => button("Remove").click());
    expect(remove).not.toHaveBeenCalled();
    remove.mockRejectedValueOnce(new ConvexError("STALE_PREVIEW"));
    await act(async () => button("Remove").click());
    expect(container.textContent).toContain(
      "Review the affected commitments again",
    );
    query.mockResolvedValueOnce({
      expectedVersion: 3,
      revision: 13,
      affected: [],
    });
    button("Remove").focus();
    await act(async () => button("Remove").click());
    expect(confirm).toHaveBeenCalledWith(
      expect.stringContaining(
        "Walk · 2026-12-18 · 10 min\n• Walk · 2026-W51 · 30 min",
      ),
    );
    expect(remove).toHaveBeenLastCalledWith({ ...expected, revision: 13 });
    expect(document.activeElement?.textContent).toBe("Activity removed");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousActEnvironment);
  }
});

test("a pending edit or removal protects the open activity draft", async () => {
  const previousActEnvironment = Reflect.get(
    globalThis,
    "IS_REACT_ACT_ENVIRONMENT",
  );
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const settings = document.body.appendChild(document.createElement("a"));
  settings.href = "#settings";
  settings.textContent = "Settings";
  const root = createRoot(container);
  const walk = {
    id: "walk" as Id<"activities">,
    type: "Walk",
    date: "2026-12-19",
    minutes: 15,
    version: 1,
  };
  const dance = {
    id: "dance" as Id<"activities">,
    type: "Dance",
    date: "2026-12-20",
    minutes: 20,
    version: 1,
  };
  const correction = deferred();
  const removal = deferred();
  const correct = vi
    .fn()
    .mockReturnValueOnce(correction.promise)
    .mockResolvedValue(undefined);
  const remove = vi.fn().mockReturnValue(removal.promise);
  vi.stubGlobal("confirm", () => true);
  mockQuery.mockReturnValue({ ...empty, totalActivities: 2 });
  usePaginatedQuery.mockImplementation((operation) =>
    getFunctionName(operation) === "weekly:listActivities"
      ? { ...emptyPage, results: [walk, dance] }
      : emptyPage,
  );
  useMutation.mockImplementation((operation) =>
    getFunctionName(operation) === "activities:correct" ? correct : remove,
  );
  const rowButtons = (name: string) =>
    Array.from(container.querySelectorAll("li button")).filter(
      (button) => button.textContent === name,
    ) as HTMLButtonElement[];
  const input = (name: string) =>
    container.querySelector<HTMLInputElement>(
      `.edit-activity input[name="${name}"]`,
    )!;
  const submit = () =>
    container.querySelector<HTMLButtonElement>(
      '.edit-activity button[type="submit"]',
    )!;

  try {
    await act(async () =>
      root.render(<ThisWeek recordId={recordId} timeZone="America/Chicago" />),
    );
    const [editWalk, editDance] = rowButtons("Edit");
    const [removeWalk] = rowButtons("Remove");
    await act(async () => editWalk.click());
    await act(async () => submit().click());
    expect(editDance.disabled).toBe(true);
    expect(removeWalk.disabled).toBe(true);
    await act(async () => editDance.click());
    expect(input("type").value).toBe("Walk");
    settings.focus();
    await act(async () => correction.resolve());
    expect(document.activeElement).toBe(settings);
    expect(editDance.disabled).toBe(false);

    await act(async () => editDance.click());
    input("minutes").value = "25";
    removeWalk.focus();
    await act(async () => removeWalk.click());
    expect(input("type").closest("fieldset")?.disabled).toBe(true);
    expect(submit().getAttribute("aria-disabled")).toBe("true");
    await act(async () => submit().click());
    expect(correct).toHaveBeenCalledTimes(1);
    settings.focus();
    await act(async () => removal.resolve());
    expect(document.activeElement).toBe(settings);
    expect(input("type").value).toBe("Dance");
    expect(input("minutes").value).toBe("25");
    expect(input("type").closest("fieldset")?.disabled).toBe(false);
    expect(submit().hasAttribute("aria-disabled")).toBe(false);
    submit().focus();
    await act(async () => submit().click());
    expect(document.activeElement?.textContent).toBe("Activity updated");
    expect(correct).toHaveBeenLastCalledWith(
      expect.objectContaining({
        activityId: dance.id,
        activity: expect.objectContaining({ minutes: 25 }),
      }),
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    settings.remove();
    vi.unstubAllGlobals();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousActEnvironment);
  }
});

test("a stale draft keeps its version until the person reopens the latest entry", async () => {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const original = {
    id: "walk",
    entryLabel: "Entry #5",
    version: 1,
    type: "Walk",
    minutes: 10,
    date: "2026-12-18",
  };
  const latest = {
    ...original,
    version: 2,
    minutes: 25,
    date: "2026-12-19",
    notes: "New note",
  };
  const correct = vi
    .fn()
    .mockRejectedValueOnce(new ConvexError("STALE_ACTIVITY"))
    .mockResolvedValue(undefined);
  useMutation.mockReturnValue(correct);
  const render = (activity: typeof original, active = true) =>
    act(async () => {
      mockQuery.mockReturnValue(
        active ? { ...empty, totalActivities: 1 } : undefined,
      );
      usePaginatedQuery.mockImplementation((operation, args) =>
        getFunctionName(operation) === "weekly:listActivities" &&
        args !== "skip"
          ? { ...emptyPage, results: [activity] }
          : emptyPage,
      );
      root.render(
        <ThisWeek
          recordId={recordId}
          timeZone="America/Chicago"
          active={active}
        />,
      );
    });
  const click = (name: string) =>
    act(async () =>
      [...container.querySelectorAll("button")]
        .find((button) => button.textContent === name)!
        .click(),
    );
  const input = (name: string) =>
    container.querySelector<HTMLInputElement>(
      `.edit-activity [name="${name}"]`,
    )!;
  try {
    await render(original);
    await click("Edit");
    input("minutes").value = "12";
    mockQuery.mockClear();
    await render(latest, false);
    expect(mockQuery).toHaveBeenCalledWith(api.weekly.overview, "skip");
    expect(input("minutes").value).toBe("12");
    await render(latest);
    expect(input("minutes").value).toBe("12");
    await click("Save changes");
    expect(correct.mock.calls[0][0].expectedVersion).toBe(1);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "changed",
    );
    await click("Reopen latest version");
    expect(input("date").value).toBe(latest.date);
    expect(input("minutes").value).toBe("25");
    expect(input("notes").value).toBe(latest.notes);
    input("minutes").value = "28";
    await click("Save changes");
    expect(correct.mock.calls[1][0]).toMatchObject({
      expectedVersion: 2,
      activity: { date: latest.date, notes: latest.notes, minutes: 28 },
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
});

test("Monday lets the person edit and remove Sunday's entry and return to this week", async () => {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-21T10:00Z"));
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const entry = {
    id: "walk",
    entryLabel: "Entry #7",
    version: 1,
    type: "Walk",
    date: "2026-12-20",
    minutes: 10,
  };
  mockQuery.mockImplementation((_, { week }) =>
    week === empty.week ? { ...empty, totalActivities: 1 } : empty,
  );
  usePaginatedQuery.mockImplementation((operation, args) =>
    getFunctionName(operation) === "weekly:listActivities" &&
    args !== "skip" &&
    args.week === empty.week
      ? { ...emptyPage, results: [entry] }
      : emptyPage,
  );
  const correct = vi.fn();
  const remove = vi.fn();
  useMutation.mockImplementation((operation) =>
    getFunctionName(operation) === "activities:correct" ? correct : remove,
  );
  vi.stubGlobal(
    "confirm",
    vi.fn().mockReturnValueOnce(false).mockReturnValue(true),
  );
  const click = (name: string) =>
    act(async () =>
      [...container.querySelectorAll("button")]
        .find(
          (button) =>
            button.getAttribute("aria-label") === name ||
            button.textContent === name,
        )!
        .click(),
    );
  try {
    await act(async () =>
      root.render(<ThisWeek recordId={recordId} timeZone="America/Chicago" />),
    );
    await click("Previous week");
    expect(mockQuery).toHaveBeenLastCalledWith(api.weekly.overview, {
      recordId,
      week: empty.week,
      asOf: "2026-12-21",
    });
    expect(container.textContent).toContain("Entry #7");
    await click("Edit");
    const minutes = container.querySelector<HTMLInputElement>(
      '.edit-activity [name="minutes"]',
    )!;
    minutes.value = "12";
    await click("Current week");
    expect(mockQuery).toHaveBeenCalledWith(api.weekly.overview, {
      recordId,
      week: empty.week,
      asOf: "2026-12-21",
    });
    expect(minutes.value).toBe("12");
    await click("Save changes");
    expect(correct.mock.calls[0][0]).toMatchObject({
      activityId: entry.id,
      activity: { minutes: 12 },
    });
    await click("Remove");
    expect(remove).toHaveBeenCalledWith({
      recordId,
      activityId: entry.id,
      expectedVersion: 1,
      revision: 12,
    });
    await click("Current week");
    expect(mockQuery).toHaveBeenLastCalledWith(api.weekly.overview, {
      recordId,
      week: "2026-W52",
      asOf: "2026-12-21",
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
});

test.each([
  ["0000-01-10", "Previous week", "0000-W01"],
  ["9999-12-24", "Next week", "9999-W52"],
])(
  "navigation reaches the last supported week in its direction from %s",
  async (today, name, week) => {
    const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers();
    vi.setSystemTime(new Date(`${today}T12:00Z`));
    const container = document.createElement("div");
    const root = createRoot(container);
    mockQuery.mockReturnValue(empty);
    try {
      await act(async () =>
        root.render(<ThisWeek recordId={recordId} timeZone="UTC" />),
      );
      const button = [...container.querySelectorAll("button")].find(
        (button) =>
          (button.getAttribute("aria-label") ?? button.textContent) === name,
      )!;
      expect(button.disabled).toBe(false);
      await act(async () => button.click());
      expect(mockQuery).toHaveBeenLastCalledWith(api.weekly.overview, {
        recordId,
        week,
        asOf: today,
      });
      expect(button.disabled).toBe(true);
    } finally {
      await act(async () => root.unmount());
      vi.useRealTimers();
      Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
    }
  },
);

test("an empty reflection section starts the selected week", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.setSystemTime(new Date("2026-12-22T12:00Z"));
  const container = document.createElement("div");
  const root = createRoot(container);
  const onCoachDraft = vi.fn();
  const reflectButton = () =>
    [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Reflect with Coach",
    );
  const render = () =>
    act(async () =>
      root.render(
        <ThisWeek
          recordId={recordId}
          timeZone="UTC"
          onCoachDraft={onCoachDraft}
        />,
      ),
    );
  mockQuery.mockReturnValue(empty);
  try {
    await render();
    expect(reflectButton()).toBeDefined();
    await act(async () => reflectButton()!.click());
    expect(onCoachDraft).toHaveBeenLastCalledWith(
      "Help me reflect on my week from 2026-12-21 through 2026-12-27.",
    );
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Previous week"]')!
        .click(),
    );
    await act(async () => reflectButton()!.click());
    expect(onCoachDraft).toHaveBeenLastCalledWith(
      "Help me reflect on my week from 2026-12-14 through 2026-12-20.",
    );
    usePaginatedQuery.mockReturnValue({
      ...emptyPage,
      status: "LoadingFirstPage",
    });
    await render();
    expect(reflectButton()).toBeUndefined();
    usePaginatedQuery.mockImplementation((op) =>
      getFunctionName(op) === "reflections:listWeek"
        ? {
            ...emptyPage,
            results: [
              {
                id: "reflection",
                date: "2026-12-15",
                text: "Walked outside.",
                editable: true,
                version: 1,
              },
            ],
          }
        : emptyPage,
    );
    await render();
    expect(reflectButton()).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

test("a reflection edit survives browsing to another week and back", async () => {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-22T12:00Z"));
  const container = document.createElement("div");
  const root = createRoot(container);
  const loadMore = vi.fn();
  const save = deferred();
  useMutation.mockReturnValue(() => save.promise);
  mockQuery.mockReturnValue(empty);
  usePaginatedQuery.mockImplementation((operation) =>
    getFunctionName(operation) === "reflections:listWeek"
      ? {
          results: [
            {
              id: "test-reflection" as Id<"reflections">,
              date: "2026-12-22",
              text: "Enjoyed the walk.",
              version: 1,
              editable: true,
            },
          ],
          status: "CanLoadMore",
          loadMore,
        }
      : emptyPage,
  );
  const button = (name: string) =>
    [...container.querySelectorAll("button")].find(
      (button) =>
        button.getAttribute("aria-label") === name ||
        button.textContent === name,
    )!;
  const fill = (text: string) =>
    act(async () => {
      const textarea = container.querySelector<HTMLTextAreaElement>(
        ".week-section textarea",
      )!;
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set?.call(textarea, text);
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });

  try {
    await act(async () =>
      root.render(<ThisWeek recordId={recordId} timeZone="UTC" />),
    );
    expect(usePaginatedQuery).toHaveBeenLastCalledWith(
      api.reflections.listWeek,
      { recordId, week: "2026-W52" },
      { initialNumItems: 20 },
    );
    await act(async () => button("Show more self-reflections").click());
    expect(loadMore).toHaveBeenCalledWith(20);
    await act(async () => button("Edit").click());
    await fill("Fictional unsaved edit.");
    await act(async () => button("Previous week").click());
    expect(usePaginatedQuery).toHaveBeenLastCalledWith(
      api.reflections.listWeek,
      { recordId, week: "2026-W51" },
      { initialNumItems: 20 },
    );
    expect(
      container.querySelector<HTMLTextAreaElement>(".week-section textarea"),
    ).toBeNull();
    await act(async () => button("Current week").click());
    expect(container.textContent).toContain("Unsaved edit");
    await act(async () => button("Edit").click());
    expect(
      container.querySelector<HTMLTextAreaElement>(".week-section textarea")
        ?.value,
    ).toBe("Fictional unsaved edit.");
    await act(async () => button("Save changes").click());
    await act(async () => button("Previous week").click());
    await act(async () => button("Current week").click());
    await act(async () => button("Edit").click());
    await fill("Newer text entered while the previous save completes.");
    await act(async () => save.resolve());
    expect(
      container.querySelector<HTMLTextAreaElement>(".week-section textarea")
        ?.value,
    ).toBe("Newer text entered while the previous save completes.");
    expect(container.querySelector("[role=alert]")).toBeNull();
    await act(async () =>
      root.render(
        <ThisWeek recordId={recordId} timeZone="UTC" active={false} />,
      ),
    );
    expect(usePaginatedQuery).toHaveBeenLastCalledWith(
      api.reflections.listWeek,
      "skip",
      { initialNumItems: 20 },
    );
  } finally {
    await act(async () => root.unmount());
    useMutation.mockReset();
    usePaginatedQuery.mockReset();
    vi.useRealTimers();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
});

test("Week saves a flexible connection plan only on explicit submit", async () => {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const save = vi.fn();
  useMutation.mockReturnValue(save);
  mockQuery.mockReturnValue(empty);
  try {
    await act(async () =>
      root.render(<PlanEditor recordId={recordId} week={empty.week} />),
    );
    await act(async () => container.querySelector("button")!.click());
    const form = container.querySelector("form")!;
    const basicLabels = Array.from(form.querySelectorAll("fieldset > label"))
      .filter((label) => !label.closest("details"))
      .map((label) => label.firstChild?.textContent?.trim());
    expect(basicLabels).toEqual(["Topic", "Action", "Times this week"]);
    expect(form.querySelector("details[open]")).toBeNull();
    expect(
      Array.from(form.querySelectorAll("summary"), (s) => s.textContent),
    ).toEqual([
      "Timing and repeats",
      "Completion criteria",
      "Goals and fallback",
    ]);
    const pillar = form.querySelector("select")!;
    expect(pillar.textContent).toContain("Social connection");
    await act(async () => {
      pillar.value = "connection";
      pillar.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(form.textContent).not.toMatch(/Intensity|Sets|Strength/);
    form.querySelector<HTMLInputElement>('[name="type"]')!.value = "Call";
    await act(async () => {
      const times = form.querySelector<HTMLInputElement>('[name="times"]')!;
      times.value = "3";
      times.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(form.querySelector('[name="date"]:enabled')).toBeNull();
    expect(save).not.toHaveBeenCalled();
    await act(async () => form.requestSubmit());
    expect(save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        recordId,
        revision: empty.revision,
        change: {
          kind: "createWeek",
          week: empty.week,
          activities: [
            expect.objectContaining({
              type: "Call",
              pillar: "connection",
              criteria: { kind: "done" },
              times: 3,
              date: null,
            }),
          ],
        },
      }),
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
});

test("editing a planned action in Week sends its new day across weeks on save", async () => {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-20T18:00:00Z"));
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const save = vi.fn();
  const item = {
    id: "call",
    type: "Call",
    pillar: "connection",
    date: empty.end,
    goalIds: ["paused", "retired"],
    times: 1,
    criteria: { kind: "done" },
    schedule: "",
    outcome: { status: "unknown", reason: "no_link" },
    fulfilledCount: 0,
  };
  useMutation.mockImplementation((op) =>
    getFunctionName(op) === "planChanges:apply" ? save : vi.fn(),
  );
  goalList = {
    goals: [
      { id: "paused", words: "Friends", status: "paused" },
      { id: "retired", words: "Family", status: "retired" },
    ],
  };
  mockQuery.mockReturnValue({
    ...empty,
    revision: 7,
    hasPlan: true,
    planned: [item],
  });
  try {
    await act(async () =>
      root.render(<ThisWeek recordId={recordId} timeZone="America/Chicago" />),
    );
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Edit plan for Call"]')!
        .click(),
    );
    const form = container.querySelector<HTMLFormElement>(
      'form[aria-label="Plan an action"]',
    )!;
    const day = form.querySelector<HTMLInputElement>('[name="date"]')!;
    expect(day.value).toBe(empty.end);
    expect(form.textContent).toContain("Friends (paused)");
    form.querySelector<HTMLInputElement>('[name="retired"]')!.click();
    day.value = "2026-12-21";
    expect(save).not.toHaveBeenCalled();
    await act(async () => form.requestSubmit());
    expect(save).toHaveBeenCalledExactlyOnceWith({
      recordId,
      revision: 7,
      change: {
        kind: "reviseActivity",
        plannedId: item.id,
        patch: expect.objectContaining({
          date: "2026-12-21",
          goalIds: ["paused"],
          pillar: "connection",
          type: "Call",
        }),
      },
    });
    expect(container.textContent).toContain("Plan saved");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
});

test("Week explains that a timed strength attempt needs repetition counts", () => {
  const summary: WeekOverview = {
    ...empty,
    hasPlan: true,
    recorded: true,
    completedCount: 1,
    totalActivities: 1,
    knownMinutes: 20,
    activeDays: 1,
    counts: { ...empty.counts, unknown: 1 },
    planned: [
      {
        id: "squats" as Id<"plannedActivities">,
        type: "Squats",
        date: empty.end,
        pillar: "movement",
        goalIds: [],
        times: 1,
        fulfilledCount: 0,
        schedule: "",
        criteria: { kind: "strength", sets: 2, reps: 10 },
        outcome: { status: "unknown", reason: "missing_reps" },
      },
    ],
  };
  const html = renderToStaticMarkup(
    <WeekDetails summary={summary} activityPage={emptyPage} />,
  );
  expect(html).toContain("20 minutes logged");
  expect(html).toContain("Repetition counts incomplete");
  expect(html).not.toContain("Logged without a duration");
});

test.each(["Back", "Save", "Save after midnight", "Keep single draft"])(
  "weekly count closes on Sunday without losing Monday or a real single entry · %s",
  async (mode) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-21T05:59:59Z"));
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    const confirm = vi.fn().mockReturnValue(false);
    vi.stubGlobal("confirm", confirm);
    mockQuery.mockReturnValue(empty);
    query.mockResolvedValue({
      known: 0,
      basis: { week: empty.week, version: 0 },
      items: [
        {
          type: "Walk",
          date: null,
          week: empty.week,
          pillar: "movement",
          matches: [],
        },
      ],
      choices: [],
    });
    const save = vi
      .fn()
      .mockResolvedValue([{ status: "saved", activityId: "a" }]);
    useMutation.mockReturnValue(save);
    const click = (name: string) =>
      act(async () =>
        [...container.querySelectorAll("button")]
          .find(
            (b) =>
              !b.closest("[hidden]") &&
              (b.getAttribute("aria-label") ?? b.textContent) === name,
          )!
          .click(),
      );
    const input = (name: string) =>
      container.querySelector<HTMLInputElement>(
        `#week-activity-log input[name="${name}"]`,
      )!;
    const fill = (name: string, value: string) =>
      act(async () => {
        input(name).value = value;
        input(name).dispatchEvent(new Event("input", { bubbles: true }));
      });
    try {
      await act(async () =>
        root.render(
          <ThisWeek recordId={recordId} timeZone="America/Chicago" />,
        ),
      );
      if (mode === "Keep single draft") await fill("type", "Lunch");
      await click("Log a weekly count");
      const overnight = mode === "Save after midnight";
      await fill("countType", "Walk");
      if (mode !== "Back") {
        await fill("count", "1");
        await click("Review count");
        if (overnight) {
          await click("Log one action");
          await act(async () => vi.advanceTimersByTime(1000));
          expect(mockQuery.mock.calls.at(-1)?.[1].week).toBe(empty.week);
          await click("Log a weekly count");
          await click("Log activity");
          expect(document.activeElement?.textContent).toBe(
            "Log a weekly count",
          );
          expect(document.activeElement?.closest("[hidden]")).toBeNull();
        }
        await click("Save activity");
        expect(container.textContent).toContain("Walk saved");
        expect(save.mock.calls[0][0].basis.week).toBe(empty.week);
        expect(save).toHaveBeenCalledOnce();
      }
      if (!overnight && mode !== "Save") await click("Back to single entry");
      await act(async () => vi.advanceTimersByTime(1000));
      const keep = mode === "Keep single draft";
      expect(mockQuery.mock.calls.at(-1)?.[1]).toEqual({
        recordId,
        week: keep ? empty.week : "2026-W52",
        asOf: "2026-12-21",
      });
      if (keep) expect(input("type").value).toBe("Lunch");
      await click("Previous week");
      expect(confirm).toHaveBeenCalledTimes(keep ? 1 : 0);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  },
);

test("Week asks what helped without judging the result of an experiment", () => {
  const summary: WeekOverview = {
    ...empty,
    planned: [
      {
        id: "bed" as Id<"plannedActivities">,
        pillar: "sleep",
        type: "Bedtime",
        times: 3,
        fulfilledCount: 2,
        goalIds: [],
        date: null,
        schedule: "",
        criteria: { kind: "done" },
        outcome: { status: "partial" },
        repeat: {
          kind: "experiment",
          notice: "Morning energy",
          through: empty.end,
        },
      },
    ],
  };
  const html = renderToStaticMarkup(
    <WeekDetails summary={summary} activityPage={emptyPage} />,
  );
  expect(html).toContain("Morning energy");
  expect(html).toContain("What helped");
});

test("the resume editor previews and submits the same next local week", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const save = vi.fn();
  useMutation.mockReturnValue(save);
  mockQuery.mockReturnValue([
    {
      id: "walk",
      revision: 2,
      paused: true,
      nextWeek: "2027-W06",
      plan: {
        date: "2027-02-08",
        goalIds: [],
        type: "Walk",
        pillar: "movement",
        criteria: { kind: "done" },
        times: 1,
        schedule: "",
        repeat: { kind: "routine", cue: "Lunch", ongoing: true },
      },
    },
  ]);
  try {
    await act(async () =>
      root.render(<RoutineEditor recordId={recordId} week="2027-W05" />),
    );
    await act(async () => container.querySelector("button")!.click());
    expect(mockQuery.mock.calls.at(-1)?.[1]).toEqual({
      recordId,
      currentWeek: "2027-W05",
    });
    await act(async () =>
      Array.from(container.querySelectorAll("button"))
        .find((b) => b.textContent === "Edit and resume")!
        .click(),
    );
    const day =
      container.querySelector<HTMLInputElement>('input[name="date"]')!;
    expect([day.value, day.min, day.max]).toEqual([
      "2027-02-08",
      "2027-02-08",
      "2027-02-14",
    ]);
    await act(async () => container.querySelector("form")!.requestSubmit());
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ expectedWeek: "2027-W06" }),
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

test("Week shows the partial result alongside a paused remainder", () => {
  const summary: WeekOverview = {
    ...empty,
    counts: { ...empty.counts, partial: 1 },
    planned: [
      {
        id: "walk" as Id<"plannedActivities">,
        pillar: "movement",
        type: "Walk",
        times: 3,
        fulfilledCount: 1,
        goalIds: [],
        date: null,
        schedule: "",
        criteria: { kind: "minutes", minutes: 15 },
        paused: true,
        outcome: { status: "partial" },
      },
    ],
  };
  const html = renderToStaticMarkup(
    <WeekDetails summary={summary} activityPage={emptyPage} />,
  );
  expect(html).toContain("Partly completed");
  expect(html).toContain("remaining occasions paused");
  expect(html).toContain("1 of 3");
  expect(html).toContain("1 partial");
});

const call = {
  id: "call",
  type: "Call",
  pillar: "connection",
  date: empty.end,
  goalIds: [],
  times: 1,
  criteria: { kind: "done" },
  schedule: "",
  outcome: { status: "unknown", reason: "no_link" },
  fulfilledCount: 0,
};
async function planWorkspace(
  run: (workspace: {
    render: (active?: boolean) => Promise<void>;
    click: (name: string, scope?: Element) => Promise<void>;
    forms: () => HTMLFormElement[];
    fill: (form: HTMLFormElement, name: string, value: string) => Promise<void>;
    save: ReturnType<typeof vi.fn>;
    data: {
      planned: (typeof call)[];
      revision: number;
      nextWeek: string;
      loading: boolean;
    };
    container: HTMLElement;
  }) => Promise<void>,
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-20T23:59:59Z"));
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const save = vi.fn();
  const data = {
    planned: [] as (typeof call)[],
    revision: 1,
    nextWeek: "2026-W52",
    loading: false,
  };
  useMutation.mockReturnValue(save);
  goalList = { goals: [{ id: "goal", status: "active", words: "Friends" }] };
  mockQuery.mockImplementation((op, args) => {
    if (args === "skip" || data.loading) return undefined;
    switch (getFunctionName(op)) {
      case "routines:list":
        return [
          {
            id: "routine",
            revision: 3,
            nextWeek: data.nextWeek,
            plan: {
              ...call,
              date: null,
              repeat: { kind: "routine", cue: "Lunch", ongoing: true },
            },
          },
        ];
      default:
        return {
          ...empty,
          week: args.week,
          planned: data.planned,
          revision: data.revision,
          hasPlan: !!data.planned.length,
        };
    }
  });
  async function render(active = true) {
    await act(async () =>
      root.render(
        <ThisWeek recordId={recordId} timeZone="UTC" active={active} />,
      ),
    );
  }
  try {
    await render();
    await run({
      render,
      container,
      save,
      data,
      forms: () =>
        Array.from(
          container.querySelectorAll<HTMLFormElement>(
            'form[aria-label="Plan an action"]',
          ),
        ),
      async click(name, scope = container) {
        const button = Array.from(scope.querySelectorAll("button")).find(
          (b) =>
            b.textContent === name || b.getAttribute("aria-label") === name,
        )!;
        await act(async () => {
          button.focus();
          button.click();
        });
      },
      async fill(form, name, value) {
        const field = form.querySelector<HTMLInputElement | HTMLSelectElement>(
          `[name="${name}"]`,
        )!;
        await act(async () => {
          field.value = value;
          field.dispatchEvent(
            new Event(field instanceof HTMLSelectElement ? "change" : "input", {
              bubbles: true,
            }),
          );
        });
      },
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
}

test("an open plan keeps its original week after Monday rollover", async () => {
  await planWorkspace(async ({ click, fill, forms, save }) => {
    await click("Plan an action");
    await fill(forms()[0], "type", "Call");
    await fill(forms()[0], "date", empty.end);
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    await click("Save plan", forms()[0]);
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        change: expect.objectContaining({ week: "2026-W51" }),
      }),
    );
    expect(document.activeElement?.textContent).toBe("Plan an action");
  });
});

test("a stale plan is kept as reference while a fresh version is edited", async () => {
  await planWorkspace(
    async ({ click, data, render, forms, fill, save, container }) => {
      data.planned = [call];
      await render();
      await click("Edit plan");
      await fill(forms()[0], "type", "My draft");
      save.mockRejectedValueOnce(new ConvexError("STALE_PLAN"));
      await click("Save plan", forms()[0]);
      expect(container.textContent).toContain("My draft");
      expect(
        container.querySelector(
          'form[aria-label="Plan an action"] button[type="submit"]:enabled',
        ),
      ).toBeNull();
      save.mockClear();
      data.planned = [{ ...call, type: "Latest" }];
      data.revision++;
      await render();
      expect(new FormData(forms()[0]).get("type")).toBe("Latest");
      expect(container.textContent).toContain("My draft");
      expect(save).not.toHaveBeenCalled();
      await click("Save plan", forms()[0]);
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ revision: 2 }),
      );
      expect(container.textContent).not.toContain("My draft");
      expect(document.activeElement?.textContent).toBe("Edit plan");
    },
  );
});

test("advanced plan validation opens the affected section without clearing fields", async () => {
  await planWorkspace(
    async ({ data, render, click, forms, fill, save: apply }) => {
      const existing = {
        ...call,
        criteria: { kind: "minutes", minutes: 15 },
        fallback: {
          condition: "It rains",
          type: "Text",
          criteria: { kind: "done" },
        },
      };
      data.planned = [existing];
      await render();
      await click("Edit plan");
      const form = forms()[0];
      const condition =
        form.querySelector<HTMLInputElement>('[name="condition"]')!;
      const alternate =
        form.querySelector<HTMLInputElement>('[name="alternate"]')!;
      const fallbackSection = alternate.closest("details")!;
      expect(form.querySelectorAll("details[open]")).toHaveLength(3);
      await fill(form, "alternate", "");
      await collapse(fallbackSection);
      await act(async () => form.requestSubmit());
      expect(fallbackSection.open).toBe(true);
      expect(document.activeElement).toBe(alternate);
      expect(condition.value).toBe("It rains");
      expect(apply).not.toHaveBeenCalled();
      await click("Cancel", form);
      await click("Manage routines and experiments");
      await click("Change future weeks");
      const routine = forms()[0];
      const cue = routine.querySelector<HTMLInputElement>('[name="cue"]')!;
      const timingSection = cue.closest("details")!;
      await fill(routine, "cue", "");
      await collapse(timingSection);
      const saving = deferred();
      apply.mockImplementationOnce(async () => {
        await saving.promise;
        throw new ConvexError("ROUTINE_CUE_OR_TIME_REQUIRED");
      });
      await act(async () => routine.requestSubmit());
      expect(routine.querySelector("fieldset")!.disabled).toBe(true);
      await act(async () => saving.resolve());
      expect(apply).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ expectedWeek: data.nextWeek, revision: 3 }),
      );
      expect(timingSection.open).toBe(true);
      expect(document.activeElement).toBe(cue);
      expect(routine.querySelector('[role="alert"]')).toBeTruthy();
    },
  );
});

test.each(["before", "after"])(
  "advanced plan validation focuses the remounted form when returning %s rejection",
  async (when) => {
    await planWorkspace(async ({ click, fill, forms, save }) => {
      await click("Plan an action");
      const form = forms()[0];
      await fill(form, "type", "Walk");
      await fill(form, "repeat", "routine");
      const saving = deferred();
      save.mockImplementationOnce(async () => {
        await saving.promise;
        throw new ConvexError("ROUTINE_CUE_OR_TIME_REQUIRED");
      });
      await click("Save plan", form);
      await click("Previous week");
      expect(form.isConnected).toBe(false);
      if (when === "before") await click("Current week");
      await act(async () => saving.resolve());
      if (when === "after") await click("Current week");
      const cue = forms()[0].querySelector<HTMLInputElement>('[name="cue"]')!;
      expect(cue.closest("details")!.open).toBe(true);
      expect(document.activeElement?.getAttribute("name")).toBe("cue");
      expect(document.activeElement).toBe(cue);
    });
  },
);

test.each(["minutes", "sets", "reps"])(
  "advanced plan validation focuses rejected fallback %s",
  async (measure) => {
    await planWorkspace(async ({ click, fill, forms, save }) => {
      await click("Plan an action");
      const form = forms()[0];
      await fill(form, "type", "Walk");
      await act(async () =>
        form.querySelector<HTMLInputElement>('[name="fallback"]')!.click(),
      );
      await fill(form, "condition", "It rains");
      await fill(form, "alternate", "Exercise indoors");
      await fill(
        form,
        "alternatekind",
        measure === "minutes" ? "minutes" : "strength",
      );
      if (measure !== "minutes") {
        await fill(form, "alternatesets", "2");
        await fill(form, "alternatereps", "5");
      }
      const name = `alternate${measure}`;
      await fill(form, name, "9".repeat(400));
      save.mockRejectedValueOnce(new ConvexError("INVALID_FALLBACK"));
      await click("Save plan", form);
      expect(save).toHaveBeenCalledOnce();
      expect(document.activeElement?.getAttribute("name")).toBe(name);
    });
  },
);

async function collapse(section: HTMLDetailsElement) {
  await act(async () => {
    section.open = false;
    section.dispatchEvent(new Event("toggle"));
  });
  expect(section.open).toBe(false);
}

test("new, occurrence and routine drafts keep separate optional values through loading and browsing", async () => {
  await planWorkspace(
    async ({ click, data, render, forms, fill, save, container }) => {
      data.planned = [call];
      await render();
      await click("Plan an action");
      await fill(forms()[0], "schedule", "After lunch");
      await fill(forms()[0], "times", "");
      await fill(forms()[0], "repeat", "experiment");
      await fill(forms()[0], "through", "2026-12-28");
      await fill(forms()[0], "notice", "Energy");
      await act(async () =>
        forms()[0]
          .querySelector<HTMLInputElement>('[name="fallback"]')!
          .click(),
      );
      await fill(forms()[0], "condition", "Rain");
      await fill(forms()[0], "alternate", "Squats");
      await fill(forms()[0], "alternatekind", "strength");
      await fill(forms()[0], "alternatesets", "2");
      await fill(forms()[0], "alternatereps", "5");
      await act(async () =>
        forms()[0].querySelector<HTMLInputElement>('[name="goal"]')!.click(),
      );
      await click("Manage routines and experiments");
      await click("Change future weeks");
      await fill(forms()[1], "cue", "Morning");
      await click("Edit plan");
      await fill(forms()[2], "hopedFor", "Joy");
      await render(false);
      data.loading = true;
      await render();
      data.loading = false;
      await render();
      await click("Previous week");
      expect(forms()).toHaveLength(0);
      await click("Current week");
      const values = forms().map((f) => new FormData(f));
      expect(values[0].get("schedule")).toBe("After lunch");
      expect(values[0].get("times")).toBe("");
      expect(values[0].has("goal")).toBe(true);
      expect(Object.fromEntries(values[0])).toMatchObject({
        repeat: "experiment",
        through: "2026-12-28",
        notice: "Energy",
        condition: "Rain",
        alternate: "Squats",
        alternatekind: "strength",
        alternatesets: "2",
        alternatereps: "5",
      });
      expect(values[1].get("cue")).toBe("Morning");
      expect(values[2].get("hopedFor")).toBe("Joy");
      await click("Cancel", forms()[0]);
      expect(document.activeElement?.textContent).toBe("Plan an action");
      data.nextWeek = "2026-W53";
      await render();
      expect(container.textContent).toContain("Morning");
      expect(new FormData(forms()[0]).get("cue")).toBe("Lunch");
      await click("Save plan", forms()[0]);
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ revision: 3, expectedWeek: data.nextWeek }),
      );
      data.planned = [];
      await render();
      expect(container.textContent).toContain("Joy");
      await click("Discard draft");
      expect(container.textContent).not.toContain("Joy");
      expect(document.activeElement).toBe(
        container.querySelector("#week-plan"),
      );
    },
  );
});

test.each([true, false])(
  "a moved plan restores focus only on the active Week surface (%s)",
  async (active) => {
    await planWorkspace(
      async ({ click, data, render, forms, fill, save, container }) => {
        const pending = deferred();
        save.mockReturnValueOnce(pending.promise);
        data.planned = [call];
        await render();
        await click("Edit plan");
        await fill(forms()[0], "date", "2026-12-21");
        await click("Save plan", forms()[0]);
        data.planned = [];
        data.revision++;
        await render(active);
        const outside = document.body.appendChild(
          document.createElement("button"),
        );
        try {
          if (!active) outside.focus();
          await act(async () => pending.resolve());
          expect(document.activeElement).toBe(
            active ? container.querySelector("#week-plan") : outside,
          );
          await render();
          expect(container.textContent).not.toContain("Unsaved draft");
          if (!active) expect(document.activeElement).toBe(outside);
        } finally {
          outside.remove();
        }
      },
    );
  },
);

test("a stale routine waits for the server's next week and keeps its reference across Cancel", async () => {
  await planWorkspace(
    async ({ click, data, render, forms, fill, save, container }) => {
      await click("Manage routines and experiments");
      await click("Change future weeks");
      await fill(forms()[0], "cue", "Morning");
      save.mockRejectedValueOnce(new ConvexError("STALE_ROUTINE"));
      await click("Save plan", forms()[0]);
      expect(forms()).toHaveLength(0);
      expect(container.textContent).toContain("Morning");
      data.nextWeek = "2026-W53";
      await render();
      await click("Cancel", forms()[0]);
      expect(document.activeElement?.textContent).toBe("Change future weeks");
      expect(container.textContent).toContain("Morning");
      await click("Discard draft");
      expect(container.textContent).not.toContain("Morning");
    },
  );
});

test("an observed revision keeps failed edits as a reference without another write", async () => {
  await planWorkspace(
    async ({ click, data, render, forms, fill, save, container }) => {
      data.planned = [call];
      await render();
      await click("Edit plan");
      await fill(forms()[0], "schedule", "Before bed");
      save.mockRejectedValueOnce(new Error("offline"));
      await click("Save plan", forms()[0]);
      await render(false);
      await render();
      expect(new FormData(forms()[0]).get("schedule")).toBe("Before bed");
      expect(container.textContent).toContain("Couldn’t save.");
      data.revision++;
      data.planned = [{ ...call, schedule: "After lunch" }];
      await render();
      expect(save).toHaveBeenCalledOnce();
      expect(container.textContent).toContain("Before bed");
      expect(new FormData(forms()[0]).get("schedule")).toBe("After lunch");
      await click("Discard draft");
      expect(container.textContent).not.toContain("Before bed");
      expect(new FormData(forms()[0]).get("schedule")).toBe("After lunch");
    },
  );
});

test.each(["new", "routine"])(
  "a standalone %s editor drops its draft when the record changes in the same week",
  async (kind) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    const save = vi.fn();
    useMutation.mockReturnValue(save);
    mockQuery.mockImplementation((op) => {
      switch (getFunctionName(op)) {
        case "routines:list":
          return [
            {
              id: "routine",
              revision: 3,
              nextWeek: "2026-W52",
              plan: {
                ...call,
                date: null,
                repeat: { kind: "routine", cue: "Lunch", ongoing: true },
              },
            },
          ];
        default:
          return empty;
      }
    });
    const Editor = kind === "routine" ? RoutineEditor : PlanEditor;
    const render = async (id: typeof recordId) =>
      act(async () => root.render(<Editor recordId={id} week={empty.week} />));
    async function open() {
      await act(async () => container.querySelector("button")!.click());
      if (kind === "routine")
        await act(async () =>
          Array.from(container.querySelectorAll("button"))
            .find((b) => b.textContent === "Change future weeks")!
            .click(),
        );
    }
    try {
      await render(recordId);
      await open();
      const field = container.querySelector<HTMLInputElement>('[name="type"]')!;
      await act(async () => {
        field.value = "First record draft";
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await render("second" as typeof recordId);
      expect(container.querySelector("form")).toBeNull();
      await open();
      expect(
        container.querySelector<HTMLInputElement>('[name="type"]')!.value,
      ).toBe(kind === "routine" ? "Call" : "");
      expect(save).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    }
  },
);
