import { tool, type ToolSet } from "ai";
import { ConvexError } from "convex/values";
import { z } from "zod";
import { internal } from "./_generated/api";
import type { ActionCtx } from "./_generated/server";
import { coachToolEvidence } from "./coachToolEvidence";
import type { DraftState } from "./coach";
import { COACH_STEP_LIMIT } from "./coachTurns";
import { pillars } from "./domain/actions";
import { weekOf, type LocalDate } from "./domain/calendar";
import type { PlannedId } from "./domain/outcomes";
import type { PlanChange } from "./proposals";
import type { Turn } from "./turnAccess";
export const text = z.string().trim().min(1);
export const optionalDraftText = text
  .nullish()
  .transform((value) => value ?? undefined);
const minutes = z.number().int().positive();
const pillar = z.enum(pillars);
const criteria = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("done") }),
  z.object({ kind: z.literal("minutes"), minutes, intensity: text.optional() }),
  z.object({ kind: z.literal("strength"), sets: minutes, reps: minutes }),
]);
// Leave legacy-only inputs and conflicts to the domain's normal validation.
function combineTimedFields<
  T extends {
    criteria?: z.infer<typeof criteria>;
    minutes?: number;
    intensity?: string;
  },
>(input: T) {
  const { criteria: measure, minutes, intensity, ...rest } = input;
  if (
    measure?.kind !== "minutes" ||
    (minutes !== undefined && minutes !== measure.minutes) ||
    (intensity !== undefined &&
      measure.intensity !== undefined &&
      intensity !== measure.intensity)
  )
    return input;
  return { ...rest, criteria: intensity ? { ...measure, intensity } : measure };
}

const planned = z.object({
  type: text,
  date: text.nullable(),
  schedule: z.string(),
  localTime: text.optional(),
  pillar: pillar.optional(),
  goalIds: z.array(text).optional(),
  times: minutes
    .optional()
    .describe(
      "Weekly count for flexible actions. For a dated action omit times or use 1.",
    ),
  hopedFor: text.optional(),
  criteria: criteria.optional(),
  minutes: minutes
    .optional()
    .describe("Legacy duration. Use criteria.minutes instead."),
  intensity: text
    .optional()
    .describe("Legacy intensity. Use criteria.intensity for timed movement."),
  repeat: z
    .discriminatedUnion("kind", [
      z.object({
        kind: z.literal("routine"),
        cue: text.optional(),
        ongoing: z.boolean(),
      }),
      z.object({ kind: z.literal("experiment"), through: text, notice: text }),
    ])
    .optional(),
  fallback: z
    .object({
      condition: text,
      type: text,
      criteria: criteria.optional(),
      minutes: minutes
        .optional()
        .describe("Legacy duration. Use criteria.minutes instead."),
    })
    .transform(combineTimedFields)
    .optional(),
});
const plannedAction = planned.transform(combineTimedFields);
const plannedId = text.describe(
  "Copy the exact planned row's id from readWeek in this turn.",
);
const activityId = text.describe(
  "Copy the selected activities row's id from readWeek in this turn. Never send entryLabel or its number.",
);
const change = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("createGoal"), words: text, pillar }),
  z.object({
    kind: z.literal("createWeek"),
    week: text,
    activities: z.array(plannedAction).min(1),
  }),
  z.object({
    kind: z.literal("addActivity"),
    week: text,
    activity: plannedAction,
  }),
  z.object({
    kind: z.literal("reviseActivity"),
    plannedId,
    patch: planned
      .partial()
      .extend({
        localTime: text.nullable().optional(),
        hopedFor: text.nullable().optional(),
        fallback: planned.shape.fallback.unwrap().nullable().optional(),
      })
      .transform(combineTimedFields),
  }),
  z.object({ kind: z.literal("skipActivity"), plannedId }),
  z.object({ kind: z.literal("unskipActivity"), plannedId }),
  z.object({ kind: z.literal("unlinkActivity"), plannedId, activityId }),
  z.object({
    kind: z
      .literal("reconsiderSubstitution")
      .describe(
        "For an explicit request to revisit a declined pair, use this change with the exact IDs from readWeek.declinedSubstitutions.",
      ),
    plannedId,
    activityId,
  }),
  z.object({ kind: z.literal("removePlannedActivity"), plannedId }),
  z.object({
    kind: z.literal("linkActivity"),
    plannedId,
    activityId,
    basis: z
      .enum(["attempt", "fallback", "substitution", "shared"])
      .describe(
        "For a clear request to link a pair without a refusal, offer the confirmation card now. Use substitution only when explicitly requested.",
      ),
    replaceActivityId: text.optional(),
  }),
]);
export const weekReadInput = z.object({
  week: text.describe(
    "A local YYYY-MM-DD date in the requested week, or its exact ISO week identifier.",
  ),
});

export function resolveReadWeek(week: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(week) ? weekOf(week) : week;
}

export const pairKey = (pair: { plannedId: string; activityId: string }) =>
  JSON.stringify([pair.plannedId, pair.activityId]);

