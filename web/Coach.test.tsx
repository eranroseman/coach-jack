// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { ACTIVITY_RECEIPT_BATCH_SIZE } from "../convex/domain/activityLimits";
import type { RecordId } from "../convex/records";
import App from "./App";
import { Coach } from "./Coach";

const send = vi.fn();
const removed = new Set<string>();
const watch = vi.fn(
  (
    input: Record<
      string,
      { args: { turnId?: string; activityIds?: string[] } }
    >,
  ) =>
    Object.fromEntries(
      Object.entries(input).map(([name, { args }]) => [
        name,
        args.activityIds
          ? (historyError ?? args.activityIds.filter((id) => removed.has(id)))
          : observed,
      ]),
    ),
);
const viewer = { status: "admitted" };
let consentVersion: number | null;
let record: { recordId: string; timeZone: string } | null;
let deletionStatus: "deleting" | null;
const queries = vi.fn((name: string) => {
  if (name === "pilot:viewer") return viewer;
  if (name === "records:deletionStatus") return deletionStatus;
  if (name === "records:current")
    return {
      record,
      consentVersion,
      selection: {
        model: "openai/gpt-6-luna",
        providers: ["amazon-bedrock", "azure", "google-vertex"],
      },
    };
});
vi.mock("convex/react", () => ({
  useQueries: (input: Parameters<typeof watch>[0]) => watch(input),
  useAction: () => send,
  useMutation: () => vi.fn(),
  usePaginatedQuery: () => ({
    results: [],
    status: "Exhausted",
    loadMore: vi.fn(),
  }),
  useConvexAuth: () => ({ isAuthenticated: true }),
  useQuery: (query: Parameters<typeof getFunctionName>[0], args: unknown) =>
    args === "skip" ? undefined : queries(getFunctionName(query)),
}));
vi.mock("@convex-dev/auth/react", () => ({
  useAuthActions: () => ({ signOut: vi.fn() }),
}));
vi.mock("@convex-dev/auth/methods/google/react", () => ({
  useSignInWithGoogle: () => ({}),
  useOauth: () => ({}),
}));

const saved = { activityId: "a", status: "saved" };
const proposal = {
  id: "p",
  state: "pending",
  reason: "More daylight",
  change: { kind: "skipActivity" },
};
const completed = { state: "complete", receipts: [saved], proposal };
const reply = { text: "Original answer", receipts: [saved], proposal };
let observed: unknown;
let historyError: Error | undefined;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.history.replaceState(null, "", "/");
  send.mockReset();
  removed.clear();
  historyError = undefined;
  watch.mockClear();
  queries.mockClear();
  viewer.status = "admitted";
  consentVersion = 1;
  record = { recordId: "r", timeZone: "America/Chicago" };
  deletionStatus = null;
  observed = null;
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function updateView(update: () => void) {
  await act(async () => update());
  await act(() => vi.dynamicImportSettled());
}

function render(version: number | null = 1, record = "r", active = true) {
  return updateView(() =>
    root.render(
      <Coach
        recordId={record as RecordId}
        consentVersion={version}
        active={active}
      />,
    ),
  );
}

function click(label: string) {
  return updateView(() =>
    [...container.querySelectorAll("button")]
      .find((b) => b.textContent === label)!
      .click(),
  );
}

function navigate(label: string) {
  return updateView(() =>
    [...container.querySelectorAll<HTMLAnchorElement>(".record-nav a")]
      .find((link) => link.textContent === label)!
      .click(),
  );
}

function renderApp() {
  return updateView(() => root.render(<App />));
}

async function submit(text = "First message") {
  container.querySelector("textarea")!.value = text;
  await click("Send");
}

function deferredReply() {
  let resolve!: (value: typeof reply) => void;
  let reject!: (error: Error) => void;
  send.mockReturnValueOnce(
    new Promise<typeof reply>((done, fail) => {
      resolve = done;
      reject = fail;
    }),
  );
  return { resolve, reject };
}

