// @vitest-environment happy-dom
import { getFunctionName } from "convex/server";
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
const update = vi.fn();
const query = vi.fn();
const confirmDeletion = vi.fn();
vi.mock("convex/react", () => ({
  useQuery: (query: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(query) === "reminders:preferences" ? saved : null,
  useMutation: (mutation: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(mutation) === "records:confirmDeletion"
      ? confirmDeletion
      : update,
  useConvex: () => ({ query }),
}));

test("Settings keeps unsaved opt-ins and hides schedules until enabled", async () => {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const show = (active: boolean) =>
    act(async () => root.render(<Settings record={record} active={active} />));
  try {
    await show(true);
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
    await act(async () => boxes[1].click());
    expect(container.querySelector('[name="fallback"]')).not.toBeNull();
    await show(false);
    expect(container.querySelector("section")!.hidden).toBe(true);
    await show(true);
    expect(boxes[1].checked).toBe(true);
    expect(container.querySelector('[name="fallback"]')).not.toBeNull();
    expect(update).not.toHaveBeenCalled();
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('button[type="submit"]')!
        .click(),
    );
    expect(update).toHaveBeenCalledWith({
      recordId: record.recordId,
      weekly: {},
      daily: { enabled: true },
    });
    expect(container.textContent).toContain("Settings saved.");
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
  confirmDeletion
    .mockResolvedValueOnce("stale")
    .mockResolvedValueOnce("deleting");
  const click = (name: string) =>
    act(async () =>
      [...container.querySelectorAll("button")]
        .find((button) => button.textContent === name)!
        .click(),
    );
  try {
    await act(async () =>
      root.render(
        <Settings record={record} onDeletionRequested={onDeletionRequested} />,
      ),
    );
    await click("Review record deletion");
    expect(container.querySelector("dd")?.textContent).toBe("1");
    expect(document.activeElement?.textContent).toBe(
      "Delete your coaching record?",
    );
    await click("Cancel");
    expect(document.activeElement?.textContent).toBe("Review record deletion");
    await click("Review record deletion");
    await click("Delete coaching record");
    expect(confirmDeletion).toHaveBeenCalledExactlyOnceWith({
      recordId,
      revision: 1,
    });
    expect(container.querySelector("dd")?.textContent).toBe("2");
    expect(container.textContent).toContain("Review the updated counts");
    expect(onDeletionRequested).not.toHaveBeenCalled();
    await click("Delete coaching record");
    expect(confirmDeletion).toHaveBeenLastCalledWith({ recordId, revision: 2 });
    expect(onDeletionRequested).toHaveBeenCalledExactlyOnceWith(recordId);
    expect(container.querySelector("dd")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
});
