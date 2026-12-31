export const pillars = [
  "movement",
  "nutrition",
  "sleep",
  "stress",
  "connection",
  "substances",
] as const;

export type Pillar = (typeof pillars)[number];

export const pillarLabels: Record<Pillar, string> = {
  movement: "Physical activity",
  nutrition: "Nutrition",
  sleep: "Restorative sleep",
  stress: "Stress management",
  connection: "Positive social connection",
  substances: "Avoidance of risky substances",
};

export type Criteria =
  | { kind: "done" }
  | { kind: "minutes"; minutes: number; intensity?: string }
  | { kind: "strength"; sets: number; reps: number };

export type Report = {
  minutes?: number | null;
  intensity?: string;
  repsBySet?: (number | null)[];
};

export function describeCriteria(criteria: Criteria) {
  switch (criteria.kind) {
    case "done":
      return "Doing the action";
    case "minutes":
      return [`${criteria.minutes} min`, criteria.intensity]
        .filter(Boolean)
        .join(" · ");
    case "strength":
      return `${criteria.sets} sets of ${criteria.reps} reps`;
  }
}