test("retry before reservation uses the same request and replacement clears the conversation", async () => {
  send
    .mockRejectedValueOnce(new Error("sensitive"))
    .mockResolvedValueOnce(reply);
  await render();
  await submit();
  expect(container.textContent).not.toContain("sensitive");
  await click("Retry");
  expect(send.mock.calls[0][0].sequence).toBe(1);
  expect(send.mock.calls[1][0]).toEqual(send.mock.calls[0][0]);
  expect(container.textContent).toContain("Original answer");
  expect(container.textContent).toContain("Activity saved");
  expect(container.textContent).toContain("More daylight");
  await render(1, "second");
  expect(container.textContent).not.toMatch(
    /First message|Original answer|More daylight|Activity saved/,
  );
  expect(watch).toHaveBeenLastCalledWith({});
});

test("a chat starter fills an editable draft without sending or overwriting an existing message", async () => {
  await render();
  const input = container.querySelector("textarea")!;
  expect(container.querySelector(".coach-intro")?.textContent).toMatch(
    /how you’d like to be more active/,
  );
  expect(container.querySelector(".coach-data-note")?.textContent).toMatch(
    /closing this tab clears this chat/,
  );
  expect(
    input.closest("form")?.querySelector(".coach-starters"),
  ).not.toBeNull();
  input.value = "I already have a question";
  await click("Plan my week");
  expect(input.value).toBe("I already have a question");
  const choice = Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent === "Use starter",
  )!;
  expect(document.activeElement).toBe(choice);
  expect(input.getAttribute("aria-describedby")).toBe(
    choice.getAttribute("aria-describedby"),
  );
  expect(
    document.getElementById(choice.getAttribute("aria-describedby")!)
      ?.textContent,
  ).toMatch(/already have a draft/);
  await click("Use starter");
  expect(input.value).toBe("Can we make a plan for this week?");
  expect(document.activeElement).toBe(input);
  expect(send).not.toHaveBeenCalled();
});

test("sending focuses the response and keeps the reply and receipts before the jump actions", async () => {
  const pending = deferredReply();
  await render();
  await submit("   ");
  const input = container.querySelector("textarea")!;
  expect(input.value).toBe("   ");
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(document.activeElement).toBe(input);
  expect(send).not.toHaveBeenCalled();
  await submit();
  const response = container.querySelector(".chat-response")!;
  expect(document.activeElement).toBe(response);
  expect(response.querySelector('[role="status"]')?.textContent).toMatch(
    /Waiting for Coach Jack/,
  );
  await act(async () => pending.resolve(reply));
  expect(document.activeElement).toBe(response);
  expect(response.previousElementSibling?.getAttribute("data-author")).toBe(
    "user",
  );
  expect(response.firstElementChild?.getAttribute("data-author")).toBe(
    "assistant",
  );
  expect(response.querySelector(".chat-receipt")?.textContent).toBe(
    "Activity saved.",
  );
  expect(response.nextElementSibling?.className).toBe("chat-jumps");
  expect(container.querySelector(".coach-intro")).toBeNull();
  expect(container.querySelector(".coach-starters")).toBeNull();
  await click("Review proposal");
  expect(document.activeElement).toBe(
    container.querySelector(".chat-proposal"),
  );
  await click("Write a reply");
  expect(document.activeElement).toBe(input);
  expect(input.getAttribute("aria-describedby")).toBe("proposal-warning");
});

