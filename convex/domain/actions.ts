export const pillars = [
  "movement",
  "nutrition",
  "sleep",
  "stress",
  "connection",
  "substances",
] as const;

export type Pillar = (typeof pillars)[number];

export type Criteria =
  | { kind: "done" }
  | { kind: "minutes"; minutes: number; intensity?: string }
  | { kind: "strength"; sets: number; reps: number };

export type Report = {
  minutes?: number | null;
  intensity?: string;
  repsBySet?: (number | null)[];
};
