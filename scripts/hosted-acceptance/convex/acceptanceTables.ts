import { defineTable } from "convex/server";
import { v } from "convex/values";
import { projectedStep } from "./acceptanceProjection";
import type { turnFields } from "./schema";

export function evidenceTables(fields: typeof turnFields) {
  return {
    acceptanceFixtures: defineTable({ accountId: v.id("users") }).index(
      "by_account",
      ["accountId"],
    ),
    acceptanceTurns: defineTable({
      accountId: v.id("users"),
      ...fields,
      revisionId: v.union(v.id("coachPromptRevisions"), v.null()),
      steps: v.array(projectedStep),
    }).index("by_turn", ["accountId", "recordId", "conversationId", "turnId"]),
  };
}