test("weekly data opens on demand, navigation keeps the chat and signing out discards it", async () => {
  send.mockResolvedValueOnce(reply);
  await renderApp();
  expect(queries).not.toHaveBeenCalledWith("weekly:get");
  await submit();
  const input = container.querySelector("textarea")!;
  input.value = "private draft";
  await click("Log activity");
  expect(queries).toHaveBeenCalledWith("weekly:get");
  expect(window.location.hash).toBe("#this-week");
  expect(container.querySelectorAll("#this-week-heading")).toHaveLength(1);
  const activityType =
    container.querySelector<HTMLInputElement>('input[name="type"]')!;
  expect(document.activeElement).toBe(activityType);
  activityType.value = "Walk";
  queries.mockClear();
  await navigate("Coach");
  expect(queries).not.toHaveBeenCalledWith("weekly:get");
  expect(
    container.querySelector("#this-week-heading")?.closest("[hidden]"),
  ).not.toBeNull();
  expect(container.querySelector("textarea")!.value).toBe("private draft");
  expect(container.textContent).toContain("Original answer");
  expect(send).toHaveBeenCalledTimes(1);
  await navigate("Week");
  expect(queries).toHaveBeenCalledWith("weekly:get");
  expect(container.querySelectorAll("#this-week-heading")).toHaveLength(1);
  expect(
    container.querySelector<HTMLInputElement>('input[name="type"]')!.value,
  ).toBe("Walk");
  viewer.status = "signedOut";
  await renderApp();
  expect(container.querySelector("textarea")).toBeNull();
  window.history.replaceState(null, "", "/");
  viewer.status = "admitted";
  await renderApp();
  expect(container.querySelector("textarea")!.value).toBe("");
});

test("another device renewing consent starts fresh chat without interrupting direct logging", async () => {
  send
    .mockResolvedValueOnce(reply)
    .mockResolvedValueOnce({ text: "Fresh reply", receipts: [] });
  await renderApp();
  await submit();
  container.querySelector("textarea")!.value = "Old draft";
  consentVersion = null;
  await renderApp();
  expect(container.querySelector("textarea")).toBeNull();
  expect(container.textContent).toContain("Agree and continue chatting");
  expect(container.textContent).toContain("More daylight");
  await click("Log activity");
  expect(window.location.hash).toBe("#this-week");
  const draft =
    container.querySelector<HTMLInputElement>('input[name="type"]')!;
  draft.value = "Walk";
  consentVersion = 2;
  await renderApp();
  expect(
    container.querySelector<HTMLInputElement>('input[name="type"]')!.value,
  ).toBe("Walk");
  await navigate("Coach");
  expect(container.textContent).toContain("Original answer");
  expect(
    container.querySelector(".conversation-boundary")?.textContent,
  ).toContain("New conversation");
  expect(container.querySelector("textarea")!.value).toBe("");
  expect(send).toHaveBeenCalledTimes(1);
  await submit("New message");
  expect(send.mock.calls[1][0]).toMatchObject({
    consentVersion: 2,
    conversationId: send.mock.calls[0][0].conversationId,
    sequence: 2,
    messages: [{ role: "user", content: "New message" }],
  });
});

test("the App confirms record deletion before offering to start a new record", async () => {
  await renderApp();
  record = null;
  deletionStatus = "deleting";
  await renderApp();
  expect(container.querySelector('[role="status"]')?.textContent).toMatch(
    /deletion in progress/i,
  );
  expect(container.textContent).not.toContain("Start my coaching record");

  deletionStatus = null;
  await renderApp();
  expect(container.querySelector('[role="status"]')?.textContent).toMatch(
    /coaching record.*deleted/i,
  );
  expect(container.textContent).toContain("Start my coaching record");
});

test("observes on first send, shows early receipts and merges removals before a late reply", async () => {
  const pending = deferredReply();
  await render();
  await submit();
  const { messages, consentVersion, sequence, ...turn } = send.mock.calls[0][0];
  expect(consentVersion).toBe(1);
  expect(sequence).toBe(1);
  expect(Object.values(watch.mock.calls.at(-1)![0])).toEqual([
    { query: expect.anything(), args: turn },
  ]);
  expect(container.textContent).not.toContain("Retry");
  observed = { state: "running", receipts: [saved] };
  await render();
  expect(container.textContent).toContain("Activity saved.");
  expect(container.textContent).not.toContain("More daylight");
  observed = completed;
  await render();
  expect(container.textContent).toContain("More daylight");
  observed = { ...completed, receipts: [{ ...saved, status: "removed" }] };
  await render();
  await act(async () => pending.resolve(reply));
  expect(container.querySelectorAll(".chat-receipt")).toHaveLength(1);
  expect(container.textContent).toContain("Activity removed.");
  expect(container.querySelectorAll('[data-author="assistant"]')).toHaveLength(
    1,
  );
  expect(container.textContent).toContain("Original answer");
  expect(send).toHaveBeenCalledTimes(1);
});

