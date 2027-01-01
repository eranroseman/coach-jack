// @vitest-environment happy-dom
import { ConvexError } from "convex/values";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { newPilot } from "../convex/test.setup";
import { Consent, RecordSetup } from "./Consent";

let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test.each(["", "evaluated-model"])(
  "the chat notice matches the gateway request with model override %j",
  async (override) => {
    vi.stubEnv("COACH_MODEL", override);
    vi.stubEnv("KILO_API_KEY", "fictional-key");
    const { alice } = await newPilot();
    const { selection } = await alice.query(api.records.current);
    let route: typeof selection | undefined;
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const { model, provider } = JSON.parse(String(init.body));
      route = { model, providers: provider.only };
      return Response.json({
        id: "test",
        model,
        created: 0,
        object: "chat.completion",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "Hello" },
            finish_reason: "stop",
          },
        ],
      });
    });
    const start = vi.fn((timeZone: string) =>
      alice.mutation(api.records.start, { timeZone }),
    );
    await act(async () => root.render(<RecordSetup start={start} />));
    expect(container.textContent).toContain("Your private coaching record");
    expect(container.textContent).toContain("Convex");
    expect(container.textContent).not.toContain("Kilo AI Gateway");
    expect(start).not.toHaveBeenCalled();

    const button = container.querySelector("button");
    expect(button?.textContent).toBe("Start my coaching record");
    const input = container.querySelector("input")!;
    input.value = "America/Chicago";
    await act(async () => button!.click());
    expect(start).toHaveBeenCalledExactlyOnceWith("America/Chicago");
    const { record, consentVersion } = await alice.query(api.records.current);
    expect(consentVersion).toBeNull();
    const send = (consentVersion: number) =>
      alice.action(api.coach.sendTurn, {
        recordId: record!.recordId,
        consentVersion,
        contextVersion: record!.contextVersion,
        conversationId: "tab",
        turnId: "one",
        sequence: 1,
        messages: [{ role: "user", content: "Hello" }],
      });
    await expect(send(1)).rejects.toThrow("CONSENT_REQUIRED");
    await act(async () =>
      root.render(
        <Consent
          kind="first"
          selection={selection}
          onReturnToWeek={vi.fn()}
          renew={() =>
            alice.mutation(api.records.renewConsent, {
              recordId: record!.recordId,
              selection,
            })
          }
        />,
      ),
    );
    expect(container.textContent).toContain("Kilo AI Gateway");
    expect(container.textContent).toContain("retention");
    expect(route).toBeUndefined();
    await act(async () => container.querySelector("button")!.click());
    const current = await alice.query(api.records.current);
    expect(current.consentVersion).toBe(1);
    expect(route).toBeUndefined();
    await send(current.consentVersion!);
    expect(route).toEqual(selection);
    expect(container.querySelector("strong")?.textContent).toBe(
      override || "openai/gpt-6-luna",
    );
    expect(container.textContent).toContain(
      "Amazon Bedrock, Azure, or Google Vertex only",
    );
  },
);

test("a stale notice needs another explicit agreement with the updated providers", async () => {
  const renew = vi
    .fn()
    .mockRejectedValueOnce(new ConvexError("CONSENT_REQUIRED"))
    .mockResolvedValue(null);
  const show = (providers: string[]) =>
    act(async () =>
      root.render(
        <Consent
          selection={{ model: "chosen-model", providers }}
          kind="renew"
          onReturnToWeek={vi.fn()}
          renew={renew}
        />,
      ),
    );
  await show(["azure"]);
  expect(container.querySelector("input")).toBeNull();
  expect(container.textContent).toContain("Azure only");
  expect(container.textContent).not.toContain("Amazon Bedrock");
  const agree = () =>
    act(async () => container.querySelector("button")!.click());
  await agree();
  await show(["another-provider"]);
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Review the updated notice",
  );
  expect(container.textContent).toContain("another-provider only");
  expect(container.textContent).not.toContain("Azure");
  expect(renew).toHaveBeenCalledTimes(1);
  await agree();
  expect(renew).toHaveBeenCalledTimes(2);
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

test("an invalid first-use time zone keeps the entered value and moves focus to its error", async () => {
  const dateTimeFormat = Intl.DateTimeFormat;
  vi.stubGlobal("Intl", {
    DateTimeFormat: () => dateTimeFormat("en", { timeZone: "UTC" }),
    supportedValuesOf: () => ["America/Chicago", "America/Chicago"],
  });
  const start = vi
    .fn()
    .mockRejectedValueOnce(new ConvexError("INVALID_TIME_ZONE"))
    .mockResolvedValue(null);
  await act(async () => root.render(<RecordSetup start={start} />));
  expect(
    container
      .querySelector('input[list="record-start-time-zones"]')
      ?.getAttribute("list"),
  ).toBe("record-start-time-zones");
  expect(
    container.querySelector('datalist option[value="UTC"]'),
  ).not.toBeNull();
  expect(
    container.querySelectorAll('datalist option[value="America/Chicago"]'),
  ).toHaveLength(1);
  const input = container.querySelector("input")!;
  const helpId = input.getAttribute("aria-describedby")!;
  expect(document.getElementById(helpId)?.textContent).toContain(
    "action dates, week boundaries and reminder times",
  );
  const button = container.querySelector("button")!;
  input.value = "Invalid/Fixture";
  button.focus();
  await act(async () => button.click());

  const error = container.querySelector('[role="alert"]')!;
  expect(error.textContent).toContain("America/Chicago");
  expect(input.getAttribute("aria-describedby")?.split(" ")).toEqual(
    expect.arrayContaining([error.id, helpId]),
  );
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("Invalid/Fixture");

  await act(async () => {
    input.value = "America/Chicago";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(input.hasAttribute("aria-invalid")).toBe(false);
  await act(async () => button.click());
  expect(start).toHaveBeenLastCalledWith("America/Chicago");
});

test.each([
  { model: "  ", providers: ["azure"] },
  { model: "model", providers: [] },
])("unavailable chat returns to Week for %j", async (selection) => {
  const renew = vi.fn(),
    onReturnToWeek = vi.fn();
  await act(async () =>
    root.render(
      <Consent
        kind="first"
        selection={selection}
        renew={renew}
        onReturnToWeek={onReturnToWeek}
      />,
    ),
  );
  expect(container.textContent).toContain("Chat is unavailable");
  expect(container.textContent).not.toContain("Agree and open chat");
  await act(async () => container.querySelector("button")!.click());
  expect(onReturnToWeek).toHaveBeenCalledOnce();
  expect(renew).not.toHaveBeenCalled();
});
