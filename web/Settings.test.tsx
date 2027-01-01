// @vitest-environment happy-dom
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import type { RecordId } from "../convex/records";
import { Settings } from "./Settings";

const record = { recordId: "active" as RecordId, timeZone: "America/Chicago" };
const saved = {
  ...record,
  weekly: { enabled: false, weekday: 7, time: "18:00" },
  daily: { enabled: false },
};
const preferences = vi.fn((args: Record<string, never> | "skip") =>
  args === "skip" ? undefined : saved,
);
const editFact = vi.fn();
const update = vi.fn();
let factVersion = 3;
let ratingVersion = 1;
let reviewState: "loading" | "due" | "saved" = "saved";
let ratingValue = 3;
let sharing: {
  kind: string;
  conversationId?: string;
  consentVersion?: number;
} = { kind: "remember" };
const query = vi.fn();
const confirmDeletion = vi.fn();
vi.mock("convex/react", () => ({
  useQuery: (
    query: Parameters<typeof getFunctionName>[0],
    args: Parameters<typeof preferences>[0],
  ) =>
    getFunctionName(query) === "coachingFacts:list"
      ? [{ topic: "preferences", words: "Morning", version: factVersion }]
      : getFunctionName(query) === "reminders:preferences"
        ? preferences(args)
        : getFunctionName(query) === "lifestyleReviews:history"
          ? reviewState === "loading"
            ? undefined
            : reviewState === "due"
              ? { due: true, reviews: [] }
              : {
                  due: false,
                  reviews: [
                    {
                      date: "2026-12-20",
                      ratings: [
                        {
                          id: "rating",
                          pillar: "sleep",
                          version: ratingVersion,
                          value: ratingValue,
                          sharing,
                        },
                      ],
                    },
                  ],
                }
          : null,
  useMutation: (mutation: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(mutation) === "coachingFacts:edit"
      ? editFact
      : getFunctionName(mutation) === "records:confirmDeletion"
        ? confirmDeletion
        : update,
  useConvex: () => ({ query }),
}));

test.each([
  ["off", "Off", "Enable chat"],
  ["review-required", "Review required", "Review chat permission"],
  ["on", "On", undefined],
] as const)(
  "Settings shows chat permission %s and its available action",
  async (chatPermission, status, action) => {
    const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    const openCoach = vi.fn();
    try {
      await act(async () =>
        root.render(
          <Settings
            record={record}
            chatPermission={chatPermission}
            onOpenCoach={openCoach}
          />,
        ),
      );
      const section = container.querySelector("#chat-permission");
      expect(section?.querySelector("h3")?.textContent).toBe("Chat permission");
      expect(section?.textContent).toContain(status);
      const button = section?.querySelector("button");
      if (action) {
        expect(button?.textContent).toBe(action);
        await act(async () => button!.click());
        expect(openCoach).toHaveBeenCalledTimes(1);
      } else {
        expect(button).toBeNull();
        expect(openCoach).not.toHaveBeenCalled();
      }
    } finally {
      await act(async () => root.unmount());
      container.remove();
      Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
    }
  },
);

test("Settings retains a saved time zone missing from the suggestions", async () => {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const supportedValues = vi
    .spyOn(Intl, "supportedValuesOf")
    .mockReturnValue(["America/Denver"]);
  const originalPreferences = preferences.getMockImplementation()!;
  const savedUtc = { ...saved, timeZone: "UTC" };
  preferences.mockImplementation((args) =>
    args === "skip" ? undefined : savedUtc,
  );
  try {
    await act(async () => root.render(<Settings record={record} />));
    const input = container.querySelector<HTMLInputElement>(
      'input[list="zones"]',
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, "Unfinished/Fixture");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(input.value).toBe("Unfinished/Fixture");
    expect(container.textContent).toContain("Unsaved changes.");
    const values = [
      ...container.querySelectorAll<HTMLOptionElement>("#zones option"),
    ].map((option) => option.value);
    expect(values).toEqual(expect.arrayContaining(["UTC", "America/Denver"]));
    expect(values).not.toContain("Unfinished/Fixture");
  } finally {
    supportedValues.mockRestore();
    preferences.mockImplementation(originalPreferences);
    await act(async () => root.unmount());
    container.remove();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
});

test("Settings keeps its editor and saves across a paused subscription", async () => {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const otherTab = document.body.appendChild(document.createElement("button"));
  const root = createRoot(container);
  const show = (active: boolean) =>
    act(async () => root.render(<Settings record={record} active={active} />));
  try {
    await show(true);
    expect(
      container.querySelector('[aria-label="Saved answers"] h3')?.textContent,
    ).toBe("Saved answers");
    const zoneGroup = container
      .querySelector('[name="zone"]')
      ?.closest("fieldset");
    expect(zoneGroup?.querySelector("legend")?.textContent).toBe(
      "Coaching record",
    );
    const boxes = container.querySelectorAll<HTMLInputElement>(
      'input[type="checkbox"]',
    );
    expect(
      boxes[0].closest("fieldset")?.querySelector("legend")?.textContent,
    ).toBe("Email reminders");
    expect([...boxes].map((box) => box.checked)).toEqual([false, false]);
    expect(container.querySelector('[name="weekday"]')).toBeNull();
    expect(container.querySelector('[name="fallback"]')).toBeNull();
    const form = container.querySelector("form")!;
    const save = form.querySelector("button")!;
    const status = form.querySelector('[role="status"]')!;
    expect(status.textContent).toBe("");
    expect(save.getAttribute("aria-disabled")).toBe("true");
    await act(async () => boxes[0].click());
    expect(boxes[0].checked).toBe(true);
    expect(boxes[0].getAttribute("aria-describedby")).toBe(
      "weekly-reminder-draft",
    );
    expect(container.querySelector("#weekly-reminder-draft")?.textContent).toBe(
      "Saved setting is off.",
    );
    expect(status.textContent).toBe("Unsaved changes.");
    await act(async () => boxes[0].click());
    expect(status.textContent).toBe("");
    expect(boxes[0].hasAttribute("aria-describedby")).toBe(false);
    expect(save.getAttribute("aria-disabled")).toBe("true");
    await act(async () => form.requestSubmit(save));
    expect(update).not.toHaveBeenCalled();

    await act(async () => boxes[1].click());
    expect(container.querySelector('[name="fallback"]')).not.toBeNull();
    await show(false);
    expect(container.querySelector("section")!.hidden).toBe(true);
    expect(preferences).toHaveBeenLastCalledWith("skip");
    await show(true);
    expect(preferences).toHaveBeenLastCalledWith({});
    expect(container.querySelector('[name="daily"]')).toBe(boxes[1]);
    expect(boxes[1].checked).toBe(true);
    expect(container.querySelector('[name="fallback"]')).not.toBeNull();
    expect(container.querySelector("#daily-reminder-draft")?.textContent).toBe(
      "Saved setting is off.",
    );
    expect(status.textContent).toBe("Unsaved changes.");
    expect(update).not.toHaveBeenCalled();
    let finish!: (value: typeof saved) => void;
    update.mockReturnValueOnce(
      new Promise<typeof saved>((resolve) => {
        finish = resolve;
      }),
    );
    boxes[1].focus();
    await act(async () => form.requestSubmit(save));
    expect(save.disabled).toBe(false);
    expect(save.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(save);
    expect(status.textContent).toBe("Saving settings…");
    await act(async () => save.click());
    expect(update).toHaveBeenCalledExactlyOnceWith({
      recordId: record.recordId,
      weekly: {},
      daily: { enabled: true },
    });
    otherTab.focus();
    await show(false);
    expect(preferences).toHaveBeenLastCalledWith("skip");
    const updated = { ...saved, daily: { enabled: true } };
    await act(async () => finish(updated));
    expect(status.textContent).toBe("Settings saved.");
    expect(save.getAttribute("aria-disabled")).toBe("true");
    preferences.mockReturnValueOnce(undefined);
    await show(true);
    expect(status.textContent).toBe("Settings saved.");
    expect(boxes[1].checked).toBe(true);
    expect(container.querySelector("#daily-reminder-draft")).toBeNull();
    expect(document.activeElement).toBe(otherTab);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    otherTab.remove();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
});

test("a failed reminder save announces the error and leaves the draft ready to retry", async () => {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  update.mockRejectedValueOnce(new Error("Fictional service failure"));
  try {
    await act(async () => root.render(<Settings record={record} active />));
    const checkIn =
      container.querySelector<HTMLInputElement>('[name="weekly"]')!;
    const save = container.querySelector<HTMLButtonElement>(
      '.settings-save button[type="submit"]',
    )!;
    const controls = save.parentElement!;
    await act(async () => checkIn.click());
    expect(controls.querySelector('[role="status"]')?.textContent).toBe(
      "Unsaved changes.",
    );
    save.focus();
    await act(async () => save.click());
    expect(controls.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn’t save settings",
    );
    expect(save.hasAttribute("aria-disabled")).toBe(false);
    expect(document.activeElement).toBe(save);
    expect(checkIn.checked).toBe(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
});

test("stale deletion shows the new scope and waits for fresh confirmation", async () => {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const { recordId } = record;
  const onDeletionRequested = vi.fn();
  const firstPreview = { recordId, revision: 1, counts: { activities: 1 } };
  query
    .mockResolvedValueOnce(firstPreview)
    .mockResolvedValueOnce(firstPreview)
    .mockResolvedValueOnce({
      recordId,
      revision: 2,
      counts: { activities: 2 },
    });
  let finish!: (result: "stale") => void;
  confirmDeletion
    .mockReturnValueOnce(
      new Promise<"stale">((resolve) => {
        finish = resolve;
      }),
    )
    .mockResolvedValueOnce("deleting");
  const button = (name: string) =>
    [...container.querySelectorAll("button")].find(
      (button) => button.textContent === name,
    )!;
  const click = (name: string) => act(async () => button(name).click());
  try {
    await act(async () =>
      root.render(
        <Settings record={record} onDeletionRequested={onDeletionRequested} />,
      ),
    );
    await click("Review record deletion");
    expect(container.querySelector("dd")?.textContent).toBe("1");
    expect(document.activeElement?.textContent).toBe("What will be deleted");
    await click("Cancel");
    expect(document.activeElement?.textContent).toBe("Review record deletion");
    await click("Review record deletion");
    const confirm = button("Delete coaching record");
    const status = container.querySelector('.record-deletion [role="status"]')!;
    confirm.focus();
    await click("Delete coaching record");
    expect(document.activeElement).toBe(confirm);
    expect(confirm.disabled).toBe(false);
    expect(confirm.getAttribute("aria-disabled")).toBe("true");
    expect(status.textContent).toBe("Starting record deletion…");
    await click("Delete coaching record");
    expect(confirmDeletion).toHaveBeenCalledExactlyOnceWith({
      recordId,
      revision: 1,
    });
    await act(async () => finish("stale"));
    expect(document.activeElement?.textContent).toBe("What will be deleted");
    expect(container.querySelector("dd")?.textContent).toBe("2");
    expect(status.textContent).toContain("Review the updated counts");
    expect(onDeletionRequested).not.toHaveBeenCalled();
    await click("Delete coaching record");
    expect(confirmDeletion).toHaveBeenLastCalledWith({ recordId, revision: 2 });
    expect(onDeletionRequested).toHaveBeenCalledExactlyOnceWith(recordId);
    expect(container.querySelector("dd")).toBeNull();
    expect(status.textContent).toBe("Coaching record deletion in progress…");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
});

test("Settings shows dated sparse ratings and sends versioned corrections and deletions", async () => {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div"),
    root = createRoot(container);
  try {
    await act(async () => root.render(<Settings record={record} />));
    const panel = container.querySelector(
      'section[aria-label="Private lifestyle review"]',
    )!;
    await act(async () => panel.querySelector("button")!.click());
    expect(panel.textContent).toContain("2026-12-20");
    expect(panel.textContent?.match(/Unrated/g)).toHaveLength(5);
    await act(async () =>
      [...panel.querySelectorAll("button")]
        .find((b) => b.textContent === "Withdraw sharing")!
        .click(),
    );
    expect(update).toHaveBeenLastCalledWith({
      recordId: record.recordId,
      id: "rating",
      version: 1,
      sharing: { kind: "private" },
    });
    expect(
      [...panel.querySelectorAll("button")].some(
        (button) => button.textContent === "Share with this chat",
      ),
    ).toBe(false);
    sharing = { kind: "private" };
    await act(async () =>
      root.render(
        <Settings
          record={record}
          conversationId="here"
          consentVersion={2}
          chatPermission="on"
        />,
      ),
    );
    for (const [label, scope] of [
      [
        "Share with this chat",
        { kind: "now", conversationId: "here", consentVersion: 2 },
      ],
      ["Share with future chats", { kind: "remember" }],
    ] as const) {
      await act(async () =>
        [...panel.querySelectorAll("button")]
          .find((b) => b.textContent === label)!
          .click(),
      );
      expect(update).toHaveBeenLastCalledWith({
        recordId: record.recordId,
        id: "rating",
        version: 1,
        sharing: scope,
      });
    }
    const input = panel.querySelector("input")!;
    input.value = "4";
    await act(async () => input.form!.requestSubmit());
    expect(update).toHaveBeenLastCalledWith({
      recordId: record.recordId,
      id: "rating",
      version: 1,
      value: 4,
    });
    const click = (label: string) =>
      act(async () =>
        [...panel.querySelectorAll("button")]
          .find((b) => b.textContent === label)!
          .click(),
      );
    const calls = update.mock.calls.length;
    await click("Delete rating");
    await click("Cancel");
    expect(update).toHaveBeenCalledTimes(calls);
    await click("Delete rating");
    expect(
      panel.querySelector('[aria-label="Review rating deletion"]')?.textContent,
    ).toContain("Sleep: 3 out of 10 on 2026-12-20");
    update.mockRejectedValueOnce(new ConvexError("STALE_RATING"));
    await click("Delete Sleep rating");
    expect(panel.textContent).not.toContain("Delete Sleep rating");
    await click("Delete rating");
    ratingVersion++;
    await act(async () => root.render(<Settings record={record} />));
    expect(panel.textContent).not.toContain("Delete Sleep rating");
    await click("Delete rating");
    update.mockRejectedValueOnce(new Error("offline"));
    await click("Delete Sleep rating");
    expect(panel.querySelector('[role="alert"]')).toBeTruthy();
    await click("Delete Sleep rating");
    expect(update.mock.calls.slice(-2)).toEqual(
      Array(2).fill([
        { recordId: record.recordId, id: "rating", version: 2, value: null },
      ]),
    );
  } finally {
    ratingVersion = 1;
    sharing = { kind: "remember" };
    await act(async () => root.unmount());
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
});

test("Settings corrects and deletes one saved fact at its displayed version", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const click = (text: string) =>
    act(async () =>
      [...container.querySelectorAll("button")]
        .find((b) => b.textContent === text)!
        .click(),
    );
  try {
    await act(async () => root.render(<Settings record={record} />));
    await click("Edit preferences");
    const input = container.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!.call(input, "Walk at lunch");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("Save changes");
    const args = {
      recordId: record.recordId,
      topic: "preferences",
      version: 3,
    };
    expect(editFact).toHaveBeenCalledExactlyOnceWith({
      ...args,
      words: "Walk at lunch",
    });
    await click("Delete preferences");
    expect(editFact).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Morning");
    expect(document.activeElement?.textContent).toBe("Cancel");
    (document.activeElement as HTMLButtonElement).blur();
    await click("Cancel");
    expect(document.activeElement?.textContent).toBe("Delete preferences");
    expect(editFact).toHaveBeenCalledTimes(1);
    await click("Delete preferences");
    expect(
      container.querySelector('[aria-label="Review saved answer deletion"]')
        ?.textContent,
    ).toContain("preferences: Morning");
    editFact.mockRejectedValueOnce(new ConvexError("STALE_FACT"));
    await click("Delete saved answer about preferences");
    expect(container.textContent).not.toContain(
      "Delete saved answer about preferences",
    );
    expect(document.activeElement?.textContent).toBe("Delete preferences");
    await click("Delete preferences");
    factVersion++;
    await act(async () => root.render(<Settings record={record} />));
    expect(container.textContent).not.toContain(
      "Delete saved answer about preferences",
    );
    await click("Delete preferences");
    editFact.mockRejectedValueOnce(new Error("offline"));
    const retry = container.querySelector<HTMLButtonElement>(
      '[aria-label="Review saved answer deletion"] button:last-of-type',
    )!;
    retry.focus();
    await click("Delete saved answer about preferences");
    expect(document.activeElement).toBe(retry);
    expect(container.querySelector('[role="alert"]')).toBeTruthy();
    await click("Delete saved answer about preferences");
    expect(editFact.mock.calls.slice(-2)).toEqual(
      Array(2).fill([{ ...args, version: 4, words: null }]),
    );
    expect(document.activeElement?.textContent).toBe("Saved answers");
  } finally {
    factVersion = 3;
    await act(async () => root.unmount());
    container.remove();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
});

function pendingDeletion() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

test.each(["success", "stale"])(
  "a delayed %s leaves focus outside the saved answer review",
  async (outcome) => {
    const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    const other = document.body.appendChild(document.createElement("button"));
    const click = (label: string) =>
      act(async () =>
        [...container.querySelectorAll("button")]
          .find((b) => b.textContent === label)!
          .click(),
      );
    try {
      await act(async () => root.render(<Settings record={record} />));
      const deletion = pendingDeletion();
      editFact.mockReturnValueOnce(deletion.promise);
      await click("Delete preferences");
      await click("Delete saved answer about preferences");
      other.focus();
      await act(async () => {
        if (outcome === "success") deletion.resolve();
        else deletion.reject(new ConvexError("STALE_FACT"));
      });
      expect(document.activeElement).toBe(other);
    } finally {
      await act(async () => root.unmount());
      other.remove();
      container.remove();
      Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
    }
  },
);

test("collapsed rating history announces a pending deletion and keeps disclosure focus", async () => {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find(
      (b) => b.textContent === label,
    )!;
  const click = (label: string) => act(async () => button(label).click());
  try {
    await act(async () => root.render(<Settings record={record} />));
    const deletion = pendingDeletion();
    update.mockReturnValueOnce(deletion.promise);
    await click("Open private lifestyle review");
    await click("Delete rating");
    const panel = container.querySelector(
      '[aria-label="Private lifestyle review"]',
    )!;
    const status = panel.querySelector('[role="status"]');
    expect(
      panel.querySelector('[aria-label="Review rating deletion"]')?.textContent,
    ).toContain("starts fresh chat context");
    await click("Delete Sleep rating");
    const disclosure = button("Close private lifestyle review");
    disclosure.focus();
    await click("Close private lifestyle review");
    await act(async () => deletion.resolve());
    expect(panel.querySelector('[role="status"]')).toBe(status);
    expect(status?.textContent).toContain(
      "Deleted Sleep rating for 2026-12-20.",
    );
    expect(document.activeElement).toBe(disclosure);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
});

function reviewFixture() {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const show = (props: Partial<React.ComponentProps<typeof Settings>> = {}) =>
    act(async () =>
      root.render(<Settings record={record} openFromPrivacy {...props} />),
    );
  const button = (name: string) =>
    [...container.querySelectorAll("button")].find(
      (b) => b.textContent === name,
    );
  async function close() {
    reviewState = "saved";
    ratingVersion = 1;
    ratingValue = 3;
    sharing = { kind: "remember" };
    await act(async () => root.unmount());
    container.remove();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
  return { container, show, button, close };
}

test.each(["refresh", "STALE_REVIEW"])(
  "a failed review save survives a tab switch and another tab’s saved review leaves a read-only draft (%s)",
  async (race) => {
    const { container, show, button, close } = reviewFixture();
    try {
      reviewState = "loading";
      await show();
      reviewState = "due";
      await show();
      const input = () =>
        container.querySelector<HTMLInputElement>('[name="sleep"]');
      expect(input()).toBeTruthy();
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!.call(input(), "6");
        input()!.dispatchEvent(new Event("input", { bubbles: true }));
      });
      update.mockRejectedValueOnce(new Error("offline"));
      await act(async () => button("Save private review")!.click());
      expect(update).toHaveBeenLastCalledWith({
        recordId: record.recordId,
        revision: 0,
        values: { sleep: 6 },
      });
      expect(container.textContent).toContain("Couldn’t save the review");
      await show({ active: false, openFromPrivacy: false });
      await show({ openFromPrivacy: false });
      expect(input()?.value).toBe("6");
      if (race === "STALE_REVIEW") {
        update.mockRejectedValueOnce(new ConvexError("STALE_REVIEW"));
        await act(async () => button("Save private review")!.click());
        expect(button("Save private review")).toBeUndefined();
        expect(container.textContent).toContain("Unsaved review");
      }
      ratingValue = 8;
      reviewState = "saved";
      await show({ openFromPrivacy: false });
      expect(input()).toBeNull();
      expect(
        container.querySelector('[aria-label="Unsaved review"]')?.textContent,
      ).toContain("6");
      expect(
        container.querySelector<HTMLInputElement>('[name="rating"]')?.value,
      ).toBe("8");
      expect(button("Save private review")).toBeUndefined();
      await act(async () => button("Discard draft")!.click());
      expect(container.textContent).not.toContain("Unsaved review");
    } finally {
      await close();
    }
  },
);

test("rating sharing requires an eligible chat and restores focus to the row", async () => {
  const { container, show, button, close } = reviewFixture();
  const chat = {
    conversationId: "here",
    consentVersion: 2,
    chatPermission: "on",
    onOpenCoach: vi.fn(),
  } as const;
  try {
    sharing = { kind: "private" };
    for (const props of [
      { ...chat, conversationId: undefined },
      { ...chat, consentVersion: null },
      { ...chat, chatPermission: "off" as const },
    ]) {
      await show(props);
      expect(button("Share with this chat")).toBeUndefined();
      expect(button("Share with future chats")).toBeDefined();
    }
    await show(chat);
    const row = container.querySelector('form[aria-label="Sleep rating"]')!;
    const action = button("Share with this chat")!;
    const pending = pendingDeletion();
    update.mockReturnValueOnce(pending.promise);
    action.focus();
    await act(async () => action.click());
    sharing = { kind: "now", conversationId: "here", consentVersion: 2 };
    ratingVersion++;
    await show(chat);
    await act(async () => pending.resolve());
    expect(row.contains(document.activeElement)).toBe(true);
    expect(row.querySelector('[role="status"]')?.textContent).toBe(
      "Shared with this chat.",
    );
    expect(chat.onOpenCoach).not.toHaveBeenCalled();
    await act(async () => button("Open Coach")!.click());
    expect(chat.onOpenCoach).toHaveBeenCalledOnce();
    await show({ ...chat, consentVersion: null });
    expect(button("Open Coach")).toBeUndefined();
    expect(row.textContent).not.toContain("Shared with this chat.");
    const withdrawal = pendingDeletion();
    update.mockReturnValueOnce(withdrawal.promise);
    button("Withdraw sharing")!.focus();
    await act(async () => button("Withdraw sharing")!.click());
    const other = button("Close private lifestyle review")!;
    other.focus();
    await show({ ...chat, active: false });
    await act(async () => withdrawal.resolve());
    expect(document.activeElement).toBe(other);
  } finally {
    await close();
  }
});

test("a blank review skips the cycle without announcing a competing save while its write settles", async () => {
  const { container, show, button, close } = reviewFixture();
  try {
    reviewState = "due";
    await show();
    const pending = pendingDeletion();
    update.mockReturnValueOnce(pending.promise);
    await act(async () => button("Save private review")!.click());
    expect(update).toHaveBeenLastCalledWith({
      recordId: record.recordId,
      revision: 0,
      values: {},
    });
    reviewState = "saved";
    await show();
    expect(container.textContent).not.toContain("A review was saved elsewhere");
    await act(async () => pending.resolve());
    expect(container.textContent).not.toContain("Unsaved review");
    expect(button("Save private review")).toBeUndefined();
    expect(container.textContent).toContain("Review skipped.");
  } finally {
    await close();
  }
});

test("a correction submitted from the rating field keeps focus in the updated row", async () => {
  const { container, show, close } = reviewFixture();
  try {
    await show();
    const input = container.querySelector<HTMLInputElement>(
      'input[name="rating"]',
    )!;
    const row = input.form!;
    input.focus();
    input.value = "8";
    await act(async () => row.requestSubmit());
    ratingValue = 8;
    ratingVersion++;
    sharing = { kind: "private" };
    await show();
    expect(row.contains(document.activeElement)).toBe(true);
    expect(row.querySelector("input")?.value).toBe("8");
  } finally {
    await close();
  }
});