test.each(["complete", "failed"])(
  "stop and resume recover a %s turn without a third send",
  async (state) => {
    send
      .mockRejectedValueOnce(new Error("lost"))
      .mockResolvedValueOnce({ pending: true, receipts: [saved] });
    await render();
    await submit();
    await click("Retry");
    const subscription = watch.mock.calls.at(-1)![0];
    expect(container.textContent).toContain("Activity saved.");
    await click("Stop waiting");
    expect(watch).toHaveBeenLastCalledWith({});
    expect(container.textContent).toContain("Activity saved.");
    observed = { ...completed, state };
    await click("Resume waiting");
    expect(watch).toHaveBeenLastCalledWith(subscription);
    expect(container.textContent).toContain("More daylight");
    expect(container.textContent).toContain("original reply");
    expect(container.querySelectorAll(".chat-receipt")).toHaveLength(1);
    expect(send).toHaveBeenCalledTimes(2);
  },
);

test("keyboard focus follows retry, pause, resume and the arriving reply", async () => {
  send.mockRejectedValueOnce(new Error("lost"));
  const answer = deferredReply();
  await render();
  await submit();
  const control = [...container.querySelectorAll("button")].find(
    (element) => element.textContent === "Retry",
  )!;
  control.focus();
  await click("Retry");
  expect(document.activeElement).toBe(control);
  expect(control.textContent).toBe("Stop waiting");
  await click("Stop waiting");
  expect(document.activeElement).toBe(control);
  expect(control.textContent).toBe("Resume waiting");
  await click("Resume waiting");
  expect(document.activeElement).toBe(control);
  await act(async () => answer.resolve(reply));
  expect(document.activeElement).toBe(
    container.querySelector(".chat-response"),
  );
  expect(control.isConnected).toBe(false);
  const [first, retry] = send.mock.calls.map(([request]) => request);
  expect(retry).toBe(first);
});

test("an arriving reply leaves focus where the person moved it", async () => {
  const answer = deferredReply();
  await render();
  await submit();
  const input = container.querySelector("textarea")!;
  input.focus();
  await act(async () => answer.resolve(reply));
  expect(document.activeElement).toBe(input);
});

test("a dropped response after a committed save recovers without retrying", async () => {
  const pending = deferredReply();
  await render();
  await submit();
  observed = { state: "running", receipts: [saved] };
  await render();
  await act(async () => pending.reject(new Error("lost")));
  expect(container.textContent).toContain("Activity saved.");
  observed = completed;
  await render();
  expect(container.textContent).toContain("original reply");
  expect(container.textContent).toContain("More daylight");
  expect(send).toHaveBeenCalledTimes(1);
});

test("revocation clears protected text and results, including late replies", async () => {
  const pending = deferredReply();
  await render();
  await submit();
  observed = completed;
  await render();
  observed = new Error("private access error");
  await render();
  await act(async () => pending.resolve(reply));
  expect(watch).toHaveBeenLastCalledWith({});
  expect(container.textContent).not.toMatch(
    /First message|Original answer|More daylight|Activity saved|Retry|private access/,
  );
  expect(container.querySelector("textarea")).toBeNull();
});

