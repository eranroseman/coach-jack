// @vitest-environment happy-dom
import { renderToStaticMarkup } from "react-dom/server";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import type { ProposalView } from "../convex/proposals";
import { ProposalCard } from "./ProposalCard";

import type { DecisionView } from "./useConversation";

test.each(["accept", "decline"] as const)(
  "presents the %s decision, saving status and focused outcome",
  async (decision) => {
    const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    const onDecide = vi.fn();
    const proposal: ProposalView = {
      id: "proposal" as Id<"proposals">,
      state: "pending",
      reason: "Fits your schedule",
      change: {
        kind: "createWeek",
        week: "2026-W51",
        activities: [
          {
            type: "Walk",
            minutes: 30,
            date: null,
            localTime: "07:30",
            schedule: "Before work",
            intensity: "easy",
            fallback: { condition: "rain", type: "Dance", minutes: 15 },
          },
        ],
      },
    };
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    try {
      const show = (decision?: DecisionView, card = proposal) =>
        act(async () =>
          root.render(
            <ProposalCard
              proposal={card}
              onDecide={onDecide}
              decision={decision}
            />,
          ),
        );
      await show();
      for (const text of [
        proposal.reason,
        "Walk",
        "Before work",
        "rain",
        "Dance",
        "15",
      ]) {
        expect(container.textContent).toContain(text);
      }
      const week = container.querySelector('time[datetime="2026-W51"]')!;
      const time = container.querySelector('time[datetime="07:30"]')!;
      expect(week.textContent).not.toBe("2026-W51");
      expect(time.textContent).not.toBe("07:30");
      const button = Array.from(container.querySelectorAll("button")).find(
        (b) => b.textContent?.toLowerCase() === decision,
      )!;
      const outcome = container.querySelector('[role="status"]');
      expect(outcome?.textContent).toBe("");
      button.focus();
      await act(async () => button.click());
      expect(onDecide).toHaveBeenCalledExactlyOnceWith(decision);
      await show({ state: "saving" });
      expect(document.activeElement).toBe(button);
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(outcome?.textContent).toBe("Saving proposal decision…");
      if (decision === "accept") {
        await show({ state: "saving" }, { ...proposal, state: "stale" });
        expect(container.querySelector("button")).toBeNull();
        expect(outcome?.textContent).toBe(
          "The facts changed. Ask Coach Jack for a fresh review.",
        );
        expect(onDecide).toHaveBeenCalledTimes(1);
        expect(document.activeElement).toBe(outcome);
      }
      await show(
        { state: decision === "accept" ? "applied" : "declined" },
        { ...proposal, state: "stale" },
      );
      expect(container.querySelector("button")).toBeNull();
      expect(document.activeElement).toBe(outcome);
      expect(outcome?.textContent).toMatch(
        decision === "accept" ? /Plan updated/ : /declined/i,
      );
    } finally {
      await act(async () => root.unmount());
      container.remove();
      Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
    }
  },
);

test.each(["uncertain", "failed"] as const)(
  "a focused choice moves to the visible %s failure",
  async (state) => {
    const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    const proposal: ProposalView = {
      id: "proposal" as Id<"proposals">,
      state: "pending",
      reason: "A schedule change",
      change: {
        kind: "skipActivity",
        plannedId: "planned" as Id<"plannedActivities">,
      },
    };
    const onDecide = vi.fn();
    const retry = vi.fn();
    const show = (decision?: DecisionView) =>
      act(async () =>
        root.render(
          <ProposalCard
            proposal={proposal}
            onDecide={onDecide}
            decision={decision}
          />,
        ),
      );
    try {
      await show();
      const status = container.querySelector('[role="status"]');
      const accept =
        container.querySelector<HTMLButtonElement>("article button")!;
      expect(accept.textContent).toBe("Accept");
      accept.focus();
      await act(async () => accept.click());
      await show({ state: "saving" });
      await show(state === "uncertain" ? { state, retry } : { state });
      expect(document.activeElement).toBe(status);
      expect(status?.textContent).toBe("Couldn’t confirm the decision.");
      expect(container.querySelector('[role="alert"]')).toBe(status);
      if (state === "uncertain") {
        const button =
          container.querySelector<HTMLButtonElement>("article button")!;
        button.focus();
        await act(async () => button.click());
        await show({ state: "saving" });
        expect(document.activeElement).toBe(status);
        expect(status?.textContent).toBe("Saving proposal decision…");
      }
    } finally {
      await act(async () => root.unmount());
      container.remove();
      Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
    }
  },
);

test("uncertainty offers one explicit retry without stealing focus", async () => {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const onDecide = vi.fn();
  const proposal: ProposalView = {
    id: "proposal" as Id<"proposals">,
    state: "pending",
    reason: "This fits your schedule",
    change: {
      kind: "skipActivity",
      plannedId: "planned" as Id<"plannedActivities">,
    },
  };
  const retry = vi.fn();
  try {
    const show = (decision: DecisionView) =>
      act(async () =>
        root.render(
          <>
            <ProposalCard
              decision={decision}
              onDecide={onDecide}
              proposal={proposal}
            />
            <button type="button" id="another-control">
              Another control
            </button>
          </>,
        ),
      );
    await show({ state: "uncertain", retry });
    const button =
      container.querySelector<HTMLButtonElement>("article button")!;
    expect(button.textContent).toBe("Retry decision");
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Couldn’t confirm the decision.",
    );
    await act(async () => button.click());
    expect(retry).toHaveBeenCalledTimes(1);
    const other =
      container.querySelector<HTMLButtonElement>("#another-control")!;
    other.focus();
    await show({ state: "applied" });
    expect(container.querySelector("article button")).toBeNull();
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      "Plan updated.",
    );
    expect(document.activeElement).toBe(other);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
});