export function operations(state: DraftState) {
  // Tool errors can contain validator inputs, record data or upstream response bodies.
  function operation<Input, Output>(
    inputSchema: z.ZodType<Input>,
    run: (input: Input) => Promise<Output>,
    description?: string,
    requiredMode?: DraftState["mode"],
  ) {
    return tool<Input, unknown, Record<string, never>>({
      inputSchema,
      description,
      execute: async (input: Input) => {
        try {
          if (
            state.attempted ||
            (requiredMode && state.mode !== requiredMode)
          ) {
            state.invalid = true;
            throw new Error("Operation unavailable");
          }
          return await run(input);
        } catch (error) {
          const result = { error: "OPERATION_UNAVAILABLE" };
          if (error instanceof ConvexError)
            coachToolEvidence.onOperationFailure?.(result, error.data);
          return result;
        }
      },
    });
  }

  function update<Input, Output>(
    schema: z.ZodType<Input>,
    run: (input: Input) => Promise<Output>,
  ) {
    return operation(schema, run, undefined, "recordUpdate");
  }

  return { operation, update };
}

export function actionTools(
  ctx: ActionCtx,
  turn: Turn,
  _today: LocalDate,
  state: DraftState,
) {
  const { operation, update } = operations(state);
  // A refusal identifies the decision we read, even if another tab replaces it.
  // Keep that identity inside the turn and let the model select only the pair.
  type Reconsideration = Extract<
    PlanChange,
    { kind: "reconsiderSubstitution" }
  >;
  const refusals = new Map<string, Reconsideration>();
  state.refusals = refusals;
  function resolveChange(input: z.infer<typeof change>): PlanChange {
    if (input.kind !== "reconsiderSubstitution") return input as PlanChange;
    const refusal = refusals.get(pairKey(input));
    if (!refusal) throw new ConvexError("STALE_SUBSTITUTION_DECLINE");
    return refusal;
  }

  return {
    readGoals: operation(
      z.object({}),
      () => ctx.runQuery(internal.coachingFacts.readGoals, turn),
      "Read saved goals and the current focus.",
    ),
    offer: update(z.object({ reason: text, change }), async (input) => {
      state.offered = true;
      const result = await ctx.runMutation(internal.proposals.offer, {
        ...turn,
        reason: input.reason,
        change: resolveChange(input.change),
      });
      return { proposalId: result.id, state: result.state };
    }),
    draftActivities: operation(
      z
        .object({
          reads: z
            .array(
              z.discriminatedUnion("name", [
                z.object({ name: z.literal("readWeek"), args: weekReadInput }),
                z.object({
                  name: z.literal("readReview"),
                  args: weekReadInput,
                }),
                z.object({
                  name: z.literal("readProgress"),
                  args: z.object({
                    start: text,
                    end: text,
                    includePlanAdherence: z.boolean().optional(),
                  }),
                }),
              ]),
            )
            .max(COACH_STEP_LIMIT - 1)
            .describe(
              "Lookups to perform only after Save activity. Include one readProgress for consecutive weekly totals up to 84 days, readReview for a check-in, or readWeek for detailed outcomes. Omit when no follow-up is requested.",
            )
            .optional(),
          activities: z
            .array(
              z
                .object({
                  plannedIds: z
                    .array(plannedId.transform((id) => id as PlannedId))
                    .optional()
                    .describe(
                      "For an explicit ordinary attempt, copy the planned row's id, type and pillar. Omit IDs for unrelated activities. Include shared commitments only when explicitly named.",
                    ),
                  plannedId: optionalDraftText
                    .transform((id) => id as PlannedId | undefined)
                    .describe("Legacy single ID. Omit when using plannedIds."),
                  type: text,
                  pillar: z.enum(pillars).optional(),
                  date: text.nullable(),
                  week: text.optional(),
                  minutes: minutes.nullable().optional(),
                  repsBySet: z
                    .array(z.number().int().nonnegative().nullable())
                    .optional(),
                  start: optionalDraftText,
                  intensity: optionalDraftText,
                  notes: optionalDraftText,
                })
                .transform(({ plannedId, ...row }) =>
                  plannedId &&
                  row.plannedIds?.length === 1 &&
                  row.plannedIds[0] === plannedId
                    ? row
                    : { ...row, plannedId },
                ),
            )
            .min(1)
            .optional(),
          weekly: z
            .object({
              week: text,
              pillar,
              type: text,
              count: z.number().int().nonnegative(),
              mode: z.enum(["total", "additional", "ambiguous"]),
            })
            .optional(),
        })
        .refine(({ weekly, activities }) => !!weekly !== !!activities),
      async (input) => {
        state.attempted = true;
        if (state.offered) throw new Error("Draft conflicts with proposal");
        const args = {
          reads: (input.reads ?? []).map((read) =>
            read.name === "readProgress"
              ? read
              : {
                  name: read.name,
                  args: { week: resolveReadWeek(read.args.week) },
                },
          ),
          ...turn,
        };
        const result = input.weekly
          ? await ctx.runQuery(internal.coachTurns.prepareWeeklyDraft, {
              ...args,
              weekly: input.weekly,
            })
          : await ctx.runQuery(internal.coachTurns.prepareDraft, {
              ...args,
              activities: input.activities!,
            });
        if (!("activities" in result)) {
          state.countAnswer = true;
          return result;
        }
        state.draft = result;
        return { reviewPending: true };
      },
      "Prepare a new activity report or finish its pending clarification. Use date null with ISO week and pillar only for explicitly weekly reports. Ask for a missing date for an individual outing. For a question about the status of a previous save, check the receipt or use readWeek and leave the draft closed. When asked to save first, put the follow-up lookups in reads. Provide either activities with plannedIds for explicit attempts and shared commitments, or weekly for a count. Use total for a whole-week total, additional for new occurrences, ambiguous if unclear. If clarify, ask about overlap. If alreadyCounted, explain that nothing was added.",
      "activityReport",
    ),
  } satisfies Pick<ToolSet, "readGoals" | "offer" | "draftActivities">;
}
