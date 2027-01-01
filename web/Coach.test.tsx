// @vitest-environment happy-dom

import { api, internal } from "../convex/_generated/api";
import { newPilot, startFixtureRecord } from "../convex/test.setup";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { ACTIVITY_RECEIPT_BATCH_SIZE } from "../convex/domain/activityLimits";
import type { Goal, GoalId } from "../convex/goals";
import type { RecordId } from "../convex/records";
import App from "./App";
import { destinationFromLocation, pageFromLocation } from "./recordNavigation";
import { Coach } from "./Coach";

const send = vi.fn(),
  respond = vi.fn(),
  confirm = vi.fn(),
  resume = vi.fn();
const confirmFacts = vi.fn(),
  cancelFacts = vi.fn();
const startRecord = vi.fn();
let chatOff = false;
const ensureCurrent = vi.fn();
const countReview = vi.fn();
const createGoal = vi.fn();
const focusGoal = vi.fn();
const changeGoal = vi.fn();
let goalState: { goals: Goal[]; focusId: GoalId | null; revision: number };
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
          ? historyPending
            ? undefined
            : (historyError ?? args.activityIds.filter((id) => removed.has(id)))
          : name === "save"
            ? observedSave
            : name === "proposal"
              ? observedProposal
              : observed,
      ]),
    ),
);
const viewer = { status: "admitted", verifiedEmail: "uninvited@example.test" };
let authenticated = true;
const signOut = vi.fn();
const signIn = vi.fn();
let consentVersion: number | null;
let record: { recordId: string; timeZone: string } | null;
let deletionStatus: "deleting" | null;
const queries = vi.fn((name: string) => {
  if (name === "weekly:entry")
    return {
      timeZone: "America/Chicago",
      activity: {
        ...draft.activities[0],
        version: 1,
        pillar: "movement",
        entryLabel: "Entry #1",
        id: "a",
        week: "2026-W51",
      },
    };
  if (name === "lifestyleReviews:history") return { due: true, reviews: [] };
  if (name === "goals:list") return goalState;
  if (name === "pilot:viewer") return viewer;
  if (name === "records:deletionStatus") return deletionStatus;
  if (name === "records:current")
    return {
      record,
      consentVersion,
      chatPermission: chatOff
        ? "off"
        : consentVersion === null
          ? "review-required"
          : "on",
      selection: {
        model: "openai/gpt-6-luna",
        providers: ["amazon-bedrock", "azure", "google-vertex"],
      },
    };
});
vi.mock("convex/react", () => ({
  useQueries: (input: Parameters<typeof watch>[0]) => watch(input),
  useAction: (fn: Parameters<typeof getFunctionName>[0]) => {
    switch (getFunctionName(fn)) {
      case "coach:sendTurn":
        return send;
      case "coach:continueAfterSave":
        return resume;
      default:
        return vi.fn();
    }
  },
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(fn) === "records:start"
      ? startRecord
      : getFunctionName(fn) === "coachingFacts:confirm"
        ? confirmFacts
        : getFunctionName(fn) === "coachingFacts:cancel"
          ? cancelFacts
          : getFunctionName(fn) === "coachTurns:confirmActivities"
            ? confirm
            : getFunctionName(fn) === "proposals:respond"
              ? respond
              : getFunctionName(fn) === "goals:create"
                ? createGoal
                : getFunctionName(fn) === "goals:focus"
                  ? focusGoal
                  : getFunctionName(fn) === "goals:change"
                    ? changeGoal
                    : getFunctionName(fn) === "routines:ensureCurrent"
                      ? ensureCurrent
                      : vi.fn(),
  usePaginatedQuery: () => ({
    results: [],
    status: "Exhausted",
    loadMore: vi.fn(),
  }),
  useConvex: () => ({ query: countReview }),
  useConvexAuth: () => ({ isAuthenticated: authenticated }),
  useQuery: (query: Parameters<typeof getFunctionName>[0], args: unknown) =>
    args === "skip" ? undefined : queries(getFunctionName(query)),
}));
vi.mock("@convex-dev/auth/react", () => ({
  useAuthActions: () => ({ signOut }),
}));
vi.mock("@convex-dev/auth/methods/google/react", () => ({
  useSignInWithGoogle: () => ({ signIn }),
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
let observedSave: unknown;
let observedProposal: unknown;
let historyPending = false;
let historyError: Error | undefined;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  observedSave = null;
  observedProposal = null;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.history.replaceState(null, "", "/");
  startRecord.mockReset();
  chatOff = false;
  ensureCurrent.mockReset();
  send.mockReset();
  createGoal.mockReset();
  focusGoal.mockReset();
  goalState = { goals: [], focusId: null, revision: 2 };
  confirm.mockReset();
  confirmFacts.mockReset();
  cancelFacts.mockReset();
  countReview.mockReset();
  respond.mockReset();
  resume.mockReset();
  removed.clear();
  historyError = undefined;
  historyPending = false;
  watch.mockClear();
  queries.mockClear();
  authenticated = true;
  signOut.mockReset();
  signIn.mockReset();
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

function render(
  version: number | null = 1,
  record = "r",
  active = true,
  contextVersion = 0,
) {
  return updateView(() =>
    root.render(
      <Coach
        recordId={record as RecordId}
        consentVersion={version}
        contextVersion={contextVersion}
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
  container.querySelector<HTMLTextAreaElement>(
    "textarea[name=message]",
  )!.value = text;
  await click("Send");
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function deferredReply() {
  const pending = deferred<typeof reply>();
  send.mockReturnValueOnce(pending.promise);
  return pending;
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
  expect(editor()).toBeNull();
  expect(container.textContent).not.toMatch(
    /First message|Original answer|More daylight|Activity saved/,
  );
  expect(watch).toHaveBeenLastCalledWith({});
});

test("all six topics can start a conversation before intake", async () => {
  await render();
  const topicToggle = Array.from(container.querySelectorAll("button")).find(
    (b) => b.textContent === "Choose a topic",
  )!;
  expect(topicToggle.getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector(".coach-starters button")).toBeNull();
  await click("Choose a topic");
  expect(topicToggle.getAttribute("aria-expanded")).toBe("true");
  const topicButtons = Array.from(
    container.querySelectorAll<HTMLButtonElement>(".coach-starters button"),
  );
  expect(topicButtons.map((b) => b.textContent)).toEqual([
    "Physical activity",
    "Nutrition",
    "Sleep",
    "Stress",
    "Social connection",
    "Substance use",
  ]);
  const input = container.querySelector("textarea")!;
  const drafts = new Set<string>();
  for (const button of topicButtons) {
    input.value = "";
    await click(button.textContent!);
    expect(input.readOnly).toBe(false);
    expect(document.activeElement).toBe(input);
    expect(input.value.trim()).not.toBe("");
    drafts.add(input.value);
  }
  expect(drafts.size).toBe(6);
  input.value = "";
  await click("Sleep");
  expect(input.value).toMatch(/sleep/i);
  expect(
    container.querySelectorAll(
      '[name="intensity"], [name="minutes"], [name="repsBySet"]',
    ),
  ).toHaveLength(0);
  expect(send).not.toHaveBeenCalled();
});

test("a chat starter fills an editable draft without sending or overwriting an existing message", async () => {
  await render();
  const input = container.querySelector("textarea")!;
  expect(container.querySelector(".coach-intro")?.textContent).toMatch(
    /Choosing a topic fills an editable draft\./,
  );
  expect(container.querySelector(".coach-data-note")?.textContent).toMatch(
    /closing this tab clears this chat/,
  );
  expect(input.placeholder).toBe("I’d like help fitting a walk into my day.");
  await click("Choose a topic");
  input.value = "I already have a question";
  await click("Sleep");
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
  await click("Keep draft");
  expect(input.value).toBe("I already have a question");
  expect(document.activeElement).toBe(input);
  await click("Sleep");
  await click("Use starter");
  expect(input.value).toMatch(/sleep/i);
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
  expect(container.querySelector("textarea")).toBe(input);
  expect(input.getAttribute("aria-describedby")).toBe("proposal-warning");
});

test("a comparison reply gives each value a column and row heading", async () => {
  const text =
    "Your last two weeks:\n\n| Dates | Known minutes | Status |\n| :--- | ---: | --- |\n" +
    "| December 7–13 | 20 | Walk \\| <b>Dance</b> |\n| December 14–20 | 0 | |\n\n" +
    "Known minutes: 20\nMissing durations: 1";
  send.mockResolvedValueOnce({ text, receipts: [] });
  await render();
  await submit("Compare these weeks");

  const reply = container.querySelector('[data-author="assistant"]')!;
  const items = (selector: string) =>
    Array.from(reply.querySelectorAll(selector), (item) => item.textContent);
  expect(items("thead th[scope=col]")).toEqual([
    "Dates",
    "Known minutes",
    "Status",
  ]);
  expect(items("tbody th[scope=row]")).toEqual([
    "December 7–13",
    "December 14–20",
  ]);
  expect(items("tbody td")).toEqual(["20", "Walk | <b>Dance</b>", "0", ""]);
  expect(reply.querySelector("b")).toBeNull();
  expect(reply.textContent).toContain("Your last two weeks:");
  expect(reply.textContent).toContain(
    "Known minutes: 20\nMissing durations: 1",
  );

  send.mockResolvedValueOnce({ text: "Here’s more context.", receipts: [] });
  await submit("What changed?");
  expect(send.mock.calls[1][0].messages[1]).toEqual({
    role: "assistant",
    content: text,
  });
});

test("incomplete and fenced pipe examples stay as plain reply text", async () => {
  const text =
    "Walk | Dance\n\n" +
    "| Dates | Minutes |\n| --- | --- | --- |\n| December 7–13 | 20 |\n\n" +
    "```markdown\n| Dates | Minutes |\n| --- | --- |\n| December 7–13 | 20 |\n```";
  send.mockResolvedValueOnce({ text, receipts: [] });
  await render();
  await submit("Show examples");

  const reply = container.querySelector('[data-author="assistant"]')!;
  expect(reply.querySelector("table")).toBeNull();
  expect(reply.textContent).toContain(text);
});

test("weekly data opens on demand, navigation keeps the chat and signing out discards it", async () => {
  send.mockResolvedValueOnce(reply);
  await renderApp();
  expect(queries).not.toHaveBeenCalledWith("weekly:overview");
  await submit();
  const input = container.querySelector("textarea")!;
  input.value = "private draft";
  await click("Log activity");
  expect(queries).toHaveBeenCalledWith("weekly:overview");
  expect(window.location.hash).toBe("#this-week");
  expect(container.querySelectorAll("#this-week-heading")).toHaveLength(1);
  const activityType =
    container.querySelector<HTMLInputElement>('input[name="type"]')!;
  expect(document.activeElement).toBe(activityType);
  activityType.value = "Walk";
  queries.mockClear();
  await navigate("Coach");
  expect(queries).not.toHaveBeenCalledWith("weekly:overview");
  expect(
    container.querySelector("#this-week-heading")?.closest("[hidden]"),
  ).not.toBeNull();
  expect(container.querySelector("textarea")!.value).toBe("private draft");
  expect(container.textContent).toContain("Original answer");
  expect(send).toHaveBeenCalledTimes(1);
  await navigate("Plan & progress");
  expect(queries).toHaveBeenCalledWith("weekly:overview");
  expect(container.querySelectorAll("#this-week-heading")).toHaveLength(1);
  expect(
    container.querySelector<HTMLInputElement>('input[name="type"]')!.value,
  ).toBe("Walk");
  viewer.status = "signedOut";
  await renderApp();
  expect(container.querySelector("textarea")).toBeNull();
  window.history.replaceState(null, "", "/");
  authenticated = true;
  signOut.mockReset();
  signIn.mockReset();
  viewer.status = "admitted";
  await renderApp();
  expect(container.querySelector("textarea")!.value).toBe("");
});

test("retrying setup preserves a Settings link and opens Settings", async () => {
  window.history.replaceState(null, "", "#settings");
  record = null;
  consentVersion = null;
  chatOff = true;
  startRecord.mockRejectedValueOnce(new Error()).mockResolvedValueOnce("r");
  await renderApp();
  await click("Start my coaching record");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "couldn’t be started",
  );
  expect(window.location.hash).toBe("#settings");
  await click("Start my coaching record");
  expect(startRecord).toHaveBeenCalledTimes(2);
  expect(startRecord).toHaveBeenLastCalledWith({
    timeZone: expect.any(String),
  });
  record = { recordId: "r", timeZone: "America/Chicago" };
  await renderApp();
  expect(window.location.hash).toBe("#settings");
  expect(document.activeElement).toBe(
    container.querySelector("#settings-heading"),
  );
  expect(send).not.toHaveBeenCalled();
});

test("reflection handoff waits for consent and explicit Send", async () => {
  vi.setSystemTime(new Date("2026-12-22T12:00Z"));
  const starter =
    "Help me reflect on my week from 2026-12-14 through 2026-12-20.";
  const edited = "Help me reflect on last week's walk.";
  const composer = () =>
    container.querySelector<HTMLTextAreaElement>("textarea[name=message]");
  try {
    chatOff = true;
    consentVersion = null;
    await renderApp();
    await updateView(() =>
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Previous week"]')!
        .click(),
    );
    await click("Reflect with Coach");
    expect(composer()).toBeNull();
    await click("Agree and open chat");
    chatOff = false;
    consentVersion = 1;
    await renderApp();
    expect(composer()?.value).toBe(starter);
    composer()!.value = "My existing draft";
    await navigate("Plan & progress");
    await click("Reflect with Coach");
    await click("Keep draft");
    expect(composer()?.value).toBe("My existing draft");
    await navigate("Plan & progress");
    await navigate("Coach");
    expect(container.textContent).not.toContain("Use starter");
    expect(send).not.toHaveBeenCalled();
    send.mockResolvedValue(reply);
    await submit(edited);
    expect(send.mock.calls[0][0].messages.at(-1)?.content).toBe(edited);
    chatOff = true;
    consentVersion = null;
    await renderApp();
    expect(composer()).toBeNull();
    chatOff = false;
    consentVersion = 2;
    await renderApp();
    expect(composer()?.value).toBe("");
  } finally {
    vi.useRealTimers();
  }
});

test("a direct Coach link opens first consent without sending", async () => {
  window.history.replaceState(null, "", "#coach");
  chatOff = true;
  consentVersion = null;
  await renderApp();
  expect(container.textContent).toContain("Enable chat with Coach Jack");
  expect(container.textContent).toContain("Agree and open chat");
  expect(container.querySelector("textarea")).toBeNull();
  await click("Return to Week");
  expect(window.location.hash).toBe("#this-week");
  expect(send).not.toHaveBeenCalled();
});

test("history retains Week as the original destination after another session enables chat", async () => {
  chatOff = true;
  consentVersion = null;
  await renderApp();
  expect(container.querySelector('[aria-current="page"]')?.textContent).toBe(
    "Plan & progress",
  );
  await navigate("Coach");
  expect(document.activeElement).toBe(
    container.querySelector("#consent-heading"),
  );
  chatOff = false;
  consentVersion = 1;
  await renderApp();
  expect(container.querySelector('[aria-current="page"]')?.textContent).toBe(
    "Coach",
  );
  await updateView(() => {
    window.history.replaceState(null, "", "/");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  expect(container.querySelector('[aria-current="page"]')?.textContent).toBe(
    "Plan & progress",
  );
  expect(send).not.toHaveBeenCalled();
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
  const { messages, consentVersion, contextVersion, sequence, ...turn } =
    send.mock.calls[0][0];
  expect(consentVersion).toBe(1);
  expect(contextVersion).toBe(0);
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
    expect(container.textContent).toContain(
      state === "complete" ? "original reply" : "couldn’t finish this reply",
    );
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

test("a failed receipt check hides the chat until a retry verifies access, preserving unsaved work", async () => {
  const observe = vi.fn();
  const disconnect = vi.fn();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe = observe;
      disconnect = disconnect;
    },
  );
  send.mockResolvedValueOnce(invitation);
  await renderApp();
  await submit();
  const minutes = editor()!.querySelector<HTMLInputElement>("[name=minutes]")!;
  await updateView(() => {
    minutes.value = "25";
    minutes.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const input = () =>
    container.querySelector<HTMLTextAreaElement>("textarea[name=message]");
  input()!.value = "Unsent message";
  expect(observe).toHaveBeenLastCalledWith(input());
  vi.useFakeTimers();
  try {
    observed = new Error("temporary server error");
    await act(async () => root.render(<App />));
    expect(input()).toBeNull();
    expect(editor()).toBeNull();
    expect(disconnect).toHaveBeenCalled();
    expect(container.textContent).not.toMatch(
      /First message|Review\.|temporary server error|no longer available/,
    );
    observed = undefined;
    watch.mockClear();
    await act(async () => vi.advanceTimersByTime(5_000));
    expect(watch.mock.calls.at(-1)?.[0].current).toBeDefined();
    expect(input()).toBeNull();
    expect(container.textContent).not.toContain("First message");
  } finally {
    vi.useRealTimers();
  }
  expect(container.textContent).toContain("Check access again");
  watch.mockClear();
  await click("Check access again");
  expect(watch).toHaveBeenCalledWith({});
  expect(watch.mock.calls.at(-1)?.[0].current).toBeDefined();
  expect(input()).toBeNull();
  const week = container.querySelector<HTMLAnchorElement>(
    'a[href="#this-week"]:not(.record-nav a)',
  )!;
  await updateView(() => week.click());
  expect(window.location.hash).toBe("#this-week");
  expect(
    container.querySelector('.record-nav [aria-current="page"]')?.textContent,
  ).toBe("Plan & progress");
  await navigate("Coach");
  expect(input()).toBeNull();
  observed = { state: "complete", receipts: [] };
  await renderApp();
  expect(container.textContent).toContain("First message");
  expect(container.textContent).toContain("Review.");
  expect(input()!.value).toBe("Unsent message");
  expect(observe.mock.calls.at(-1)?.[0]).toBe(input());
  const shortcut = container.querySelector(".reply-toolbar button")!;
  expect(
    shortcut.compareDocumentPosition(editor()!) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    editor()!.querySelector<HTMLInputElement>("[name=minutes]")!.value,
  ).toBe("25");
  expect(send).toHaveBeenCalledTimes(1);
});

test("routine refresh retries in place on Settings", async () => {
  const retry = deferred<void>();
  ensureCurrent
    .mockRejectedValueOnce(new Error("offline"))
    .mockReturnValueOnce(retry.promise);
  window.history.replaceState(null, "", "#settings");
  await renderApp();
  const alert = container.querySelector('[role="alert"]')!;
  expect(alert.textContent).toContain("Retry");
  await click("Retry");
  await updateView(() => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(ensureCurrent).toHaveBeenCalledTimes(2);
  await updateView(() => retry.resolve());
  expect(alert.isConnected).toBe(false);
  expect(window.location.hash).toBe("#settings");
});

test("the delayed Week link uses workspace navigation for ordinary activation", async () => {
  const onViewWeek = vi.fn();
  const coach = () => (
    <Coach
      recordId={"r" as RecordId}
      consentVersion={1}
      onViewWeek={onViewWeek}
    />
  );
  send.mockResolvedValueOnce(reply);
  await updateView(() => root.render(coach()));
  await submit();
  vi.useFakeTimers();
  try {
    observed = new Error("offline");
    await act(async () => root.render(coach()));
    await act(async () => vi.advanceTimersByTime(5_000));
    const link = container.querySelector<HTMLAnchorElement>(
      'a[href="#this-week"]',
    )!;
    expect(link.textContent).toBe("Week");
    link.dispatchEvent(
      new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
      }),
    );
    expect(onViewWeek).not.toHaveBeenCalled();
    link.click();
    expect(onViewWeek).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

test("an unresolved history check keeps chat hidden across a Week visit", async () => {
  send
    .mockResolvedValueOnce(reply)
    .mockResolvedValueOnce({ text: "Next reply", receipts: [] });
  await renderApp();
  await submit();
  await submit("Next");
  observed = { state: "complete", receipts: [] };
  historyError = new Error("offline");
  await renderApp();
  expect(container.querySelector("textarea[name=message]")).toBeNull();
  await navigate("Plan & progress");
  historyError = undefined;
  historyPending = true;
  await navigate("Coach");
  expect(container.querySelector("textarea[name=message]")).toBeNull();
  expect(container.textContent).not.toContain("Original answer");
  historyPending = false;
  await renderApp();
  expect(container.textContent).toContain("Original answer");
  expect(container.querySelector("textarea[name=message]")).toBeTruthy();
});

test("a temporary history error cannot expose a late reply or erase it before verification", async () => {
  send.mockResolvedValueOnce(reply);
  await render();
  await submit();
  const pending = deferred<typeof invitation>();
  send.mockReturnValueOnce(pending.promise);
  await submit("Next");
  historyError = new ConvexError("TEMPORARY_FAILURE");
  await render();
  await updateView(() => pending.resolve(invitation));
  expect(editor()).toBeNull();
  expect(container.textContent).not.toMatch(
    /First message|Original answer|Review\.|TEMPORARY_FAILURE/,
  );
  historyError = undefined;
  observed = undefined;
  await render();
  expect(editor()).toBeNull();
  observed = { state: "complete", receipts: [] };
  await render();
  expect(editor()).toBeTruthy();
  expect(container.textContent).toContain("Original answer");
  expect(container.textContent).toContain("Review.");
});

test("revocation clears protected text and results, including late replies", async () => {
  const pending = deferredReply();
  await render();
  await submit();
  observed = completed;
  await render();
  observed = new ConvexError("INVITATION_REQUIRED");
  await render();
  await act(async () => pending.resolve(reply));
  expect(watch).toHaveBeenLastCalledWith({});
  expect(container.textContent).not.toMatch(
    /First message|Original answer|More daylight|Activity saved|Retry|private access/,
  );
  expect(container.querySelector("textarea")).toBeNull();
});

test("revocation clears a draft while another dispatch is pending", async () => {
  send.mockResolvedValueOnce(invitation);
  await render();
  await submit();
  expect(editor()).toBeTruthy();
  const pending = deferredReply();
  await submit("Next");
  observed = new ConvexError("ACTIVE_RECORD_REQUIRED");
  await render();
  expect(editor()).toBeNull();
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

test("a finished receipt keeps Send blocked until the activity draft arrives", async () => {
  const pending = deferred<typeof invitation>();
  send.mockReturnValueOnce(pending.promise);
  await render();
  await submit();
  observed = { state: "complete", receipts: [] };
  await render();
  const composer = container.querySelector<HTMLFormElement>(".coach-composer")!;
  const submitButton = composer.querySelector<HTMLButtonElement>(
    "button[type=submit]",
  )!;
  expect(submitButton.disabled).toBe(true);
  await click("Stop waiting");
  expect(submitButton.disabled).toBe(false);
  await click("Resume waiting");
  expect(submitButton.disabled).toBe(true);
  composer.querySelector("textarea")!.value = "Next message";
  await updateView(() => composer.requestSubmit());
  await updateView(() => pending.resolve(invitation));
  expect(container.querySelectorAll(".chat-turn")).toHaveLength(1);
  expect(editor()).toBeTruthy();
  expect(container.textContent).toContain(
    "A new activity report can replace this unsaved draft.",
  );
  expect(submitButton.disabled).toBe(false);
});

test("stopping after a finished receipt lets a new message supersede the late reply", async () => {
  const pending = deferredReply();
  await render();
  await submit();
  observed = completed;
  await render();
  await click("Stop waiting");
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
  historyError = new ConvexError("SIGN_IN_REQUIRED");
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

const failedRead = {
  state: "failed",
  failureRecovery: "readOnly",
  receipts: [],
};

test("a failed receipt after a lost response offers an editable original without replacing a draft", async () => {
  send
    .mockRejectedValueOnce(new Error("lost"))
    .mockResolvedValueOnce({ text: "Answer", receipts: [] });
  await render();
  await submit("Original question");
  const input = container.querySelector<HTMLTextAreaElement>(
    "textarea[name=message]",
  )!;
  input.value = "New draft";
  observed = failedRead;
  await render();
  expect(
    container.querySelector(".chat-turn .chat-response")?.textContent,
  ).toContain("Coach Jack couldn’t finish this reply.");
  expect(container.textContent).not.toMatch(
    /original reply was lost|before reporting|Retry/,
  );
  await click("Edit original message");
  await click("Keep draft");
  expect(input.value).toBe("New draft");
  expect(send).toHaveBeenCalledTimes(1);
  await click("Edit original message");
  await click("Use original message");
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("Original question");
  expect(input.readOnly).toBe(false);
  expect(send).toHaveBeenCalledTimes(1);
  observed = null;
  await submit("Edited question");
  expect(send.mock.calls[1][0].messages).toEqual([
    { role: "user", content: "Edited question" },
  ]);
  expect(
    container.querySelector(".chat-turn .chat-response")?.textContent,
  ).toContain("couldn’t finish");
  expect(container.textContent).not.toContain("Edit original message");
});

test("a late failed action keeps saved results once, preserves a new draft and never offers replay", async () => {
  const late = deferred<typeof reply & { failed: true }>();
  send.mockReturnValueOnce(late.promise);
  await render();
  await submit();
  const input = container.querySelector<HTMLTextAreaElement>(
    "textarea[name=message]",
  )!;
  input.value = "New draft";
  observed = {
    ...completed,
    state: "failed",
    failureRecovery: "possibleWrites",
  };
  await render();
  await updateView(() => late.resolve({ ...reply, failed: true }));
  expect(container.textContent).toContain(
    "Coach Jack couldn’t finish this reply.",
  );
  expect(container.querySelectorAll(".chat-receipt")).toHaveLength(1);
  expect(container.textContent).toContain("More daylight");
  expect(container.textContent).toContain("before reporting");
  expect(container.textContent).not.toMatch(
    /Edit original message|Original answer/,
  );
  expect(input.value).toBe("New draft");
});

test.each([
  "context",
  "consent",
  "receipt",
  "access",
  "record",
  "conversation",
])(
  "a recovered failure loses the pending replacement on a change of %s",
  async (change) => {
    send.mockResolvedValueOnce({
      recovered: true,
      text: "Notice",
      receipts: [],
    });
    observed = failedRead;
    await render();
    await submit();
    container.querySelector<HTMLTextAreaElement>(
      "textarea[name=message]",
    )!.value = "New draft";
    await click("Edit original message");
    expect(container.textContent).toContain("Use original message");
    if (change === "receipt") observed = { state: "failed", receipts: [] };
    if (change === "access") observed = new Error("offline");
    if (change === "conversation")
      await updateView(() =>
        root.render(
          <Coach
            recordId={"r" as RecordId}
            conversationId="other"
            consentVersion={1}
          />,
        ),
      );
    else
      await render(
        change === "consent" ? 2 : 1,
        change === "record" ? "other" : "r",
        true,
        change === "context" ? 1 : 0,
      );
    expect(container.textContent).not.toMatch(
      /Use original message|Edit original message/,
    );
    expect(send).toHaveBeenCalledTimes(1);
  },
);

test("a work grant with no receipts still directs to saved views and preserves the draft on a visit to Week", async () => {
  send.mockResolvedValueOnce({ failed: true, text: "Notice", receipts: [] });
  await renderApp();
  await submit();
  expect(container.textContent).not.toContain("Edit original message");
  observed = {
    state: "failed",
    failureRecovery: "possibleWrites",
    receipts: [],
  };
  await renderApp();
  const input = container.querySelector<HTMLTextAreaElement>(
    "textarea[name=message]",
  )!;
  input.value = "New question";
  const response = container.querySelector(".chat-response")!;
  expect(response.textContent).toContain("If you reported an activity");
  expect(response.textContent).toContain("Settings");
  expect(response.textContent).not.toMatch(
    /Activity saved|Edit original message/,
  );
  await click("View Week");
  expect(window.location.hash).toBe("#this-week");
  await navigate("Coach");
  expect(document.contains(input)).toBe(true);
  expect(input.value).toBe("New question");
  expect(send).toHaveBeenCalledTimes(1);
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
  expect(container.textContent).toContain(
    "Coach Jack couldn’t finish this reply.",
  );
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

const draft = {
  activities: [{ type: "Walk", date: "2026-12-20", minutes: 20 }],
  reads: [{ name: "readReview", args: { week: "2026-W51" } }],
};
test("only received check-in replies advance the version sent with the conversation", async () => {
  send
    .mockResolvedValueOnce({
      text: "Ready.",
      receipts: [],
      reviewSnapshotId: "first",
    })
    .mockResolvedValueOnce({ draft, text: "Review.", receipts: [] })
    .mockResolvedValueOnce({ text: "Done.", receipts: [] });
  confirm.mockResolvedValueOnce([saved]);
  resume.mockResolvedValueOnce({
    text: "Updated.",
    reviewSnapshotId: "second",
  });
  await render();
  await submit();
  await submit("Log and check in.");
  expect(send.mock.calls[1][0].reviewSnapshotId).toBe("first");
  await click("Save activity");
  await submit("Finish.");
  expect(send.mock.calls[2][0].reviewSnapshotId).toBe("second");
  expect(JSON.stringify(send.mock.calls[2][0].messages)).not.toContain(
    "second",
  );
});

test("save retry freezes edits, then retrying the answer only reads", async () => {
  send.mockResolvedValueOnce({ draft, text: "Review.", receipts: [] });
  confirm
    .mockRejectedValueOnce(new Error("lost"))
    .mockResolvedValueOnce([saved]);
  resume
    .mockRejectedValueOnce(new Error("lost"))
    .mockResolvedValueOnce({ text: "40 minutes." });
  await render();
  await submit();
  expect(confirm).not.toHaveBeenCalled();
  await click("Save activity");
  expect(container.querySelector("input[type=date]:disabled")).toBeTruthy();
  expect(container.textContent).toContain("Week");
  expect(resume).not.toHaveBeenCalled();
  await click("Retry save");
  expect(confirm.mock.calls[1]).toEqual(confirm.mock.calls[0]);
  expect(container.textContent).toContain("Activity saved.");
  await click("Retry answer");
  expect(resume).toHaveBeenCalledTimes(2);
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(container.querySelectorAll('[data-author="user"]')).toHaveLength(1);
  expect(container.textContent).toContain("40 minutes.");
});

test("consent renewal never replays an outstanding read", async () => {
  send.mockResolvedValueOnce({ draft, text: "Review.", receipts: [] });
  confirm.mockResolvedValueOnce([saved]);
  await render();
  await submit();
  await render(null);
  await click("Save activity");
  await render(2);
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(resume).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(1);
});

test("a changed match keeps the edited batch until explicit unlink", async () => {
  const planned = {
    type: "Walk",
    date: "2026-12-18",
    pillar: "movement",
    goalIds: [],
    times: 1,
    criteria: { kind: "minutes", minutes: 30, intensity: "moderate" },
    schedule: "",
  };
  const row = {
    ...draft.activities[0],
    planned,
    match: { plannedId: "p", version: 1 },
  };
  send.mockResolvedValueOnce({
    draft: { activities: [row, ...draft.activities], reads: [] },
    text: "Review.",
    receipts: [],
  });
  confirm
    .mockRejectedValueOnce(new ConvexError({ code: "MATCH_CHANGED", index: 0 }))
    .mockResolvedValueOnce([saved]);
  await render();
  await submit();
  await click("Remove activity 2");
  const input = container.querySelector<HTMLInputElement>(
    'input[name="minutes"]',
  )!;
  await updateView(() => {
    input.value = "10";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Save activity");
  expect(container.textContent).toContain("This match changed");
  expect(input.value).toBe("10");
  expect(document.activeElement).toBe(editor()!.querySelector("fieldset"));
  expect(editor()!.querySelector("button[type=submit]:disabled")).toBeTruthy();
  expect(confirm.mock.calls[0][0].activities).toEqual([
    { ...draft.activities[0], minutes: 10, match: row.match },
  ]);
  await click("Remove match");
  await click("Save activity");
  expect(confirm.mock.calls[1][0].activities).toEqual([
    { ...draft.activities[0], minutes: 10 },
  ]);
});

test("the warning precedes send and a write reservation retires the draft", async () => {
  send.mockResolvedValueOnce({ draft, text: "Review.", receipts: [] });
  await render();
  await submit();
  const editor = () =>
    container.querySelector('[aria-label="Activity log draft"]');
  expect(editor()).toBeTruthy();
  expect(container.textContent).toContain(
    "A new activity report can replace this unsaved draft.",
  );
  const pending = deferredReply();
  await submit("Another message");
  expect(editor()).toBeTruthy();
  observed = { state: "running", receipts: [] };
  await render();
  expect(editor()).toBeNull();
  await act(async () => pending.resolve(reply));
  expect(editor()).toBeNull();
});

const invitation = { draft, text: "Review.", receipts: [] };
const editor = () =>
  container.querySelector('[aria-label="Activity log draft"]');

test.each(["action", "subscription"])(
  "a status turn preserves an edited draft when the %s arrives first",
  async (first) => {
    const snapshot = { state: "complete", receipts: [], preservesReview: true };
    const status = { ...snapshot, text: "One earlier walk is saved." };
    const pending = deferred<typeof status>();
    send.mockResolvedValueOnce(invitation).mockReturnValueOnce(pending.promise);
    confirm.mockResolvedValueOnce([saved]);
    resume.mockResolvedValueOnce({ text: "Your updated week." });
    await render();
    await submit("Please log my most recent walk.");
    const minutes = editor()!.querySelector<HTMLInputElement>(
      'input[name="minutes"]',
    )!;
    await updateView(() => {
      minutes.value = "25";
      minutes.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await submit("Is my earlier walk in the record?");
    if (first === "subscription") {
      observed = { ...snapshot, state: "running" };
      await render();
      expect(editor()).not.toBeNull();
      observed = snapshot;
      await render();
      expect(editor()).not.toBeNull();
    }
    await updateView(() => pending.resolve(status));
    if (first === "action") {
      observed = snapshot;
      await render();
    }

    expect(container.textContent).toContain(status.text);
    expect(
      editor()?.querySelector<HTMLInputElement>('input[name="minutes"]')?.value,
    ).toBe("25");
    expect(confirm).not.toHaveBeenCalled();
    await click("Save activity");
    const { recordId, conversationId, turnId, messages } =
      send.mock.calls[0][0];
    expect(confirm).toHaveBeenCalledExactlyOnceWith({
      recordId,
      conversationId,
      turnId,
      activities: [{ ...draft.activities[0], minutes: 25 }],
    });
    expect(resume).toHaveBeenCalledExactlyOnceWith({
      recordId,
      conversationId,
      turnId,
      messages,
      reads: draft.reads,
    });
    expect(editor()).toBeNull();
    const [reviewTurn, statusTurn] = container.querySelectorAll(".chat-turn");
    expect(reviewTurn.querySelector(".chat-receipt")?.textContent).toContain(
      "25 minutes",
    );
    expect(reviewTurn.textContent).toContain("Your updated week.");
    expect(statusTurn.querySelector(".chat-receipt")).toBeNull();
  },
);

test("draft field errors explain what to correct when Save is disabled", async () => {
  send.mockResolvedValueOnce(invitation);
  await render();
  await submit();
  const save = editor()!.querySelector<HTMLButtonElement>(
    "button[type=submit]",
  )!;
  for (const [field, invalid, valid, explanation] of [
    ["type", "", "Walk", "Enter an activity type"],
    ["date", "", "2026-12-20", "Enter the date"],
    ["minutes", "0", "", "Enter a positive whole number"],
  ]) {
    const input = editor()!.querySelector<HTMLInputElement>(
      `input[name=${field}]`,
    )!;
    const edit = (value: string) =>
      updateView(() => {
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    await edit(invalid);
    expect(save.disabled).toBe(true);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const errorId = input.getAttribute("aria-describedby");
    expect(document.getElementById(errorId!)?.textContent).toContain(
      explanation,
    );
    await edit(valid);
    expect(save.disabled).toBe(false);
    expect(input.hasAttribute("aria-invalid")).toBe(false);
    expect(document.getElementById(errorId!)).toBeNull();
  }
});

test("draft removal keeps keyboard focus in the review or composer", async () => {
  const matched = {
    ...draft.activities[0],
    match: { plannedId: "p", version: 1 },
  };
  send.mockResolvedValueOnce({
    ...invitation,
    draft: { ...draft, activities: [matched, ...draft.activities] },
  });
  await render();
  await submit();
  const [first, second] = editor()!.querySelectorAll("fieldset");
  const button = (label: string) =>
    [...editor()!.querySelectorAll("button")].find(
      (node) => node.textContent === label,
    )!;
  async function activate(label: string) {
    button(label).focus();
    await click(label);
  }

  await activate("Remove match");
  expect(document.activeElement).toBe(first);
  await activate("Remove activity 1");
  expect(document.activeElement).toBe(second);
  await activate("Remove activity 1");
  expect(document.activeElement).toBe(button("Discard draft"));
  expect(editor()!.querySelector('[role="status"]')?.textContent).toContain(
    "No activities remain. Discard this draft",
  );
  await click("Save activity");
  expect(confirm).not.toHaveBeenCalled();
  await click("Discard draft");
  expect(document.activeElement).toBe(
    container.querySelector("textarea[name=message]"),
  );
  expect(editor()).toBeNull();
});

test.each(["mutation", "subscription"])(
  "an unrelated message after %s confirmation carries the saved activity status",
  async (first) => {
    const mutation = deferred<(typeof saved)[]>();
    const review = "Review the activities below and choose Save activity.";
    send
      .mockResolvedValueOnce({
        ...invitation,
        draft: { ...draft, reads: [] },
        text: review,
      })
      .mockResolvedValueOnce({
        text: "Try stretching with music.",
        receipts: [],
      });
    confirm.mockReturnValueOnce(mutation.promise);
    await render();
    await submit("Please log my walk yesterday.");
    await click("Save activity");
    if (first === "mutation") await updateView(() => mutation.resolve([saved]));
    else {
      observed = { state: "complete", receipts: [saved] };
      await render();
    }
    expect(container.textContent).toContain(review);
    expect(container.textContent).toContain("Activity saved.");
    observed = null;
    await submit("How can I make stretching fun?");
    expect(send.mock.calls[1][0].messages).toEqual([
      { role: "user", content: "Please log my walk yesterday." },
      {
        role: "assistant",
        content:
          "Activity review completed. Activities saved: 1. Activities removed: 0.",
      },
      { role: "user", content: "How can I make stretching fun?" },
    ]);
    expect(resume).not.toHaveBeenCalled();
  },
);

test.each(["mutation", "subscription"])(
  "%s first resolves the snapshot once and removal stays final",
  async (first) => {
    const mutation = deferred<(typeof saved)[]>();
    send.mockResolvedValueOnce(invitation).mockResolvedValueOnce(reply);
    confirm.mockReturnValueOnce(mutation.promise);
    resume.mockResolvedValueOnce({ text: "Final answer" });
    await render();
    await submit();
    const button = editor()!.querySelector<HTMLButtonElement>(
      "button[type=submit]",
    )!;
    button.focus();
    await click("Save activity");
    expect(
      container.querySelector(".coach-composer button[type=submit]:disabled"),
    ).toBeTruthy();
    if (first === "mutation") await updateView(() => mutation.resolve([saved]));
    else {
      observed = { state: "complete", receipts: [saved] };
      await render();
    }
    expect(document.activeElement).toBe(
      container.querySelector(".chat-response"),
    );
    expect(editor()).toBeNull();
    expect(container.querySelector(".chat-receipt span")?.textContent).toBe(
      "Activity saved.",
    );
    expect(container.querySelector(".chat-receipt")?.textContent).toMatch(
      /Walk.*2026-12-20.*20 minutes/,
    );
    expect(
      container.querySelector(
        "[data-author=assistant][data-continuation=complete]",
      )?.textContent,
    ).toContain("Final answer");
    observed = {
      state: "complete",
      receipts: [{ ...saved, status: "removed" }],
    };
    await render();
    await updateView(() => mutation.resolve([saved]));
    expect(container.querySelector(".chat-receipt")?.textContent).toBe(
      "Activity removed.",
    );
    expect(resume).toHaveBeenCalledTimes(1);
    observed = null;
    await submit("Next");
    expect(send.mock.calls[1][0].messages[1].content).toBe(
      "Activity review completed. Activities saved: 0. Activities removed: 1.\n\nFinal answer",
    );
  },
);

test("a stopped turn remains paused on a late pending reply", async () => {
  const late = deferred<{ pending: true; receipts: [] }>();
  send.mockReturnValueOnce(late.promise);
  await render();
  await submit();
  await click("Stop waiting");
  await updateView(() => late.resolve({ pending: true, receipts: [] }));
  expect(watch).toHaveBeenLastCalledWith({});
  expect(container.textContent).toContain("Resume waiting");
});

test("a stopped turn watches removals after a late draft is saved", async () => {
  const late = deferred<typeof invitation>();
  send.mockReturnValueOnce(late.promise);
  confirm.mockResolvedValueOnce([saved]);
  resume.mockResolvedValueOnce({ text: "Done" });
  await render();
  await submit();
  await click("Stop waiting");
  await updateView(() => late.resolve(invitation));
  await click("Save activity");
  expect(container.textContent).toContain("Activity saved. Walk");
  observed = { state: "complete", receipts: [{ ...saved, status: "removed" }] };
  await render();
  expect(container.textContent).toContain("Activity removed.");
  expect(container.textContent).not.toMatch(/Activity saved|Walk|2026-12-20/);
});

test("a stopped turn watches a late proposal for stale controls", async () => {
  const late = deferredReply();
  await render();
  await submit();
  await click("Stop waiting");
  await updateView(() => late.resolve(reply));
  expect(container.querySelector(".proposal button")).toBeTruthy();
  observed = { ...completed, proposal: { ...proposal, state: "stale" } };
  await render();
  expect(container.textContent).toContain("The facts changed");
  expect(container.querySelector(".proposal button")).toBeNull();
});

test("a status reply keeps the earlier proposal available for review", async () => {
  const snapshot = { state: "complete", receipts: [], preservesReview: true };
  const status = { ...snapshot, text: "One walk is saved." };
  const pending = deferred<typeof status>();
  send
    .mockResolvedValueOnce({ ...reply, receipts: [] })
    .mockReturnValueOnce(pending.promise);
  await render();
  await submit("Can we skip tomorrow's walk?");
  await submit("Did my earlier walk get saved?");
  observed = snapshot;
  await render();
  await updateView(() => pending.resolve(status));

  expect(container.textContent).toContain(status.text);
  expect(container.querySelector(".proposal button")).toBeTruthy();
  expect(watch.mock.calls.at(-1)![0].proposal.args.turnId).toBe(
    send.mock.calls[0][0].turnId,
  );
  observedProposal = {
    state: "complete",
    receipts: [],
    proposal: { ...proposal, state: "stale" },
  };
  await render();
  expect(
    container.querySelector(".proposal [role=status]")?.textContent,
  ).toContain("The facts changed");
  expect(container.querySelector(".proposal button")).toBeNull();
});

test.each([true, false])(
  "a grant closes the old proposal with an earlier read-only snapshot: %s",
  async (readOnlyFirst) => {
    send.mockResolvedValueOnce({ ...reply, receipts: [] });
    await render();
    await submit();
    const next = deferredReply();
    await submit("Next");
    if (readOnlyFirst) {
      observed = { state: "running", receipts: [], preservesReview: true };
      await render();
      expect(container.querySelector(".proposal button")).toBeTruthy();
    }
    observed = { state: "running", receipts: [] };
    await render();
    expect(container.querySelector(".proposal")).toBeNull();
    expect(container.querySelector("#proposal-warning")).toBeNull();
    expect(watch.mock.calls.at(-1)![0].proposal).toBeUndefined();
    await updateView(() => next.reject(new Error("lost")));
    expect(container.querySelector(".proposal")).toBeNull();
  },
);

test("the previous proposal stays watched across failed dispatch until a grant", async () => {
  send.mockResolvedValueOnce({ ...reply, receipts: [] });
  await render();
  await submit();
  const next = deferredReply();
  await submit("Next");
  observedProposal = {
    ...completed,
    proposal: { ...proposal, id: "other", state: "stale" },
  };
  await render();
  expect(container.querySelector(".proposal button")).toBeTruthy();
  await updateView(() => next.reject(new Error("lost")));
  observedProposal = {
    ...completed,
    proposal: { ...proposal, state: "stale" },
  };
  await render();
  expect(container.textContent).toContain("The facts changed");
  expect(container.querySelector(".proposal button")).toBeNull();
  expect(container.textContent).toContain("Retry");
  expect(container.querySelector(".chat-receipt")).toBeNull();
  expect(watch.mock.calls.at(-1)![0].proposal.args.turnId).toBe(
    send.mock.calls[0][0].turnId,
  );
  observed = { state: "running", receipts: [] };
  await render();
  expect(container.querySelector(".proposal")).toBeNull();
  expect(watch.mock.calls.at(-1)![0].proposal).toBeUndefined();
});

test("a failed read-only receipt unlocks the earlier review before the newer action returns", async () => {
  const late = deferred<{
    failed: true;
    preservesReview: true;
    receipts: [];
    text: string;
  }>();
  send.mockResolvedValueOnce(invitation).mockReturnValueOnce(late.promise);
  confirm.mockResolvedValueOnce([saved]);
  resume.mockResolvedValueOnce({ text: "Updated week" });
  await render();
  await submit("Log my walk");
  await submit("What is my current total?");
  observed = { state: "running", receipts: [], preservesReview: true };
  await render();
  expect(editor()!.querySelector("input:disabled")).toBeTruthy();
  observed = { ...failedRead, preservesReview: true };
  await render();
  expect(container.textContent).not.toContain("Stop waiting");
  expect(editor()!.querySelector("input:disabled")).toBeNull();
  await click("Save activity");
  const { recordId, conversationId, turnId } = send.mock.calls[0][0];
  expect(confirm).toHaveBeenCalledExactlyOnceWith({
    recordId,
    conversationId,
    turnId,
    activities: draft.activities,
  });
  await updateView(() =>
    late.resolve({
      failed: true,
      preservesReview: true,
      receipts: [],
      text: "Late notice",
    }),
  );
  const [first, second] = container.querySelectorAll(".chat-turn");
  expect(first.textContent).toContain("Updated week");
  expect(first.querySelectorAll(".chat-receipt")).toHaveLength(1);
  expect(second.textContent).toContain(
    "Coach Jack couldn’t finish this reply.",
  );
  expect(second.textContent).toContain("Edit original message");
  expect(second.querySelector(".chat-receipt")).toBeNull();
});

test("failed dispatch preserves the original review scope", async () => {
  send.mockResolvedValueOnce(invitation);
  confirm.mockResolvedValueOnce([saved]);
  resume.mockResolvedValueOnce({ text: "Done" });
  await render();
  await submit();
  const pending = deferredReply();
  expect(
    container.querySelector("[name=message]")?.getAttribute("aria-describedby"),
  ).toContain("draft-warning");
  await submit("Next");
  expect(editor()!.querySelector("input:disabled")).toBeTruthy();
  await updateView(() => pending.reject(new Error("lost")));
  await click("Save activity");
  const { recordId, conversationId, turnId, messages } = send.mock.calls[0][0];
  expect(confirm).toHaveBeenCalledWith({
    recordId,
    conversationId,
    turnId,
    activities: draft.activities,
  });
  expect(resume).toHaveBeenCalledWith({
    recordId,
    conversationId,
    turnId,
    messages,
    reads: draft.reads,
  });
  expect(container.querySelectorAll(".chat-turn")[0].textContent).toContain(
    "Done",
  );
});

test.each(["before", "during"])(
  "pausing consent %s the answer prevents replay even with the same selection",
  async (when) => {
    send.mockResolvedValueOnce(invitation).mockResolvedValueOnce(reply);
    confirm.mockResolvedValueOnce([saved]);
    const answer = deferred<{ text: string }>();
    resume.mockReturnValueOnce(answer.promise);
    await render();
    await submit();
    if (when === "during") await click("Save activity");
    await render(null);
    await render(1);
    if (when === "before") await click("Save activity");
    await updateView(() => answer.resolve({ text: "Late answer" }));
    expect(resume).toHaveBeenCalledTimes(when === "before" ? 0 : 1);
    expect(container.textContent).not.toMatch(/Late answer|Retry answer/);
    await submit("Fresh");
    expect(send.mock.calls[1][0].messages).toEqual([
      { role: "user", content: "Fresh" },
    ]);
  },
);

test("duplicate rows retain independent edits and blank minutes save as null", async () => {
  send.mockResolvedValueOnce({
    ...invitation,
    draft: {
      activities: [...draft.activities, ...draft.activities],
      reads: [],
    },
  });
  confirm.mockRejectedValueOnce(new ConvexError("FUTURE_ACTIVITY_DATE"));
  await render();
  await submit();
  const second =
    editor()!.querySelectorAll<HTMLInputElement>("[name=minutes]")[1];
  const edit = (text: string) =>
    updateView(() => {
      second.value = text;
      second.dispatchEvent(new Event("input", { bubbles: true }));
    });
  await edit("1.5");
  expect(editor()!.querySelector("button[type=submit]:disabled")).toBeTruthy();
  await click("Remove activity 1");
  expect(second.isConnected).toBe(true);
  await edit("");
  await click("Save activity");
  expect(confirm.mock.calls[0][0].activities).toEqual([
    { ...draft.activities[0], minutes: null },
  ]);
  expect(second.disabled).toBe(false);
  await click("Remove activity 1");
  expect(editor()!.querySelector("button[type=submit]:disabled")).toBeTruthy();
  await click("Discard draft");
  expect(editor()).toBeNull();
});

test("a record change clears the draft and pending reads", async () => {
  send.mockResolvedValueOnce(invitation);
  await render();
  await submit();
  expect(editor()).toBeTruthy();
  await render(1, "second");
  expect(editor()).toBeNull();
  expect(resume).not.toHaveBeenCalled();
});

test.each(["send", "revoke"])(
  "a late answer is ignored after %s",
  async (event) => {
    const pending = deferred<{ text: string }>();
    send.mockResolvedValueOnce(invitation).mockResolvedValueOnce(reply);
    confirm.mockResolvedValueOnce([saved]);
    resume.mockReturnValueOnce(pending.promise);
    await render();
    await submit();
    await click("Save activity");
    expect(resume).toHaveBeenCalledTimes(1);
    if (event === "send") await submit("Next");
    else {
      observed = new ConvexError("STALE_RECORD");
      await render();
    }
    await updateView(() => pending.resolve({ text: "Late answer" }));
    expect(container.textContent).not.toContain("Late answer");
    expect(container.querySelector("[data-continuation]")).toBeNull();
  },
);

test("a completed dispatch replaces the editor and hidden saves leave focus alone", async () => {
  send.mockResolvedValueOnce(invitation).mockResolvedValueOnce({
    ...invitation,
    draft: {
      activities: [{ ...draft.activities[0], type: "Cycle" }],
      reads: [],
    },
  });
  confirm.mockResolvedValueOnce([saved]);
  await render();
  await submit();
  await submit("Next");
  expect(editor()!.querySelector<HTMLInputElement>("[name=type]")!.value).toBe(
    "Cycle",
  );
  await render(1, "r", false);
  const button = editor()!.querySelector<HTMLButtonElement>(
    "button[type=submit]",
  )!;
  button.focus();
  await click("Save activity");
  expect(document.activeElement).not.toBe(
    container.querySelectorAll(".chat-response")[1],
  );
  expect(resume).not.toHaveBeenCalled();
});

test("deletion unmounts the tab's draft", async () => {
  send.mockResolvedValueOnce(invitation);
  await renderApp();
  await submit();
  expect(editor()).toBeTruthy();
  deletionStatus = "deleting";
  record = null;
  await renderApp();
  expect(editor()).toBeNull();
});

test("a late mutation can remove an earlier confirmation without another read", async () => {
  send
    .mockResolvedValueOnce(invitation)
    .mockResolvedValueOnce({ text: "Next", receipts: [] });
  const mutation = deferred<(typeof saved)[]>();
  confirm.mockReturnValueOnce(mutation.promise);
  resume.mockResolvedValueOnce({ text: "Answer" });
  await render();
  await submit();
  await updateView(() => {
    const save = editor()!.querySelector<HTMLButtonElement>(
      "button[type=submit]",
    )!;
    save.click();
    save.click();
    container.querySelector<HTMLTextAreaElement>("[name=message]")!.value =
      "Blocked";
    container
      .querySelector<HTMLButtonElement>(".coach-composer button[type=submit]")!
      .click();
  });
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledTimes(1);
  observed = { state: "complete", receipts: [saved] };
  await render();
  observed = null;
  await submit("Next");
  await updateView(() => mutation.resolve([{ ...saved, status: "removed" }]));
  expect(container.querySelector(".chat-receipt")?.textContent).toBe(
    "Activity removed.",
  );
  expect(resume).toHaveBeenCalledTimes(1);
  expect(container.querySelectorAll(".chat-turn")[1].textContent).toContain(
    "Next",
  );
});

test.each(["together", "mutation", "retry"])(
  "a newer reservation preserves the earlier save until confirmation via %s",
  async (order) => {
    send
      .mockResolvedValueOnce(invitation)
      .mockRejectedValueOnce(new Error("lost"));
    const mutation = deferred<(typeof saved)[]>();
    confirm
      .mockReturnValueOnce(mutation.promise)
      .mockResolvedValueOnce([saved]);
    await render();
    await submit();
    await submit("Next");
    await click("Save activity");
    observed = { state: "complete", receipts: [], proposal };
    observedSave = {
      state: "complete",
      receipts: order === "together" ? [saved] : [],
    };
    await render();
    expect(editor()).toBeNull();
    if (order !== "together") {
      expect(container.querySelector(".chat-receipt")).toBeNull();
      expect(watch.mock.calls.at(-1)![0].save?.args.turnId).toBe(
        send.mock.calls[0][0].turnId,
      );
      if (order === "retry") {
        await updateView(() => mutation.reject(new Error("lost")));
        await click("Retry save");
        expect(confirm.mock.calls[1]).toEqual(confirm.mock.calls[0]);
      } else await updateView(() => mutation.resolve([saved]));
    }
    const [earlier, latest] = container.querySelectorAll(".chat-turn");
    expect(earlier.querySelector(".chat-receipt")?.textContent).toContain(
      "Activity saved. Walk",
    );
    expect(latest.querySelector(".chat-receipt")).toBeNull();
    if (order === "together") await updateView(() => mutation.resolve([saved]));
    expect(container.querySelectorAll(".chat-receipt")).toHaveLength(1);
    expect(container.textContent).toContain("More daylight");
    expect(resume).not.toHaveBeenCalled();
    expect(editor()).toBeNull();
  },
);

test.each([
  ["accept", "unskipActivity", "transport error"],
  ["accept", "unlinkActivity", "transport error"],
  ["accept", "reconsiderSubstitution", "transport error"],
  ["accept", "skipActivity", "transport error"],
  ["decline", "unlinkActivity", "transport error"],
  ["accept", "unlinkActivity", "mismatched receipt"],
] as const)(
  "retries only the original decision %s %s after %s",
  async (decision, kind, failure) => {
    const expected = {
      recordId: "r",
      proposalId: proposal.id,
      decision,
      ...(decision === "accept" &&
        kind !== "skipActivity" && { reviewedKind: kind }),
    };
    send.mockResolvedValueOnce({
      ...reply,
      receipts: [],
      proposal: {
        ...proposal,
        change: {
          kind,
          plannedId: "planned",
          activityId: "activity",
          declineId: "decline",
        },
      },
    });
    if (failure === "mismatched receipt")
      respond.mockResolvedValueOnce({
        proposalId: "another",
        state: "applied",
      });
    else respond.mockRejectedValueOnce(new Error("Transport interrupted"));
    respond.mockResolvedValueOnce({
      proposalId: proposal.id,
      state: decision === "accept" ? "applied" : "declined",
    });
    await render();
    await submit();
    const label =
      decision === "decline"
        ? "Decline"
        : kind === "reconsiderSubstitution"
          ? "Reconsider and count"
          : "Accept";
    const button = [...container.querySelectorAll(".proposal button")].find(
      (b) => b.textContent === label,
    ) as HTMLButtonElement;
    await updateView(() => {
      button.click();
      button.click();
    });
    await render();
    expect(respond).toHaveBeenCalledExactlyOnceWith(expected);
    expect(container.querySelector(".proposal-actions")).toBeNull();
    expect(
      container.querySelector(".proposal [role=alert]")?.textContent,
    ).toContain("confirm");
    const retry =
      container.querySelector<HTMLButtonElement>(".proposal button")!;
    expect(retry.textContent).toBe("Retry decision");
    await updateView(() => {
      retry.click();
      retry.click();
    });
    expect(respond.mock.calls).toEqual([[expected], [expected]]);
    expect(respond.mock.calls[1][0]).toBe(respond.mock.calls[0][0]);
    expect(
      container.querySelector(".proposal [role=status]")?.textContent,
    ).toBe(decision === "accept" ? "Plan updated." : "Proposal declined.");
    expect(container.querySelector("#proposal-warning")).toBeNull();
    expect(container.querySelector(".chat-turn")?.textContent).not.toMatch(
      /Plan updated|Proposal declined/,
    );
  },
);

test("a rejected proposal cannot be replayed", async () => {
  send.mockResolvedValueOnce({ ...reply, receipts: [] });
  respond.mockRejectedValueOnce(new ConvexError("INVALID_PROPOSAL"));
  await render();
  await submit();
  await click("Accept");
  expect(container.querySelector(".proposal [role=alert]")).toBeTruthy();
  expect(container.querySelector(".proposal button")).toBeNull();
  expect(respond).toHaveBeenCalledTimes(1);
});

const newerProposal = { ...proposal, id: "q" };

async function displacePendingDecision() {
  const decision = deferred<{
    proposalId: string;
    state: "applied" | "retired";
  }>();
  respond.mockReturnValueOnce(decision.promise);
  send.mockResolvedValueOnce({ ...reply, receipts: [] });
  await render();
  await submit();
  await click("Accept");
  const next = deferredReply();
  await submit("Another request");
  observed = { state: "running", receipts: [] };
  await render();
  observed = null;
  await updateView(() =>
    next.resolve({ ...reply, receipts: [], proposal: newerProposal }),
  );
  return decision;
}

test.each(["applied", "retired"] as const)(
  "late outcome stays with its turn %s",
  async (state) => {
    const decision = await displacePendingDecision();
    await updateView(() => decision.resolve({ proposalId: "p", state }));
    const [origin, newer] = container.querySelectorAll(".chat-turn");
    const message =
      state === "applied"
        ? "Plan updated."
        : "A newer message closed this proposal.";
    expect(origin.querySelector("[role=status]")?.textContent).toBe(message);
    expect(container.textContent?.split(message)).toHaveLength(2);
    expect(newer.textContent).not.toContain(message);
    expect(container.querySelector(".proposal button")).toBeTruthy();
    expect(container.querySelector("#proposal-warning")).toBeTruthy();
    expect(respond).toHaveBeenCalledTimes(1);
    send.mockResolvedValueOnce({
      ...reply,
      proposal: undefined,
      receipts: [],
      preservesReview: true,
    });
    await submit("Next");
    expect(JSON.stringify(send.mock.calls.at(-1)![0].messages)).not.toContain(
      message,
    );
  },
);

test("renewal keeps a displaced retry", async () => {
  const decision = await displacePendingDecision();
  await updateView(() => decision.reject(new Error("Transport interrupted")));
  await render(null);
  await render(2);
  expect(respond).toHaveBeenCalledTimes(1);
  expect(
    container.querySelector(".chat-turn [role=alert]")?.textContent,
  ).toContain("confirm");
  respond.mockResolvedValueOnce({ proposalId: "p", state: "retired" });
  await click("Retry decision");
  expect(respond.mock.calls[1]).toEqual(respond.mock.calls[0]);
  expect(container.querySelector(".chat-turn")?.textContent).toContain(
    "A newer message closed this proposal.",
  );
  expect(container.querySelector(".proposal button")).toBeTruthy();
});

test.each(["temporary", "revoked", "replacement"] as const)(
  "access gates late outcomes %s",
  async (mode) => {
    const decision = await displacePendingDecision();
    if (mode === "temporary") {
      vi.useFakeTimers();
      try {
        observed = new Error("temporary server error");
        await act(async () =>
          root.render(<Coach recordId={"r" as RecordId} consentVersion={1} />),
        );
        observed = undefined;
        watch.mockClear();
        await act(async () => vi.advanceTimersToNextTimer());
        expect(watch.mock.calls.at(-1)?.[0].current).toBeDefined();
      } finally {
        vi.useRealTimers();
      }
    } else if (mode === "revoked") {
      observed = new ConvexError("INVITATION_REQUIRED");
      await render();
    } else {
      await render(1, "other");
    }
    await updateView(() =>
      decision.resolve({ proposalId: "p", state: "applied" }),
    );
    expect(container.textContent).not.toContain("Plan updated.");
    expect(container.querySelector(".chat-turn")).toBeNull();
    observed = { state: "complete", receipts: [], proposal: newerProposal };
    await render(1, mode === "replacement" ? "other" : "r");
    expect(container.textContent?.includes("Plan updated.")).toBe(
      mode === "temporary",
    );
    expect(respond).toHaveBeenCalledTimes(1);
  },
);

test.each([
  ["coach", "coach", "coach"],
  ["this-week", "this-week", "this-week"],
  ["settings", "settings", "settings"],
  ["this-week/goals", "this-week/goals", "this-week"],
  ["settings/privacy", "settings/privacy", "settings"],
  ["this-week/goals/more", "coach", "coach"],
  ["settings/", "coach", "coach"],
])(
  "the initial hash #%s selects its exact destination",
  (hash, destination, page) => {
    window.history.replaceState(null, "", `#${hash}`);
    expect(destinationFromLocation("coach")).toBe(destination);
    expect(pageFromLocation("coach")).toBe(page);
  },
);

function goalsHeading() {
  const heading = [...container.querySelectorAll("h3")].find(
    (h) => h.textContent === "Lifestyle goals",
  );
  expect(heading).toBeDefined();
  return heading!;
}

test("Manage goals opens Plan & progress and Back returns to the same conversation", async () => {
  const id = "walk" as GoalId;
  goalState = {
    goals: [
      {
        id,
        words: "Walk after lunch",
        pillar: "movement",
        version: 1,
        status: "active",
      },
    ],
    revision: 2,
    focusId: id,
  };
  window.history.replaceState(null, "", "#coach");
  await renderApp();
  expect(container.textContent).toContain("Current focus: Walk after lunch");
  expect(container.querySelector('[name="goalWords"]')).toBeNull();
  const composer = container.querySelector<HTMLTextAreaElement>(
    "textarea[name=message]",
  )!;
  composer.value = "An unsent draft";
  const manageGoals = [...container.querySelectorAll("a")].find(
    (a) => a.textContent === "Manage goals",
  )!;
  expect(manageGoals.getAttribute("href")).toBe("#this-week/goals");
  await updateView(() => manageGoals.click());
  expect(window.location.hash).toBe("#this-week/goals");
  expect(destinationFromLocation("coach")).toBe("this-week/goals");
  expect(pageFromLocation("coach")).toBe("this-week");
  expect(document.activeElement).toBe(goalsHeading());
  expect(container.querySelector('[aria-current="page"]')?.textContent).toBe(
    "Plan & progress",
  );
  const words =
    container.querySelector<HTMLInputElement>('[name="goalWords"]')!;
  words.value = "Another goal";
  await updateView(() => {
    window.history.replaceState(null, "", "#coach");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  expect(container.querySelector("textarea[name=message]")).toBe(composer);
  expect(composer.value).toBe("An unsent draft");
  expect(send).not.toHaveBeenCalled();
  await updateView(() => {
    window.history.replaceState(null, "", "#this-week/goals");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  expect(document.activeElement).toBe(goalsHeading());
  expect(
    container.querySelector<HTMLInputElement>('[name="goalWords"]')?.value,
  ).toBe("Another goal");
  await navigate("Plan & progress");
  expect(window.location.hash).toBe("#this-week");
});

test("goals take focus ahead of an open log when returning from Coach", async () => {
  window.history.replaceState(null, "", "#this-week");
  await renderApp();
  await click("Log activity");
  expect(document.activeElement).toBe(container.querySelector('[name="type"]'));
  await navigate("Coach");
  expect(container.textContent).toContain("Choose a goal to focus on.");
  await updateView(() =>
    container
      .querySelector<HTMLAnchorElement>('a[href="#this-week/goals"]')!
      .click(),
  );
  expect(document.activeElement).toBe(goalsHeading());
});

test("Plan & progress accepts a free-text goal without chat", async () => {
  chatOff = true;
  consentVersion = null;
  window.history.replaceState(null, "", "#this-week/goals");
  await renderApp();
  expect(document.activeElement).toBe(goalsHeading());
  const words = container.querySelector<HTMLInputElement>(
    'input[name="goalWords"]',
  )!;
  const pillar = container.querySelector<HTMLSelectElement>(
    'select[name="goalPillar"]',
  )!;
  expect(pillar.labels?.[0].textContent).toContain("Topic");
  expect(pillar.options[0].text).toBe("Choose a topic");
  expect(
    Array.from(pillar.options)
      .slice(1)
      .map((option) => option.text),
  ).toEqual([
    "Physical activity",
    "Nutrition",
    "Sleep",
    "Stress",
    "Social connection",
    "Substance use",
  ]);
  words.value = "Wake up feeling rested";
  pillar.value = "sleep";
  await click("Add goal");
  expect(createGoal).toHaveBeenCalledExactlyOnceWith({
    recordId: "r",
    words: "Wake up feeling rested",
    pillar: "sleep",
    revision: 2,
  });
  expect(send).not.toHaveBeenCalled();
});

test("Plan & progress lets the person set and clear focus explicitly", async () => {
  const goal: Goal = {
    id: "sleep-goal" as GoalId,
    words: "Wake up feeling rested",
    pillar: "sleep",
    status: "active",
    version: 1,
  };
  goalState = { ...goalState, goals: [goal] };
  window.history.replaceState(null, "", "#this-week");
  await renderApp();
  expect(container.textContent).not.toContain("Current focus");
  expect(focusGoal).not.toHaveBeenCalled();
  await click("Choose as focus");
  expect(focusGoal).toHaveBeenLastCalledWith({
    recordId: "r",
    id: goal.id,
    revision: 2,
  });

  goalState = { ...goalState, focusId: goal.id, revision: 3 };
  await renderApp();
  expect(container.textContent).toContain("Current focus");
  await click("Clear focus");
  expect(focusGoal).toHaveBeenLastCalledWith({
    recordId: "r",
    id: null,
    revision: 3,
  });
  expect(createGoal).not.toHaveBeenCalled();
});

test("Coach keeps the reviewed basis and independent choices through an uncertain save", async () => {
  const week = "2026-W51";
  const row = {
    type: "Walk",
    pillar: "movement",
    date: null,
    week,
    matches: [],
  };
  const basis = { week, version: 4 };
  const planned = {
    ...row,
    criteria: { kind: "done" },
    times: 2,
    schedule: "",
    goalIds: [],
  };
  send.mockResolvedValueOnce({
    text: "Review.",
    receipts: [],
    draft: {
      basis,
      activities: [row, row],
      choices: [{ plannedId: "p", version: 1, planned }],
      reads: [],
    },
  });
  confirm
    .mockRejectedValueOnce(new Error("lost"))
    .mockResolvedValueOnce([saved, { ...saved, activityId: "b" }]);
  await render();
  await submit();
  const matches =
    editor()!.querySelectorAll<HTMLInputElement>('[name="match"]');
  expect(matches).toHaveLength(2);
  await updateView(() => matches[1].click());
  await click("Save activity");
  expect(confirm.mock.calls[0][0]).toMatchObject({
    basis,
    activities: [
      { matches: [] },
      {
        matches: [
          { plannedId: "p", version: 1, decision: { basis: "attempt" } },
        ],
      },
    ],
  });
  await click("Retry save");
  expect(confirm.mock.calls[1][0]).toEqual(confirm.mock.calls[0][0]);
});

test("Coach recalculates a changed count without automatically confirming it", async () => {
  const week = "2026-W51";
  const item = {
    type: "Lunch",
    pillar: "nutrition",
    date: null,
    week,
    matches: [],
  };
  const report = {
    type: "Lunch",
    pillar: "nutrition",
    week,
    count: 2,
    mode: "total",
  };
  const basis = { week, version: 2 };
  send.mockResolvedValueOnce({
    text: "Review.",
    receipts: [],
    draft: {
      report,
      basis: { week, version: 1 },
      activities: [item, item],
      reads: [],
    },
  });
  confirm
    .mockRejectedValueOnce(new ConvexError("COUNT_CHANGED"))
    .mockResolvedValueOnce([saved]);
  countReview.mockResolvedValueOnce({
    known: 1,
    basis,
    items: [item],
    choices: [],
  });
  await render();
  await submit();
  await click("Save activity");
  expect(countReview.mock.calls[0][1].report).toEqual(report);
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain("1 already logged");
  expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
  await click("Save activity");
  expect(confirm.mock.calls[1][0]).toMatchObject({ basis, activities: [item] });
});

test("same-name flexible commitments show their own pillar and frequency before selection", async () => {
  const week = "2026-W51";
  const row = {
    type: "Walk",
    pillar: "movement",
    week,
    date: null,
    matches: [],
  };
  const planned = {
    type: "Check in",
    date: null,
    schedule: "",
    criteria: { kind: "done" },
    goalIds: [],
  };
  send.mockResolvedValueOnce({
    text: "Review.",
    receipts: [],
    draft: {
      basis: { week, version: 1 },
      activities: [row],
      reads: [],
      choices: [
        {
          plannedId: "stress",
          version: 1,
          planned: { ...planned, pillar: "stress", times: 2 },
        },
        {
          plannedId: "friend",
          version: 2,
          planned: { ...planned, pillar: "connection", times: 3 },
        },
      ],
    },
  });
  confirm.mockResolvedValueOnce([saved]);
  await render();
  await submit();
  const matches =
    editor()!.querySelectorAll<HTMLInputElement>('[name="match"]');
  expect(matches[0].closest("label")!.textContent).toContain(
    "Stress · 2 times",
  );
  expect(matches[1].closest("label")!.textContent).toContain(
    "Social connection · 3 times",
  );
  await updateView(() => matches[1].click());
  expect(matches[0].checked).toBe(false);
  await click("Save activity");
  expect(confirm.mock.calls[0][0].activities[0].matches).toMatchObject([
    {
      plannedId: "friend",
      version: 2,
      decision: { basis: "shared", targetPillar: "connection" },
    },
  ]);
});

test("Plan & progress can cancel a pause or confirm just the selected invitations", async () => {
  const id = "walk" as GoalId;
  goalState = {
    goals: [
      { id, words: "Walk", pillar: "movement", version: 1, status: "active" },
    ],
    revision: 2,
    focusId: id,
  };
  countReview.mockResolvedValue({
    revision: 2,
    actions: ["a"],
    routines: ["b"],
    reminders: ["c"],
    labels: { a: "Walk today", b: "Repeat on Fridays", c: "Email tomorrow" },
  });
  window.history.replaceState(null, "", "#this-week");
  await renderApp();
  await click("Pause goal");
  expect(container.textContent).toContain("Repeat on Fridays");
  await click("Cancel pause");
  expect(changeGoal).not.toHaveBeenCalled();
  await click("Pause goal");
  const checkbox = [...container.querySelectorAll("label")]
    .find((l) => l.textContent?.includes("Email tomorrow"))!
    .querySelector("input")!;
  await updateView(() => checkbox.click());
  await navigate("Coach");
  await navigate("Plan & progress");
  await click("Confirm pause");
  expect(changeGoal).toHaveBeenCalledExactlyOnceWith({
    recordId: "r",
    id,
    status: "paused",
    revision: 2,
    selected: { revision: 2, actions: [], routines: [], reminders: ["c"] },
  });
});

test("Coach shows the exact goal and names a replacement supporting goal before approval", async () => {
  const words = "Spend time outdoors";
  send.mockResolvedValueOnce({
    text: "Review",
    receipts: [],
    proposal: {
      ...proposal,
      change: { kind: "createGoal", words, pillar: "movement" },
    },
  });
  await render();
  await submit();
  expect(container.querySelector(".proposal")?.textContent).toContain(words);
  expect(respond).not.toHaveBeenCalled();
  respond.mockResolvedValueOnce({ proposalId: "p", state: "applied" });
  await click("Accept");
  expect(container.textContent).toContain("Goal saved.");
  send.mockResolvedValueOnce({
    text: "Review",
    receipts: [],
    proposal: {
      ...proposal,
      id: "new",
      goalNames: { g: words },
      change: { kind: "reviseActivity", patch: { goalIds: ["g"] } },
    },
  });
  await submit("Link that goal");
  expect(container.textContent).toContain("Goal saved.");
  expect(container.querySelector(".proposal")?.textContent).toContain(
    `Supports ${words}`,
  );
});

test("a corrected receipt shows the new details and keeps edited notes out of the next request", async () => {
  send
    .mockResolvedValueOnce({
      draft: { ...draft, reads: [] },
      text: "Review.",
      receipts: [],
    })
    .mockResolvedValueOnce({ text: "Yes", receipts: [] });
  confirm.mockResolvedValueOnce([saved]);
  await render();
  await submit();
  await click("Save activity");
  const receipt = () => container.querySelector(".chat-receipt")?.textContent;
  expect(receipt()).toMatch(/Walk.*20 minutes/);
  await click("Review entry");
  const entry = container.querySelector('[aria-label="Review saved entry"]')!;
  for (const [name, value] of Object.entries({
    type: "Ride",
    minutes: "15",
    date: "2026-12-19",
    notes: "Private note",
  })) {
    const field = entry.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
    field.value = value;
    await updateView(() => {
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  await click("Save changes");
  expect(receipt()).toMatch(/Ride.*2026-12-19.*15 minutes/);
  expect(container.textContent).not.toContain("Private note");
  await submit("Did that save?");
  expect(JSON.stringify(send.mock.calls[1][0])).not.toContain("Private note");
});

test("Coach opens the Settings review with chat unavailable", async () => {
  chatOff = true;
  consentVersion = null;
  window.history.replaceState(null, "", "#coach");
  await renderApp();
  const reviewLink = container.querySelector<HTMLAnchorElement>(
    'a[href="#settings/privacy"]',
  );
  expect(reviewLink?.getAttribute("href")).toBe("#settings/privacy");
  expect(reviewLink!.parentElement?.querySelector("p")?.textContent).toBe(
    "Your four-week review is ready.",
  );
  expect(container.querySelector('[name="sleep"]')).toBeNull();
  await updateView(() => reviewLink!.click());
  const privacyHeading = [...container.querySelectorAll("h3")].find(
    (h) => h.textContent === "Privacy & sharing",
  );
  expect(document.activeElement).toBe(privacyHeading);
  expect(
    container.querySelectorAll(
      'section[aria-label="Private lifestyle review"] input',
    ),
  ).toHaveLength(6);
  await click("Close private lifestyle review");
  expect(send).not.toHaveBeenCalled();
});

test("a rating change drops a lost retry and previous echoes but keeps the composer", async () => {
  send
    .mockResolvedValueOnce({
      text: "echo-sentinel",
      receipts: [],
      reviewSnapshotId: "old",
    })
    .mockRejectedValueOnce(new Error("lost"))
    .mockResolvedValueOnce(reply);
  await render();
  await submit();
  await submit("lost message");
  const input = container.querySelector<HTMLTextAreaElement>(
    "textarea[name=message]",
  )!;
  input.value = "Fresh";
  await render(1, "r", true, 1);
  expect(container.textContent).not.toContain("Retry");
  expect(input.value).toBe("Fresh");
  await click("Send");
  const [request] = send.mock.calls[2];
  expect(request.contextVersion).toBe(1);
  expect(request.reviewSnapshotId).toBeUndefined();
  expect(request.messages).toEqual([{ role: "user", content: "Fresh" }]);
});

test.each(["subscription", "mutation", "late answer"])(
  "rating withdrawal during %s preserves the receipt without a stale read",
  async (order) => {
    send.mockResolvedValueOnce(invitation);
    const pending = deferred<(typeof saved)[]>();
    confirm.mockReturnValueOnce(pending.promise);
    const answer = deferred<{ text: string }>();
    resume.mockReturnValueOnce(answer.promise);
    await render();
    await submit();
    await click("Save activity");
    if (order === "late answer")
      await updateView(() => pending.resolve([saved]));
    if (order === "subscription")
      observed = { state: "complete", receipts: [saved] };
    await render(1, "r", true, 1);
    await updateView(() => pending.resolve([saved]));
    await updateView(() => answer.resolve({ text: "echo-sentinel" }));
    expect(resume.mock.calls.length).toBe(order === "late answer" ? 1 : 0);
    expect(container.textContent).not.toMatch(/echo-sentinel|Retry answer/);
    expect(container.textContent).toContain("Activity saved.");
    expect(container.textContent).toContain("Ask again");
    expect(confirm.mock.calls.length).toBe(1);
  },
);

test.each(
  ["withdrawal", "correction", "renewal"].flatMap((change) =>
    ["finish", "expiry"].map((how) => ({ change, how })),
  ),
)(
  "a concurrent $change clears the next SDK request after proposal retirement at $how",
  async ({ change, how }) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-20T18:00:00Z"));
    vi.stubEnv("COACH_MODEL", "fixture");
    vi.stubEnv("KILO_API_KEY", "fictional-key");
    try {
      const { alice, t, aliceId, initialRevision, activatePrompt } =
        await newPilot();
      const other = t.withIdentity({ subject: aliceId });
      const recordId = await startFixtureRecord(alice);
      const conversationId = "tab";
      await alice.mutation(api.lifestyleReviews.submit, {
        recordId,
        revision: 0,
        values: { sleep: 3 },
      });
      const { id } = (
        await alice.query(api.lifestyleReviews.history, {
          recordId,
          asOf: "2026-12-20",
        })
      ).reviews[0].ratings[0];
      await alice.mutation(api.lifestyleReviews.share, {
        recordId,
        id,
        version: 1,
        sharing: { kind: "now", conversationId, consentVersion: 1 },
      });
      const observations: {
        rating: boolean;
        echo: boolean;
        proposal: boolean;
        fresh: boolean;
      }[] = [];
      vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
        const { messages, model } = JSON.parse(String(init.body));
        const content = messages
          .map((m: { content: string }) => m.content)
          .join("");
        observations.push({
          rating: content.includes('"pillar":"sleep"'),
          echo: content.includes("echo-sentinel"),
          proposal: String(init.body).includes("proposal-sentinel"),
          fresh: messages.at(-1).content === "Fresh",
        });
        const step = observations.length;
        const toolCall = (name: string, args: object) =>
          Response.json({
            id: "test",
            model,
            created: 0,
            object: "chat.completion",
            choices: [
              {
                index: 0,
                message: {
                  role: "assistant",
                  content: null,
                  tool_calls: [
                    {
                      type: "function",
                      id: name,
                      function: { name, arguments: JSON.stringify(args) },
                    },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
          });
        if (step === 2)
          return toolCall("beginCoachWork", { kind: "recordUpdate" });
        if (step === 3)
          return toolCall("offer", {
            reason: "proposal-sentinel",
            change: { kind: "createGoal", pillar: "sleep", words: "Rest" },
          });
        if (step === 4) {
          if (change === "withdrawal")
            await other.mutation(api.lifestyleReviews.share, {
              recordId,
              id,
              version: 2,
              sharing: { kind: "private" },
            });
          else if (change === "correction")
            await other.mutation(api.lifestyleReviews.edit, {
              recordId,
              id,
              version: 2,
              value: 4,
            });
          else {
            vi.stubEnv("COACH_MODEL", "fixture-renewed");
            const { selection } = await other.query(api.records.current);
            await other.mutation(api.records.renewConsent, {
              recordId,
              selection,
            });
            await activatePrompt(initialRevision!);
          }
          if (how === "expiry") {
            const turn = await t.run(({ db }) =>
              db.query("coachTurns").order("desc").first(),
            );
            await t.mutation(internal.coachTurns.expire, { id: turn!._id });
          }
        }
        return Response.json({
          id: "test",
          model,
          created: 0,
          object: "chat.completion",
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content:
                  step === 1
                    ? "echo-sentinel"
                    : step === 4
                      ? "late-sentinel"
                      : "OK",
              },
              finish_reason: "stop",
            },
          ],
        });
      });
      const show = async () => {
        const { record, consentVersion } = await alice.query(
          api.records.current,
        );
        await updateView(() =>
          root.render(
            <Coach
              recordId={recordId}
              conversationId={conversationId}
              contextVersion={record!.contextVersion}
              consentVersion={consentVersion}
            />,
          ),
        );
      };
      send.mockImplementation((args) => alice.action(api.coach.sendTurn, args));
      const ask = async (message: string) => {
        await submit(message);
        await act(async () => {
          const result = send.mock.results.at(-1)!.value;
          if (how === "expiry" && message === "Follow up")
            await expect(result).rejects.toThrow("TURN_CLOSED");
          else await result;
        });
      };
      await show();
      await ask("Start");
      await ask("Follow up");
      const retired = await t.run(
        async ({ db }) =>
          (await db.query("proposals").unique())?.state === "retired",
      );
      expect(retired).toBe(true);
      await show();
      await ask("Fresh");
      expect(
        /late-sentinel|proposal-sentinel/.test(container.textContent ?? ""),
      ).toBe(false);
      expect(observations).toEqual([
        { rating: true, echo: false, proposal: false, fresh: false },
        { rating: true, echo: true, proposal: false, fresh: false },
        { rating: true, echo: true, proposal: false, fresh: false },
        { rating: true, echo: true, proposal: true, fresh: false },
        { rating: false, echo: false, proposal: false, fresh: true },
      ]);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  },
);

test("Coach shows exact facts and skips and binds the choice to the reviewed turn", async () => {
  const factReview = {
    answers: { health: null, preferences: "Walk outside" },
    version: 3,
  };
  const reply = { text: "Review", receipts: [], factReview };
  send.mockResolvedValueOnce(reply).mockResolvedValueOnce(reply);
  await render();
  await submit();
  expect(container.textContent).toContain("Skip this topic");
  expect(container.textContent).toContain("Walk outside");
  expect(confirmFacts).not.toHaveBeenCalled();
  await click("Don’t save");
  expect(cancelFacts).toHaveBeenCalledOnce();
  expect(container.textContent).toContain("Answers declined.");
  expect(container.textContent).not.toContain("Walk outside");
  await submit("Revisit");
  const { recordId, conversationId, turnId } = send.mock.calls[1][0];
  await click("Save answers and record skips");
  expect(confirmFacts).toHaveBeenCalledExactlyOnceWith({
    recordId,
    conversationId,
    turnId,
    ...factReview,
  });
  expect(container.textContent).toContain("Answers saved and skips recorded.");
});

test("a correction in another tab withdraws the old review and resets the next message", async () => {
  send
    .mockResolvedValueOnce({
      text: "review-sentinel",
      receipts: [],
      factReview: { version: 1, answers: { preferences: "previous-sentinel" } },
    })
    .mockResolvedValueOnce({ text: "Fresh", receipts: [] });
  await render();
  await submit("old-sentinel");
  expect(container.textContent).toContain("previous-sentinel");
  await render(1, "r", true, 1);
  expect(container.textContent).not.toContain("previous-sentinel");
  expect(container.textContent).not.toContain("Save answers");
  await submit("Fresh");
  expect(send.mock.calls[1][0].messages).toEqual([
    { role: "user", content: "Fresh" },
  ]);
});

test.each([null, "Skip this topic"])(
  "a skip has distinct review and confirmation from saved wording (%s)",
  async (words) => {
    const factReview = { version: 1, answers: { health: words } };
    send.mockResolvedValueOnce({ text: "Review", receipts: [], factReview });
    await render();
    await submit();
    const card = container.querySelector(
      '[aria-label="Review answers to save"]',
    )!;
    expect(card.querySelector("dd")?.textContent).toEqual(
      words === null
        ? "Skip this topic"
        : "Save this wording “Skip this topic”",
    );
    await click(words === null ? "Record skip" : "Save answers");
    expect(container.textContent).toContain(
      words === null ? "Skip recorded." : "Answers saved.",
    );
    if (words === null)
      expect(container.textContent).not.toContain("Answers saved.");
    expect(confirmFacts.mock.calls.at(-1)?.[0].answers).toEqual(
      factReview.answers,
    );
  },
);

test("browsing each reviewed article outside chat sends nothing while consent is paused", async () => {
  window.history.replaceState(null, "", "#coach");
  chatOff = true;
  consentVersion = null;
  await renderApp();
  expect(
    container.querySelectorAll('[aria-label="Knowledge library"]'),
  ).toHaveLength(1);
  const libraryToggle = container.querySelector(
    '[aria-label="Knowledge library"] button',
  )!;
  expect(libraryToggle.textContent).toBe("Browse ideas");
  await click("Browse ideas");
  expect(
    Array.from(
      container.querySelectorAll('[aria-label="Knowledge library"] h3'),
      (h) => h.textContent,
    ),
  ).toEqual([
    "Physical activity",
    "Nutrition",
    "Sleep",
    "Stress",
    "Social connection",
    "Substance use",
  ]);
  expect(container.querySelector("textarea")).toBeNull();
  const { pillars } = await import("../convex/domain/actions");
  const { resourcesFor } = await import("../convex/domain/library");
  for (const article of pillars.flatMap(resourcesFor)) {
    await click(article.title);
    const opened = container.querySelector(
      "article[aria-label='Library article']",
    )!;
    expect(opened.closest('form,[role="log"]')).toBeNull();
    for (const value of [
      article.education,
      article.suggestion,
      article.example,
      article.boundary,
      article.reviewedOn,
      ...article.sources.flatMap((s) => [
        s.title,
        s.edition,
        s.section,
        s.population,
      ]),
    ]) {
      expect(opened.textContent).toContain(value);
    }
    for (const source of article.sources) {
      if (source.url)
        expect([...opened.querySelectorAll("a")].map((a) => a.href)).toContain(
          source.url,
        );
    }
  }
  chatOff = false;
  consentVersion = 1;
  await renderApp();
  expect(
    container.querySelectorAll('[aria-label="Knowledge library"]'),
  ).toHaveLength(1);
  for (const write of [
    send,
    resume,
    confirm,
    confirmFacts,
    cancelFacts,
    respond,
    createGoal,
    focusGoal,
    changeGoal,
  ])
    expect(write).not.toHaveBeenCalled();
});

test.each(["reject", "error"])(
  "switch waits for sign-out and recovers from OAuth %s",
  async (failure) => {
    viewer.status = "invitationRequired";
    window.history.replaceState(null, "", "/#week");
    const returnTo = window.location.href;
    const pending = deferred<void>();
    signOut.mockReturnValue(pending.promise);
    if (failure === "reject") signIn.mockRejectedValueOnce(new Error());
    else signIn.mockResolvedValueOnce({ status: "error" });
    await renderApp();
    await click("Switch Google account");
    expect(signOut).toHaveBeenCalledOnce();
    expect(signIn).not.toHaveBeenCalled();
    authenticated = false;
    window.history.replaceState(null, "", "/");
    await renderApp();
    await updateView(() => pending.resolve());
    expect(signOut.mock.invocationCallOrder[0]).toBeLessThan(
      signIn.mock.invocationCallOrder[0],
    );
    expect(signIn).toHaveBeenCalledWith({ redirectTo: returnTo });
    expect(container.querySelector('[role="alert"]')?.textContent).toMatch(
      /try again/i,
    );
    signIn.mockResolvedValueOnce({
      status: "redirect",
      redirect: new URL("https://example.test"),
    });
    await click("Continue with Google");
    expect(signIn).toHaveBeenLastCalledWith({ redirectTo: returnTo });
    expect(signOut).toHaveBeenCalledOnce();
  },
);

test("retains the invitation and retries failed sign-out", async () => {
  viewer.status = "invitationRequired";
  signOut.mockRejectedValueOnce(new Error());
  await renderApp();
  await click("Switch Google account");
  expect(container.textContent).toContain(viewer.verifiedEmail);
  expect(container.querySelector('[role="alert"]')?.textContent).toMatch(
    /try again/i,
  );
  expect(signIn).not.toHaveBeenCalled();
  signIn.mockResolvedValueOnce({
    status: "redirect",
    redirect: new URL("https://example.test"),
  });
  await click("Switch Google account");
  expect(signOut).toHaveBeenCalledTimes(2);
  expect(signIn).toHaveBeenCalledOnce();
});

test("standalone sign-out abandons a failed account switch and uses the new destination", async () => {
  viewer.status = "invitationRequired";
  window.history.replaceState(null, "", "/#coach");
  signOut.mockRejectedValueOnce(new Error());
  await renderApp();
  await click("Switch Google account");
  expect(container.querySelector('[role="alert"]')).toBeTruthy();
  await click("Sign out");
  authenticated = false;
  window.history.replaceState(null, "", "/#settings");
  await renderApp();
  expect.soft(container.querySelector('[role="alert"]')).toBeNull();
  signIn.mockResolvedValueOnce({
    status: "redirect",
    redirect: new URL("https://example.test"),
  });
  await click("Continue with Google");
  expect(signIn).toHaveBeenCalledExactlyOnceWith({
    redirectTo: window.location.href,
  });
});