test("renewal keeps the card and earlier text visible, while new messages begin fresh in tab order", async () => {
  send
    .mockResolvedValueOnce(reply)
    .mockRejectedValueOnce(new ConvexError("CONSENT_REQUIRED"))
    .mockResolvedValueOnce({ text: "Fresh answer", receipts: [] });
  await render();
  await submit();
  await submit("Second message");
  const first = send.mock.calls[0][0];
  expect(send.mock.calls[1][0].messages).toEqual([
    ...first.messages,
    { role: "assistant", content: reply.text },
    { role: "user", content: "Second message" },
  ]);
  expect(container.textContent).not.toContain("Retry");
  await render(null);
  expect(container.textContent).toContain("First message");
  expect(container.textContent).toContain("Original answer");
  expect(container.textContent).toContain("More daylight");
  await render(2);
  expect(send).toHaveBeenCalledTimes(2);
  expect(container.textContent).toContain("More daylight");
  await submit("Fresh start");
  expect(send.mock.calls[2][0]).toMatchObject({
    consentVersion: 2,
    conversationId: first.conversationId,
    sequence: 3,
    messages: [{ role: "user", content: "Fresh start" }],
  });
  expect(container.textContent).not.toContain("More daylight");
});

test("renewal during a lost request never resubmits stale text", async () => {
  send.mockRejectedValueOnce(new Error("lost"));
  await render();
  await submit();
  expect(container.textContent).toContain("Retry");
  await render(null);
  expect(container.textContent).not.toContain("Retry");
  observed = { ...completed, state: "failed" };
  await render(null);
  expect(container.textContent).toContain("More daylight");
  expect(container.textContent).toContain("Activity saved.");
  await render(2);
  expect(container.textContent).not.toContain("Retry");
  expect(send).toHaveBeenCalledTimes(1);
});

test("resuming a stopped watch while consent is pending only reads saved results", async () => {
  const pending = deferredReply();
  await render();
  await submit();
  await click("Stop waiting");
  await act(async () => pending.reject(new Error("lost")));
  await render(null);
  observed = { ...completed, state: "failed" };
  await click("Resume waiting");
  expect(container.textContent).toContain("Activity saved.");
  expect(container.textContent).toContain("More daylight");
  expect(container.textContent).not.toContain("Retry");
  expect(send).toHaveBeenCalledTimes(1);
});

test("a late response from a superseded turn cannot overwrite the latest reply", async () => {
  const pending = deferredReply();
  await render();
  await submit();
  observed = completed;
  await render();
  observed = null;
  send.mockResolvedValueOnce({ text: "Latest answer", receipts: [] });
  await submit("Next message");
  await act(async () => pending.resolve(reply));
  expect(container.textContent).toContain("Latest answer");
  expect(container.textContent).not.toMatch(/Original answer|More daylight/);
});

test("a recovered duplicate shows the saved results and never treats a notice as a reply", async () => {
  send
    .mockRejectedValueOnce(new Error("lost"))
    .mockResolvedValueOnce({
      ...reply,
      recovered: true,
      text: "Recovery notice",
    })
    .mockResolvedValueOnce({ text: "Fresh answer", receipts: [] });
  await render();
  await submit();
  await click("Retry");
  expect(container.textContent).toContain("original reply");
  expect(container.textContent).toContain("More daylight");
  expect(container.querySelector('[data-author="assistant"]')).toBeNull();
  await submit("Follow-up");
  expect(send.mock.calls[2][0].messages).toEqual([
    { role: "user", content: "Follow-up" },
  ]);
});

test("a consent change during inference keeps committed results and ignores a late reply", async () => {
  const pending = deferredReply();
  await render();
  await submit();
  await render(2);
  await updateView(() => pending.resolve(reply));
  expect(container.textContent).toContain("First message");
  expect(container.textContent).toContain("More daylight");
  expect(container.textContent).toContain("Activity saved.");
  expect(container.textContent).not.toContain("Original answer");
  expect(send).toHaveBeenCalledTimes(1);
});

test("an interrupted reply preserves committed results while the consent notice refreshes", async () => {
  send.mockResolvedValueOnce({ ...reply, interrupted: true });
  await render();
  await submit();
  expect(container.textContent).toContain("Chat settings changed");
  expect(container.textContent).toContain("More daylight");
  expect(container.textContent).toContain("Activity saved.");
  expect(container.textContent).not.toMatch(/Retry|Original answer/);
});

