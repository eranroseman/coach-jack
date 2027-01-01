// @vitest-environment happy-dom
import { ConvexError } from "convex/values";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import type { api } from "../convex/_generated/api";
import { ActivityForm } from "./ActivityForm";

test("uses today in the person's time zone", async () => {
  const previousActEnvironment = Reflect.get(
    globalThis,
    "IS_REACT_ACT_ENVIRONMENT",
  );
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-21T01:30:00Z"));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  type Log = typeof api.activities.log;
  const save = vi
    .fn<(input: FunctionArgs<Log>) => Promise<FunctionReturnType<Log>>>()
    .mockRejectedValueOnce(new Error("Lost response"))
    .mockResolvedValueOnce({
      activityId: "walk" as Id<"activities">,
      status: "saved",
    });

  try {
    await act(async () =>
      root.render(
        <ActivityForm
          recordId={"record" as Id<"records">}
          timeZone="America/Chicago"
          save={save}
        />,
      ),
    );
    const date =
      container.querySelector<HTMLInputElement>('input[name="date"]')!;
    const type =
      container.querySelector<HTMLInputElement>('input[name="type"]')!;
    const button = container.querySelector<HTMLButtonElement>(
      'button[type="submit"]',
    )!;
    expect(date.value).toBe("2026-12-20");
    expect(date.max).toBe("2026-12-20");

    type.value = "   ";
    await act(async () => button.click());
    expect(save).not.toHaveBeenCalled();
    expect(type.getAttribute("aria-invalid")).toBe("true");
    expect(container.textContent).toContain("Enter an activity type");

    type.value = "Walk";
    await act(async () => button.click());
    expect(container.textContent).not.toContain("Activity saved");
    expect(type.value).toBe("Walk");
    expect(save.mock.calls[0][0].activity).toMatchObject({
      type: "Walk",
      minutes: null,
    });
    await act(async () => vi.advanceTimersByTime(86400000));
    expect(date.value).toBe("2026-12-20");
    type.value = "Walk ";
    await act(async () => button.click());
    expect(save.mock.calls[1][0]).toEqual(save.mock.calls[0][0]);
    expect(container.textContent).toContain("Activity saved");
    expect(date.value).toBe("2026-12-21");
    expect(
      container.querySelector<HTMLInputElement>('input[name="type"]')?.value,
    ).toBe("");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousActEnvironment);
  }
});

