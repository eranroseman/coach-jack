import type { Pillar } from "./actions";
import type { IsoWeek } from "./calendar";
import type { Match } from "../actionMatches";
import type { PlannedDraft } from "./outcomes";

export type CountBasis = { week: IsoWeek; version: number };
export type WeeklyReport = {
  week: IsoWeek;
  pillar: Pillar;
  type: string;
  count: number;
  mode: "total" | "additional" | "ambiguous";
};

export function additionalCount(
  known: number,
  reported: number,
  mode: WeeklyReport["mode"],
): number | "clarify" {
  if (!Number.isSafeInteger(reported) || reported < 0) return "clarify";
  if (mode === "additional" || known === 0) return reported;
  if (mode === "ambiguous" || reported < known) return "clarify";
  return reported - known;
}

export type MatchChoice = Pick<Match, "plannedId" | "version"> & {
  planned: PlannedDraft;
};

// Derive the same agreement for display and server-side verification.
export function matchFor(
  { pillar, type, week }: Pick<WeeklyReport, "type" | "week" | "pillar">,
  { plannedId, version, planned }: MatchChoice,
): Match | undefined {
  if (
    planned.pillar === pillar &&
    planned.type.trim().toLowerCase() === type.trim().toLowerCase()
  )
    return { plannedId, version, decision: { basis: "attempt" } };
  if (
    planned.pillar === "movement" ||
    planned.criteria.kind !== "done" ||
    planned.pillar === pillar
  )
    return;
  return {
    plannedId,
    version,
    decision: {
      basis: "shared",
      pillar,
      type: type.trim(),
      week,
      targetPillar: planned.pillar,
      targetType: planned.type,
    },
  };
}