test("stopping the first watch keeps receipts and lets the person start a new turn", async () => {
  const pending = deferredReply();
  await render();
  await submit();
  observed = { state: "running", receipts: [saved] };
  await render();
  await click("Stop waiting");
  expect(watch).toHaveBeenLastCalledWith({});
  expect(container.textContent).toContain("Activity saved.");
  observed = null;
  send.mockResolvedValueOnce({ text: "Next answer", receipts: [] });
  await submit("New message");
  expect(send.mock.calls[1][0].messages).toEqual([
    { role: "user", content: "New message" },
  ]);
  await act(async () => pending.resolve(reply));
  expect(container.textContent).toContain("Next answer");
  expect(container.textContent).not.toMatch(/Original answer|More daylight/);
});

test("a new send takes the next sequence even when the previous watch stopped before reservation", async () => {
  const pending = deferredReply();
  await render();
  await submit();
  await click("Stop waiting");
  send.mockResolvedValueOnce({ text: "Next answer", receipts: [] });
  await submit("Another message");
  const [first, next] = send.mock.calls.map(([request]) => request);
  expect(first.sequence).toBe(1);
  expect(next).toMatchObject({
    conversationId: first.conversationId,
    sequence: 2,
  });
  expect(next.turnId).not.toBe(first.turnId);
  await act(async () => pending.reject(new ConvexError("STALE_TURN")));
  expect(container.textContent).toContain("Next answer");
  expect(container.textContent).not.toContain("Retry");
});

test("historical receipts share a watch and pause away from Coach while a current turn continues", async () => {
  const second = { activityId: "b", status: "saved" };
  const third = { activityId: "c", status: "saved" };
  send
    .mockResolvedValueOnce({ ...reply, receipts: [saved, second] })
    .mockResolvedValueOnce({ text: "Earlier answer", receipts: [third] });
  await render();
  await submit();
  await submit("Earlier message");
  const pending = deferredReply();
  await submit("Next message");
  const currentId = send.mock.calls[2][0].turnId;
  const watches = () =>
    Object.values(watch.mock.calls.at(-1)![0]).map(({ args }) => args);
  const currentWatch = expect.objectContaining({ turnId: currentId });
  const historicalWatch = (activityIds: string[]) =>
    expect.objectContaining({ activityIds });
  expect(watches()).toEqual([currentWatch, historicalWatch(["a", "b", "c"])]);
  removed.add(saved.activityId);
  observed = { state: "running", receipts: [] };
  await render(1, "r", false);
  expect(watches()).toEqual([currentWatch]);
  expect(container.textContent).not.toContain("Activity removed.");
  await render();
  expect(watches()).toEqual([currentWatch, historicalWatch(["b", "c"])]);
  const subscriptions = watch.mock.calls.at(-1)![0];
  await render();
  expect(watch.mock.calls.at(-1)![0]).toBe(subscriptions);
  expect(container.textContent).not.toContain("More daylight");
  expect(container.textContent).toContain("Activity saved.");
  expect(container.textContent).toContain("Activity removed.");
  const [firstTurn, secondTurn, latestTurn] =
    container.querySelectorAll(".chat-turn");
  expect(firstTurn.querySelectorAll(".chat-receipt")).toHaveLength(2);
  expect(secondTurn.querySelectorAll(".chat-receipt")).toHaveLength(1);
  expect(latestTurn.querySelector(".chat-receipt")).toBeNull();
  await click("Stop waiting");
  expect(watches()).toEqual([historicalWatch(["b", "c"])]);
  removed.add(second.activityId);
  removed.add(third.activityId);
  await render();
  expect(watches()).toEqual([]);
  expect(container.textContent).not.toContain("Activity saved.");
  expect(container.querySelectorAll(".chat-receipt")).toHaveLength(3);
  await click("Resume waiting");
  expect(watches()).toEqual([currentWatch]);
  await act(async () =>
    pending.resolve({ ...reply, text: "Latest answer", receipts: [] }),
  );
  expect(send).toHaveBeenCalledTimes(3);
});