test("today follows midnight and zone changes until a date is chosen, then resets after save", async () => {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-21T05:59:59Z"));
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const save = vi.fn().mockResolvedValue({ status: "saved" });
  const render = (timeZone: string) =>
    act(async () =>
      root.render(
        <ActivityForm
          recordId={"record" as Id<"records">}
          timeZone={timeZone}
          save={save}
        />,
      ),
    );
  try {
    await render("America/Chicago");
    const date = container.querySelector<HTMLInputElement>('[name="date"]')!;
    const type = container.querySelector<HTMLInputElement>('[name="type"]')!;
    type.value = "Run";
    expect(date.value).toBe("2026-12-20");
    await act(async () => vi.advanceTimersByTime(1000));
    expect(date.value).toBe("2026-12-21");
    await render("America/Denver");
    expect(date.value).toBe("2026-12-20");
    await act(async () => {
      date.value = "2026-12-15";
      date.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await render("America/Chicago");
    await act(async () => vi.advanceTimersByTime(86400000));
    expect(date.value).toBe("2026-12-15");
    expect(type.value).toBe("Run");
    await act(async () => container.querySelector("button")!.click());
    expect(save.mock.calls[0][0].activity.date).toBe("2026-12-15");
    expect(date.value).toBe("2026-12-22");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
});

test("a correction after moving west allows the saved date but no other future date", async () => {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-21T06:30:00Z"));
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const correct = vi.fn().mockResolvedValue(undefined);
  const initial = {
    pillar: "movement" as const,
    type: "Walk",
    date: "2026-12-21",
    minutes: 20,
  };
  const render = (timeZone: string) =>
    act(async () =>
      root.render(
        <ActivityForm
          timeZone={timeZone}
          initial={initial}
          correct={correct}
          cancel={vi.fn()}
        />,
      ),
    );
  try {
    await render("America/Chicago");
    await render("America/Denver");
    const date = container.querySelector<HTMLInputElement>('[name="date"]')!;
    expect(date.value).toBe(initial.date);
    expect(date.max).toBe("2026-12-21");
    container.querySelector<HTMLInputElement>('[name="minutes"]')!.value = "25";
    await act(async () => container.querySelector("button")!.click());
    expect(correct).toHaveBeenCalledWith({ ...initial, minutes: 25 });
    await act(async () => {
      date.value = "2026-12-22";
      date.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(date.max).toBe("2026-12-20");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
});

test("keeps submit focused and announces an activity save through completion", async () => {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  type Receipt = FunctionReturnType<typeof api.activities.log>;
  let finish!: (receipt: Receipt) => void;
  const save = vi.fn(
    () =>
      new Promise<Receipt>((resolve) => {
        finish = resolve;
      }),
  );
  try {
    await act(async () =>
      root.render(
        <ActivityForm
          recordId={"record" as Id<"records">}
          timeZone="America/Chicago"
          save={save}
        />,
      ),
    );
    const form = container.querySelector("form")!;
    const button = form.querySelector("button")!;
    const type = form.querySelector<HTMLInputElement>('[name="type"]')!;
    const status = container.querySelector('[role="status"]')!;
    expect(status.textContent).toBe("");
    const savedDate =
      form.querySelector<HTMLInputElement>('[name="date"]')!.value;
    type.value = "Walk";
    type.focus();
    await act(async () => form.requestSubmit(button));
    expect(document.activeElement).toBe(button);
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(status.textContent).toBe("Saving activity…");
    await act(async () => button.click());
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () =>
      finish({
        activityId: "walk" as Id<"activities">,
        status: "saved",
      }),
    );
    expect(status.textContent).toMatch(/^Activity saved for .+\.$/);
    expect(status.querySelector("time")?.dateTime).toBe(savedDate);
    expect(button.hasAttribute("aria-disabled")).toBe(false);
    expect(document.activeElement).toBe(button);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
});

test("logs a lunch for the local week without a date or exercise fields", async () => {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-20T18:00:00Z"));
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const save = vi.fn().mockResolvedValue({ status: "saved" });
  try {
    await act(async () =>
      root.render(
        <ActivityForm
          timeZone="America/Chicago"
          recordId={"record" as Id<"records">}
          save={save}
        />,
      ),
    );
    const pillar =
      container.querySelector<HTMLSelectElement>('[name="pillar"]')!;
    await act(async () => {
      pillar.value = "nutrition";
      pillar.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () =>
      container.querySelector<HTMLInputElement>('[name="undated"]')!.click(),
    );
    expect(container.querySelector('[name="intensity"]')).toBeNull();
    expect(container.querySelector('[name="repsBySet"]')).toBeNull();
    container.querySelector<HTMLInputElement>('[name="type"]')!.value = "Lunch";
    container.querySelector<HTMLTextAreaElement>('[name="notes"]')!.value =
      "private lunch note";
    await act(async () => container.querySelector("button")!.click());
    expect(save.mock.calls[0][0].activity).toMatchObject({
      type: "Lunch",
      pillar: "nutrition",
      date: null,
      week: "2026-W51",
      notes: "private lunch note",
    });
    expect(container.textContent).toContain("2026-W51");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
});

test("a strength log keeps unknown sets and clears reps for the next action", async () => {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const save = vi.fn().mockResolvedValue({ status: "saved" });
  try {
    await act(async () =>
      root.render(
        <ActivityForm
          recordId={"record" as Id<"records">}
          timeZone="America/Chicago"
          save={save}
        />,
      ),
    );
    const reps = () =>
      container.querySelector<HTMLInputElement>('[name="repsBySet"]')!;
    container.querySelector<HTMLInputElement>('[name="type"]')!.value =
      "Squats";
    await act(async () => {
      reps().value = "10, ?";
      reps().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => container.querySelector("form")!.requestSubmit());
    expect(save.mock.calls[0][0].activity).toMatchObject({
      repsBySet: [10, null],
      minutes: null,
    });
    expect(reps().value).toBe("");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
});

test("weekly count reviews freeze approvals and recalculate before a fresh save", async () => {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const week = "2026-W51";
  const item = {
    type: "Walk",
    pillar: "movement",
    week,
    date: null,
    matches: [],
  };
  const planned = {
    ...item,
    schedule: "",
    goalIds: [],
    times: 2,
    criteria: { kind: "done" },
  };
  const choices = [
    { plannedId: "p", version: 1, planned },
    {
      plannedId: "q",
      version: 1,
      planned: { ...planned, type: "Visit", pillar: "connection" },
    },
  ];
  const initialReview = {
    items: [item, item],
    known: 0,
    basis: { week, version: 1 },
    choices,
  };
  let finishReview!: (value: typeof initialReview) => void;
  const pending = new Promise<typeof initialReview>((resolve) => {
    finishReview = resolve;
  });
  const review = vi
    .fn()
    .mockReturnValueOnce(pending)
    .mockResolvedValueOnce({
      items: [item],
      known: 1,
      basis: { week, version: 2 },
      choices,
    });
  const saveBatch = vi
    .fn()
    .mockRejectedValueOnce(new ConvexError("COUNT_CHANGED"))
    .mockRejectedValueOnce(new Error("lost"))
    .mockResolvedValueOnce([{ activityId: "a", status: "saved" }]);
  const click = (name: string) =>
    act(async () =>
      [...container.querySelectorAll("button")]
        .find((b) => b.textContent === name && !b.closest("[hidden]"))!
        .click(),
    );
  try {
    await act(async () =>
      root.render(
        <ActivityForm
          recordId={"record" as Id<"records">}
          timeZone="America/Chicago"
          save={vi.fn()}
          weekly={{ week, review, saveBatch }}
        />,
      ),
    );
    await click("Log a weekly count");
    container.querySelector<HTMLInputElement>('[name="countType"]')!.value =
      "Walk";
    container.querySelector<HTMLInputElement>('[name="count"]')!.value = "2";
    container.querySelector<HTMLSelectElement>('[name="mode"]')!.value =
      "total";
    await click("Review count");
    expect(review).toHaveBeenCalledWith({
      type: "Walk",
      pillar: "movement",
      week,
      count: 2,
      mode: "total",
    });
    await click("Log one action");
    await act(async () => finishReview(initialReview));
    await click("Log a weekly count");
    const checks =
      container.querySelectorAll<HTMLInputElement>('[name="match"]');
    expect(checks).toHaveLength(4);
    await act(async () => checks[0].click());
    await act(async () => checks[1].click());
    await click("Remove activity 2");
    await click("Log one action");
    await click("Log a weekly count");
    await click("Save activity");
    expect(saveBatch.mock.calls[0][0].items[0].matches).toMatchObject([
      { plannedId: "p" },
      { plannedId: "q" },
    ]);
    expect(container.textContent).toContain("week changed");
    expect(review).toHaveBeenCalledTimes(2);
    expect(saveBatch).toHaveBeenCalledTimes(1);
    await click("Save activity");
    expect(saveBatch.mock.calls[1][0]).toMatchObject({
      items: [{ matches: [] }],
      basis: { week, version: 2 },
    });
    await click("Log one action");
    await click("Log a weekly count");
    await click("Retry save");
    expect(saveBatch.mock.calls[2][0]).toEqual(saveBatch.mock.calls[1][0]);
    expect(container.textContent).toContain("Walk saved");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
});

test("log modes preserve the single entry and show its optional details on demand", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const save = vi.fn().mockResolvedValue({ status: "saved" });
  try {
    await act(async () =>
      root.render(
        <ActivityForm
          recordId={"record" as Id<"records">}
          timeZone="America/Chicago"
          save={save}
          weekly={{ week: "2026-W51", review: vi.fn(), saveBatch: vi.fn() }}
        />,
      ),
    );
    const modes = [...container.querySelectorAll("button")].filter((button) =>
      button.textContent.startsWith("Log "),
    );
    const modeLabels = modes.map((button) => button.textContent);
    expect(modeLabels).toEqual(["Log one action", "Log a weekly count"]);
    const [singleButton, countButton] = modes;
    const form = container.querySelector("form")!;
    const action = form.querySelector<HTMLInputElement>('[name="type"]')!;
    expect(
      countButton.compareDocumentPosition(action) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      [...form.querySelectorAll("label")]
        .slice(0, 4)
        .map((label) => label.firstChild?.textContent?.trim()),
    ).toEqual(["Topic", "Action", "Date", "Minutes (optional)"]);
    const details = form.querySelector("details")!;
    expect(details.querySelector("summary")?.textContent).toBe("More details");
    expect(details.open).toBe(false);
    action.value = "Squats";
    await act(async () => countButton.click());
    const countType =
      container.querySelector<HTMLInputElement>('[name="countType"]')!;
    countType.value = "Walk";
    await act(async () => singleButton.click());
    expect(action.value).toBe("Squats");
    await act(async () => countButton.click());
    expect(
      container.querySelector<HTMLInputElement>('[name="countType"]')!.value,
    ).toBe("Walk");
    await act(async () => singleButton.click());
    details.open = true;
    const reps = details.querySelector<HTMLInputElement>('[name="repsBySet"]')!;
    const fillReps = (value: string) =>
      act(async () => {
        reps.value = value;
        reps.dispatchEvent(new Event("input", { bubbles: true }));
      });
    await fillReps("10, bad");
    details.querySelector("textarea")!.value = "Felt steady";
    details.open = false;
    await act(async () => form.requestSubmit());
    expect(save).not.toHaveBeenCalled();
    expect(details.open).toBe(true);
    expect(document.activeElement).toBe(reps);
    await fillReps("10, ?");
    details.open = false;
    const date = form.querySelector<HTMLInputElement>('[name="date"]')!.value;
    await act(async () => form.requestSubmit());
    const savedActivity = save.mock.calls[0][0].activity;
    expect(savedActivity).toMatchObject({
      type: "Squats",
      date,
      repsBySet: [10, null],
      notes: "Felt steady",
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

test("legacy optional values and invalid log details stay visible", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const correct = vi.fn();
  try {
    await act(async () =>
      root.render(
        <ActivityForm
          timeZone="America/Chicago"
          initial={{
            pillar: "movement",
            type: "Squats",
            date: "2025-12-15",
            start: "9 am",
            intensity: "easy",
            notes: "Felt steady",
            repsBySet: [10, null],
          }}
          correct={correct}
          cancel={vi.fn()}
        />,
      ),
    );
    const details = container.querySelector("details")!;
    expect(details.open).toBe(true);
    expect(
      [...details.querySelectorAll("input, textarea")].map(
        (field) => (field as HTMLInputElement).value,
      ),
    ).toEqual(["10, ?", "9 am", "easy", "Felt steady"]);
    const minutes =
      container.querySelector<HTMLInputElement>('[name="minutes"]')!;
    minutes.value = "0";
    details.querySelector("input")!.value = "bad";
    details.open = false;
    await act(async () => container.querySelector("form")!.requestSubmit());
    expect(details.open).toBe(true);
    expect(document.activeElement).toBe(minutes);
    expect(correct).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
