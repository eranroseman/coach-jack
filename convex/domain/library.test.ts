import { expect, test } from "vitest";
import { pillars } from "./actions";
import { catalog, resource, resourcesFor } from "./library";

test("each pillar has reviewed articles and only approved IDs resolve", () => {
  expect(pillars.every((p) => resourcesFor(p).length > 0)).toBe(true);
  for (const pillar of pillars) {
    for (const article of resourcesFor(pillar)) {
      expect(article.pillar).toBe(pillar);
      expect(article.reviewedOn).not.toBeNull();
      expect(resource(article.id)).toEqual(article);
    }
  }
  expect(resource("absent")).toBeNull();
  const draft = { ...resourcesFor("movement")[0], reviewedOn: null };
  const library = catalog.parse([draft]);
  expect(library.resource(draft.id)).toBeNull();
  expect(library.resourcesFor("movement")).toEqual([]);
  expect(library.index).toEqual([]);
});

test("reject duplicate IDs, missing attribution and malformed review dates", () => {
  const article = resourcesFor("movement")[0];
  const source = article.sources[0];
  expect(catalog.safeParse([article, article]).success).toBe(false);
  for (const sources of [
    [],
    [{ ...source, edition: undefined }],
    [{ ...source, population: " " }],
    [{ ...source, url: "javascript:alert()" }],
  ]) {
    expect(catalog.safeParse([{ ...article, sources }]).success).toBe(false);
  }
  expect(
    catalog.safeParse([{ ...article, reviewedOn: "2026-02-30" }]).success,
  ).toBe(false);
});