test("losing access on an earlier receipt watch clears chat and cancels all watches", async () => {
  send
    .mockResolvedValueOnce(reply)
    .mockResolvedValueOnce({ text: "Latest answer", receipts: [] });
  await render();
  await submit();
  await submit("Next message");
  historyError = new Error("Access revoked");
  await render();
  expect(watch).toHaveBeenLastCalledWith({});
  expect(container.textContent).not.toMatch(
    /Latest answer|Original answer|Activity saved|Access revoked/,
  );
  expect(container.querySelector("textarea")).toBeNull();
});

test("a long receipt history uses bounded batches", async () => {
  const activityIds = Array.from(
    { length: ACTIVITY_RECEIPT_BATCH_SIZE + 1 },
    (_, index) => `fixture-${index}`,
  );
  send
    .mockResolvedValueOnce({
      text: "Fictional receipts",
      receipts: activityIds.map((activityId) => ({
        activityId,
        status: "saved",
      })),
    })
    .mockResolvedValueOnce({ text: "Following reply", receipts: [] });
  await render();
  await submit();
  await submit("Next");
  const history = Object.values(watch.mock.calls.at(-1)![0]).flatMap(
    ({ args }) => (args.activityIds ? [args.activityIds] : []),
  );
  expect(history).toEqual([
    activityIds.slice(0, ACTIVITY_RECEIPT_BATCH_SIZE),
    activityIds.slice(ACTIVITY_RECEIPT_BATCH_SIZE),
  ]);
});

test("long chat uses recent complete exchanges while earlier messages stay available", async () => {
  send.mockResolvedValue({ text: "Fixture reply", receipts: [] });
  await render();
  for (let turn = 1; turn <= 33; turn++) {
    await submit(`Fixture message ${turn}.`);
  }

  const latest = send.mock.calls.at(-1)![0];
  expect(latest.messages).toHaveLength(25);
  expect(latest.messages[0].content).toBe("Fixture message 21.");
  expect(latest.messages.at(-1).content).toBe("Fixture message 33.");
  expect(container.querySelectorAll(".chat-turn")).toHaveLength(30);
  expect(container.textContent).not.toContain("Fixture message 1.");

  await click("Show earlier messages");
  expect(container.querySelectorAll(".chat-turn")).toHaveLength(33);
  expect(document.activeElement?.textContent).toContain("Fixture message 1.");

  await submit("Long fixture message. ".repeat(1_300));
  expect(send.mock.calls.at(-1)![0].messages).toEqual([
    { role: "user", content: "Long fixture message. ".repeat(1_300).trim() },
  ]);
  expect(container.textContent).toContain("Fixture message 1.");
});

test("a failed response is shown but excluded from the next model request", async () => {
  send
    .mockResolvedValueOnce({
      failed: true,
      text: "Could not finish",
      receipts: [],
    })
    .mockResolvedValueOnce({ text: "Next answer", receipts: [] });
  await render();
  await submit("Failed text");
  expect(container.textContent).toContain("Could not finish");
  await submit("Next text");
  expect(send.mock.calls[1][0].messages).toEqual([
    { role: "user", content: "Next text" },
  ]);
});

test("a proposal removes deleted activity details even when an older action result arrives late", async () => {
  const pending = deferredReply();
  const oldProposal = {
    ...proposal,
    context: ["Deleted activity private detail"],
  };
  await render();
  await submit();
  observed = { ...completed, proposal: oldProposal };
  await render();
  expect(container.textContent).toContain("Deleted activity private detail");
  observed = {
    ...completed,
    proposal: { ...oldProposal, state: "stale", context: [] },
  };
  await render();
  const assertStale = () => {
    expect(
      container.querySelector(".proposal [role=status]")?.textContent,
    ).toBe("The facts changed. Ask Coach Jack for a fresh review.");
    expect(container.querySelector(".proposal button")).toBeNull();
    expect(container.querySelector("#proposal-warning")).toBeNull();
  };
  assertStale();
  expect(container.textContent).not.toContain(
    "Deleted activity private detail",
  );
  await act(async () => pending.resolve({ ...reply, proposal: oldProposal }));
  assertStale();
  expect(container.textContent).not.toContain(
    "Deleted activity private detail",
  );
});
