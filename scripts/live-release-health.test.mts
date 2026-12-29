// @vitest-environment node
import { expect, test, vi } from "vitest";
import { verifyStaticRelease } from "./live-release-health.mts";

const siteUrl = "https://app.example.invalid";
const appCommit = "a".repeat(40);
const entry = "/assets/index-fixture.js";

function fixture(mode = "healthy"): typeof fetch {
  return async (input, options) => {
    const url = new URL(String(input));
    expect(url.origin).toBe(siteUrl);
    expect(options).toMatchObject({
      method: "GET",
      cache: "no-store",
      redirect: "error",
      credentials: "omit",
    });
    if (url.pathname === "/release.json") {
      if (mode === "fallback") {
        return new Response("<html></html>", {
          headers: { "content-type": "text/html" },
        });
      }
      return Response.json({
        version: 1,
        appCommit: mode === "stale" ? "b".repeat(40) : appCommit,
      });
    }
    if (url.pathname === "/") {
      if (mode === "redirect") {
        return Response.redirect("https://other.example.invalid/", 302);
      }
      const src =
        mode === "external" ? "https://other.example.invalid/main.js" : entry;
      const shellCommit = mode === "stale shell" ? "b".repeat(40) : appCommit;
      const script = `<script type="module" src="${src}"></script>`;
      return new Response(
        `<!doctype html><html><head><meta name="coach-jack-release" content="${shellCommit}"></head><body>${
          mode === "inert module" ? `<template>${script}</template>` : script
        }</body></html>`,
        {
          headers: { "content-type": "text/html; charset=utf-8" },
        },
      );
    }
    expect(url.pathname).toBe(entry);
    return new Response("console.log('fixture');", {
      headers: { "content-type": "application/javascript" },
      status: mode === "asset" ? 503 : 200,
    });
  };
}

test("requires the exact same-origin marker and reachable app shell", async () => {
  const goodFetch = fixture();
  await expect(
    verifyStaticRelease({ siteUrl, appCommit }, goodFetch),
  ).resolves.toBeUndefined();
});

test.each([
  "stale",
  "stale shell",
  "inert module",
  "redirect",
  "fallback",
  "asset",
  "external",
])("rejects a %s response after the propagation window", async (mode) => {
  vi.useFakeTimers();
  try {
    const check = verifyStaticRelease({ siteUrl, appCommit }, fixture(mode));
    const observed = check.catch((error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(observed).resolves.toBe(
      "Could not verify the served app release.",
    );
  } finally {
    vi.useRealTimers();
  }
});

test("rechecks the marker, shell, and asset when publishing finishes within the window", async () => {
  vi.useFakeTimers();
  try {
    let propagated = false;
    const publishingFetch: typeof fetch = (input, options) =>
      fixture(propagated ? "healthy" : "stale")(input, options);
    const check = expect(
      verifyStaticRelease({ siteUrl, appCommit }, publishingFetch),
    ).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(2_000);
    propagated = true;
    await vi.advanceTimersByTimeAsync(1_000);
    await check;
  } finally {
    vi.useRealTimers();
  }
});
