// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import type { ProposalReceipt, ProposalView } from "../convex/proposals";
import { ProposalCard } from "./ProposalCard";

const respond = vi.fn();
vi.mock("convex/react", () => ({ useMutation: () => respond }));

test.each(["accept", "decline"] as const)(
  "sends only the stored proposal ID and %s decision",
  async (decision) => {
    const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    const recordId = "record" as Id<"records">;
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
      let resolve!: (receipt: ProposalReceipt) => void;
      respond.mockClear().mockReturnValueOnce(
        new Promise<ProposalReceipt>((complete) => {
          resolve = complete;
        }),
      );
      await act(async () =>
        root.render(<ProposalCard recordId={recordId} proposal={proposal} />),
      );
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
      await act(async () => {
        button.click();
        button.click();
      });
      expect(respond).toHaveBeenCalledExactlyOnceWith({
        recordId,
        proposalId: proposal.id,
        decision,
      });
      expect(document.activeElement).toBe(button);
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(outcome?.textContent).toBe("Saving proposal decision…");
      if (decision === "accept") {
        await act(async () =>
          root.render(
            <ProposalCard
              recordId={recordId}
              proposal={{ ...proposal, state: "stale" }}
            />,
          ),
        );
        expect(container.querySelector("button")).toBeNull();
        expect(outcome?.textContent).toBe(
          "The facts changed. Ask Coach Jack for a fresh review.",
        );
        expect(respond).toHaveBeenCalledTimes(1);
        expect(document.activeElement).toBe(outcome);
      }
      await act(async () =>
        resolve({
          proposalId: proposal.id,
          state: decision === "accept" ? "stale" : "declined",
        }),
      );
      expect(container.querySelector("button")).toBeNull();
      expect(document.activeElement).toBe(outcome);
      expect(outcome?.textContent).toMatch(
        decision === "accept" ? /review/i : /declined/i,
      );
    } finally {
      await act(async () => root.unmount());
      container.remove();
      Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
    }
  },
);

test("a decision can be retried and completion leaves independent focus alone", async () => {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const recordId = "record" as Id<"records">;
  const proposal: ProposalView = {
    id: "proposal" as Id<"proposals">,
    state: "pending",
    reason: "This fits your schedule",
    change: {
      kind: "skipActivity",
      plannedId: "planned" as Id<"plannedActivities">,
    },
  };
  let resolve!: (receipt: ProposalReceipt) => void;
  try {
    respond
      .mockClear()
      .mockRejectedValueOnce(new Error("Temporary failure"))
      .mockReturnValueOnce(
        new Promise<ProposalReceipt>((complete) => {
          resolve = complete;
        }),
      );
    await act(async () =>
      root.render(
        <>
          <ProposalCard recordId={recordId} proposal={proposal} />
          <button type="button" id="another-control">
            Another control
          </button>
        </>,
      ),
    );
    const accept =
      container.querySelector<HTMLButtonElement>("article button")!;
    accept.focus();
    await act(async () => accept.click());
    expect(document.activeElement).toBe(accept);
    expect(accept.getAttribute("aria-disabled")).toBeNull();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Please try again.",
    );
    await act(async () => accept.click());
    expect(respond).toHaveBeenCalledTimes(2);
    const other =
      container.querySelector<HTMLButtonElement>("#another-control")!;
    other.focus();
    await act(async () =>
      resolve({ proposalId: proposal.id, state: "applied" }),
    );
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
      root.render(
        <ProposalCard
          recordId={"record" as Id<"records">}
          proposal={proposal}
        />,
      ),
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
          recordId={"record" as Id<"records">}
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
  const recordId = "record" as Id<"records">;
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
    respond
      .mockClear()
      .mockResolvedValueOnce({ proposalId: proposal.id, state: "applied" });
    await act(async () =>
      root.render(<ProposalCard recordId={recordId} proposal={proposal} />),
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
    expect(respond).toHaveBeenCalledExactlyOnceWith({
      recordId,
      proposalId: proposal.id,
      decision: "accept",
      reviewedKind: kind,
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
});
