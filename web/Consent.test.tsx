// @vitest-environment happy-dom
import { ConvexError } from "convex/values";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { newPilot } from "../convex/test.setup";
import { Consent } from "./Consent";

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
  "the first save notice matches the gateway request with model override %j",
  async (override) => {
    vi.stubEnv("COACH_MODEL", override);
    vi.stubEnv("KILO_API_KEY", "fictional-key");
    const { alice } = await newPilot();
    const { selection } = await alice.query(api.records.current);
    const start = vi.fn((timeZone: string) =>
      alice.mutation(api.records.start, { timeZone, selection }),
    );
    await act(async () =>
      root.render(<Consent selection={selection} start={start} />),
    );
    expect(container.textContent).toContain("Your private coaching record");
    expect(container.textContent).toContain("Convex");
    expect(container.textContent).toContain("Kilo AI Gateway");
    expect(container.textContent).toContain("retention");
    expect(start).not.toHaveBeenCalled();

    const button = container.querySelector("button");
    expect(button?.textContent).toBe("Start my coaching record");
    const input = container.querySelector("input")!;
    input.value = "America/Chicago";
    await act(async () => button!.click());
    expect(start).toHaveBeenCalledExactlyOnceWith("America/Chicago");
    const { record, consentVersion } = await alice.query(api.records.current);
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
    await alice.action(api.coach.sendTurn, {
      recordId: record!.recordId,
      consentVersion: consentVersion!,
      contextVersion: record!.contextVersion,
      conversationId: "tab",
      turnId: "one",
      sequence: 1,
      messages: [{ role: "user", content: "Hello" }],
    });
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
  const start = vi
    .fn()
    .mockRejectedValueOnce(new ConvexError("INVALID_TIME_ZONE"))
    .mockResolvedValue(null);
  await act(async () =>
    root.render(
      <Consent
        selection={{ model: "chosen-model", providers: ["azure"] }}
        start={start}
      />,
    ),
  );
  const input = container.querySelector("input")!;
  const button = container.querySelector("button")!;
  input.value = "Invalid/Fixture";
  button.focus();
  await act(async () => button.click());

  const error = container.querySelector('[role="alert"]')!;
  expect(error.textContent).toContain("America/Chicago");
  expect(input.getAttribute("aria-describedby")).toBe(error.id);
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
