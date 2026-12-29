import { Window } from "happy-dom";
import { z } from "zod";

const commit = /^[a-f0-9]{40}$/;
const markerSchema = z.strictObject({
  version: z.literal(1),
  appCommit: z.string().regex(commit),
});
const errorMessage = "Could not verify the served app release.";

function requireMatch(condition: unknown): asserts condition {
  if (!condition) throw new Error(errorMessage);
}

function contentType(response: Response) {
  return response.headers
    .get("content-type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();
}

function moduleEntry(html: string, appCommit: string) {
  const window = new Window({
    settings: {
      enableJavaScriptEvaluation: false,
      disableJavaScriptFileLoading: true,
      enableCSSFileLoading: false,
      enableImageFileLoading: false,
      enableIframePageLoading: false,
      navigation: {
        disableMainFrameNavigation: true,
        disableChildFrameNavigation: true,
        disableChildPageNavigation: true,
      },
      fetch: {
        interceptor: {
          async beforeAsyncRequest() {
            throw new Error(errorMessage);
          },
          beforeSyncRequest() {
            throw new Error(errorMessage);
          },
        },
      },
    },
  });
  try {
    const document = new window.DOMParser().parseFromString(html, "text/html");
    const stamps = document.querySelectorAll(
      'head > meta[name="coach-jack-release"]',
    );
    requireMatch(
      stamps.length === 1 && stamps[0].getAttribute("content") === appCommit,
    );
    requireMatch(!document.querySelector("base"));

    const entries = [
      ...document.querySelectorAll('script[type="module"][src]'),
    ].filter(
      (script) =>
        script instanceof window.HTMLScriptElement &&
        !script.closest("template, noscript, iframe"),
    );
    requireMatch(entries.length === 1);
    return entries[0].getAttribute("src");
  } finally {
    window.close();
  }
}

export async function verifyStaticRelease(
  { siteUrl, appCommit }: { siteUrl: string; appCommit: string },
  fetcher: typeof fetch = fetch,
): Promise<void> {
  requireMatch(commit.test(appCommit));
  await readStaticRelease(siteUrl, fetcher, appCommit);
}

export async function readStaticRelease(
  siteUrl: string,
  fetcher: typeof fetch = fetch,
  expected?: string,
): Promise<string> {
  let site: URL;
  try {
    site = new URL(siteUrl);
  } catch {
    throw new Error(errorMessage);
  }
  requireMatch(
    (site.protocol === "https:" ||
      (site.protocol === "http:" &&
        ["127.0.0.1", "[::1]", "localhost"].includes(site.hostname))) &&
      site.href === `${site.origin}/`,
  );

  const deadline = Date.now() + 30_000;
  async function get(url: URL, allowedTypes: string[]) {
    requireMatch(url.origin === site.origin && !url.username && !url.password);
    const remaining = deadline - Date.now();
    requireMatch(remaining > 0);
    const response = await fetcher(url.href, {
      method: "GET",
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      headers: { "cache-control": "no-cache" },
      signal: AbortSignal.timeout(Math.min(10_000, remaining)),
    });
    const mediaType = contentType(response);
    requireMatch(
      response.ok &&
        !response.redirected &&
        (!response.url || response.url === url.href) &&
        mediaType &&
        allowedTypes.includes(mediaType),
    );
    return response;
  }

  while (Date.now() < deadline) {
    try {
      const marker = await get(new URL("/release.json", site), [
        "application/json",
      ]);
      const parsed = markerSchema.safeParse(await marker.json());
      requireMatch(
        parsed.success && (!expected || parsed.data.appCommit === expected),
      );
      const { appCommit } = parsed.data;

      const shell = await get(site, ["text/html"]);
      const entry = moduleEntry(await shell.text(), appCommit);
      requireMatch(entry);
      const asset = new URL(entry, site);
      requireMatch(
        /^\/assets\/[A-Za-z0-9._-]+\.m?js$/.test(asset.pathname) &&
          !asset.search &&
          !asset.hash,
      );
      const script = await get(asset, [
        "text/javascript",
        "application/javascript",
      ]);
      requireMatch((await script.text()).trim());
      return appCommit;
    } catch {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(1_000, remaining)),
      );
    }
  }
  throw new Error(errorMessage);
}