test("renders a structured review and explains which revision fields are removed", async () => {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    const proposal = {
      id: "proposal",
      state: "pending",
      reason: "Flexible timing",
      context: ["Planned · 2026-12-18 · 07:30 · Walk"],
      review: [
        {
          label: "Planned",
          day: { date: "2026-12-18" },
          clockTime: "07:30",
          details: ["Walk"],
        },
      ],
      change: {
        kind: "reviseActivity",
        plannedId: "planned",
        patch: { localTime: null, fallback: null },
      },
    } as unknown as ProposalView;
    await act(async () =>
      root.render(<ProposalCard onDecide={vi.fn()} proposal={proposal} />),
    );
    expect(container.textContent).toContain("Remove time");
    expect(container.textContent).toContain("Remove fallback");
    const line = container.querySelector(".proposal-context")!;
    expect(line.querySelector("strong")?.textContent).toBe("Planned");
    expect(
      line.querySelector('time[datetime="2026-12-18"]')?.textContent,
    ).toBeTruthy();
    expect(
      line.querySelector('time[datetime="07:30"]')?.textContent,
    ).toBeTruthy();
    expect(line.textContent).not.toContain("2026-12-18");

    await act(async () =>
      root.render(
        <ProposalCard
          onDecide={vi.fn()}
          proposal={{ ...proposal, review: undefined }}
        />,
      ),
    );
    expect(container.querySelector(".proposal-context")?.textContent).toBe(
      "Planned · 2026-12-18 · 07:30 · Walk",
    );
  } finally {
    await act(async () => root.unmount());
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
});

test.each([
  [
    "unskipActivity",
    "Restore this planned activity. Its status will be unknown.",
  ],
  [
    "unlinkActivity",
    "Remove this link. The completed activity and its minutes stay saved.",
  ],
  [
    "reconsiderSubstitution",
    "Count this completed activity toward the plan and clear the previous refusal. This replaces any previous link. Completed activities stay saved.",
  ],
] as const)("reviews and submits %s", async (kind, copy) => {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const onDecide = vi.fn();
  const plannedId = "planned" as Id<"plannedActivities">;
  const activityId = "activity" as Id<"activities">;
  const proposal: ProposalView = {
    id: "proposal" as Id<"proposals">,
    state: "pending",
    reason: "Correct the record",
    change:
      kind === "unskipActivity"
        ? { kind, plannedId }
        : kind === "reconsiderSubstitution"
          ? {
              kind,
              plannedId,
              activityId,
              declineId: "decline" as Id<"declinedSubstitutions">,
            }
          : { kind, plannedId, activityId },
    review: [
      { label: "Planned", day: { date: "2026-12-18" }, details: ["Walk"] },
      ...(kind !== "unskipActivity"
        ? [
            {
              label:
                kind === "unlinkActivity"
                  ? "Currently linked to Entry #3"
                  : "Completed · Entry #3",
              day: { date: "2026-12-19" },
              details: ["Dance", "25 min"],
            },
          ]
        : []),
    ],
  };
  try {
    await act(async () =>
      root.render(<ProposalCard onDecide={onDecide} proposal={proposal} />),
    );
    expect(
      Array.from(container.querySelectorAll("p"), (p) => p.textContent),
    ).toContain(copy);
    expect(
      Array.from(
        container.querySelectorAll(".proposal-context strong"),
        (line) => line.textContent,
      ),
    ).toEqual(
      kind === "unlinkActivity"
        ? ["Planned", "Currently linked to Entry #3"]
        : kind === "reconsiderSubstitution"
          ? ["Planned", "Completed · Entry #3"]
          : ["Planned"],
    );
    const accept = Array.from(container.querySelectorAll("button")).find(
      (button) =>
        button.textContent ===
        (kind === "reconsiderSubstitution" ? "Reconsider and count" : "Accept"),
    );
    expect(accept).toBeDefined();
    await act(async () => accept!.click());
    expect(onDecide).toHaveBeenCalledExactlyOnceWith("accept");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
});

test("reviews weekly targets and fallback criteria without inventing minutes", () => {
  const proposal: ProposalView = {
    id: "proposal" as Id<"proposals">,
    state: "pending",
    reason: "After work",
    change: {
      kind: "addActivity",
      week: "2026-W51",
      activity: {
        type: "Call",
        schedule: "",
        date: null,
        pillar: "connection",
        times: 3,
        criteria: { kind: "done" },
        fallback: {
          condition: "late",
          type: "Text",
          criteria: { kind: "done" },
        },
      },
    },
  };
  const html = renderToStaticMarkup(
    <ProposalCard proposal={proposal} onDecide={vi.fn()} />,
  );
  expect(html).toContain("3 times");
  expect(html).toContain("Text");
  expect(html).not.toMatch(/undefined| min/);
});
