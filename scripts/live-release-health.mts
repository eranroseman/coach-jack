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

// Inspect the quoted script attributes emitted by the production Vite build.
function moduleEntry(html: string) {
  const markup = html.replace(/<!--[\s\S]*?-->/g, "");
  requireMatch(!/<base\b/i.test(markup));
  for (const [, attributes] of markup.matchAll(/<script\s+([^>]+)>/gi)) {
    const values = new Map(
      Array.from(
        attributes.matchAll(/(?:^|\s)([\w-]+)\s*=\s*(["'])(.*?)\2/g),
        ([, key, , value]) => [key.toLowerCase(), value],
      ),
    );
    const src = values.get("src");
    if (values.get("type") === "module" && src) return src;
  }
}

export async function verifyStaticRelease(
  { siteUrl, appCommit }: { siteUrl: string; appCommit: string },
  fetcher: typeof fetch = fetch,
): Promise<void> {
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
      site.href === `${site.origin}/` &&
      commit.test(appCommit),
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
      requireMatch(parsed.success && parsed.data.appCommit === appCommit);

      const shell = await get(site, ["text/html"]);
      const entry = moduleEntry(await shell.text());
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
      return;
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
