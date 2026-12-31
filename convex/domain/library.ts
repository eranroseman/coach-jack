import { z } from "zod";
import { pillars, type Pillar } from "./actions";
import articles from "./resources.json";

const text = z.string().trim().min(1);
const source = z.strictObject({
  title: text,
  edition: text,
  section: text,
  population: text,
  url: z.url({ protocol: /^https$/ }).optional(),
});
const article = z.strictObject({
  id: text.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  pillar: z.enum(pillars),
  title: text,
  education: text,
  suggestion: text,
  example: text,
  boundary: text,
  sources: z.array(source).min(1),
  reviewedOn: z.iso.date().nullable(),
});
export type Resource = z.infer<typeof article>;

export const catalog = z.array(article).transform((entries, ctx) => {
  const seen = new Set<string>();
  const approved = new Map<string, Resource>();
  entries.forEach((entry, i) => {
    if (seen.has(entry.id))
      ctx.addIssue({
        code: "custom",
        path: [i, "id"],
        message: `Duplicate resource ID "${entry.id}"`,
      });
    seen.add(entry.id);
    if (entry.reviewedOn !== null) approved.set(entry.id, entry);
  });
  const reviewed = [...approved.values()];
  return {
    index: reviewed.map(({ id, title }) => ({ id, title })),
    resourcesFor: (pillar: Pillar) =>
      reviewed.filter((entry) => entry.pillar === pillar),
    resource: (id: string) => approved.get(id) ?? null,
  };
});

export const {
  index: resourceIndex,
  resourcesFor,
  resource,
} = catalog.parse(articles);
