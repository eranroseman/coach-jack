import { v, type Infer } from "convex/values";
import type { RegisteredCoachTool } from "#coach-tools";

const progressFields = v.object({
  start: v.string(),
  end: v.string(),
  includePlanAdherence: v.boolean(),
});
export type ProgressRange = Infer<typeof progressFields>;

type InputFields = Record<string, unknown>;
type DisclosedInput = {
  workKind?: "activityReport" | "recordUpdate";
  week?: string;
  dates: string[];
  progress?: ProgressRange;
};

function fields(value: unknown): InputFields {
  return value && typeof value === "object" ? (value as InputFields) : {};
}

function isDate(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function projectDates(activities: unknown[]): string[] {
  return activities.map((activity) => fields(activity).date).filter(isDate);
}

function projectWeek({ week }: InputFields): DisclosedInput {
  return {
    ...(typeof week === "string" && /^\d{4}-W\d{2}$/.test(week)
      ? { week }
      : {}),
    dates: [],
  };
}

function projectWeekRead(input: InputFields, summary: InputFields) {
  return projectWeek(isDate(input.week) ? summary : input);
}

function projectProgress(input: InputFields): DisclosedInput {
  const { start, end, includePlanAdherence } = input;
  if (
    !isDate(start) ||
    !isDate(end) ||
    (includePlanAdherence !== undefined &&
      typeof includePlanAdherence !== "boolean")
  )
    return { dates: [] };
  return {
    dates: [],
    progress: {
      start,
      end,
      includePlanAdherence: includePlanAdherence ?? false,
    },
  };
}

function projectOffer(input: InputFields): DisclosedInput {
  const change = fields(input.change);
  switch (change.kind) {
    case "createWeek":
      return {
        ...projectWeek(change),
        dates: Array.isArray(change.activities)
          ? projectDates(change.activities)
          : [],
      };
    case "addActivity":
      return {
        ...projectWeek(change),
        dates: projectDates([change.activity]),
      };
    case "reviseActivity":
      return { dates: projectDates([change.patch]) };
    default:
      return { dates: [] };
  }
}

const noInput = (): DisclosedInput => ({ dates: [] });
const inputPolicy = {
  beginCoachWork: ({ kind }: InputFields): DisclosedInput => ({
    dates: [],
    ...((kind === "activityReport" || kind === "recordUpdate") && {
      workKind: kind,
    }),
  }),
  eligibleReminders: noInput,
  postponeReminder: noInput,
  readWeek: projectWeekRead,
  readProgress: projectProgress,
  draftActivities: ({ activities, weekly }: InputFields) => ({
    ...projectWeek(
      fields(
        weekly ??
          (Array.isArray(activities) &&
            activities.find((row) => fields(row).date === null)),
      ),
    ),
    dates: Array.isArray(activities) ? projectDates(activities) : [],
  }),
  readGoals: noInput,
  readResource: noInput,
  readAnswers: noInput,
  saveAnswers: noInput,
  readReview: (input: InputFields, output: InputFields) =>
    projectWeekRead(input, fields(output.summary)),
  saveReview: projectWeek,
  readReflections: projectWeek,
  saveReflection: ({ date }: InputFields) => ({
    dates: isDate(date) ? [date] : [],
  }),
  declineSubstitution: noInput,
  offer: projectOffer,
};

type PolicyTool = keyof typeof inputPolicy;
type RequireNoUnmatchedTools<Tool extends never> = Tool;
// The schema derives from the local policy. Check the Coach registries
// separately because their types depend on the generated schema.
export type ToolDisclosureCoverage = RequireNoUnmatchedTools<
  | Exclude<RegisteredCoachTool, PolicyTool>
  | Exclude<PolicyTool, RegisteredCoachTool>
>;

const names = Object.keys(inputPolicy) as PolicyTool[];
export const projectedStep = v.object({
  ordinal: v.number(),
  phase: v.optional(v.union(v.literal("initial"), v.literal("continuation"))),
  responseId: v.union(v.string(), v.null()),
  finish: v.union(
    v.literal("stop"),
    v.literal("tool-calls"),
    v.literal("other"),
  ),
  tools: v.array(
    v.object({
      name: v.union(
        v.literal("unknown"),
        ...names.map((name) => v.literal(name)),
      ),
      code: v.union(v.literal("ok"), v.literal("error"), v.literal("missing")),
      workKind: v.optional(
        v.union(v.literal("recordUpdate"), v.literal("activityReport")),
      ),
      week: v.optional(v.string()),
      dates: v.array(v.string()),
      progress: v.optional(progressFields),
    }),
  ),
});
export type ProjectedStep = Infer<typeof projectedStep>;

type Call = { toolName: string; toolCallId: string };
type Step = {
  stepNumber: number;
  response: { id: string; body?: unknown };
  finishReason: string;
  toolCalls: readonly (Call & { input: unknown })[];
  toolResults: readonly (Call & { output: unknown })[];
};
export function projectStep(
  step: Step,
  phase: ProjectedStep["phase"] = "initial",
): ProjectedStep {
  const id = fields(step.response.body).id;
  const paired =
    step.toolCalls.length === step.toolResults.length &&
    new Set(step.toolCalls.map((call) => call.toolCallId)).size ===
      step.toolCalls.length;
  return {
    ordinal: step.stepNumber + 1,
    phase,
    responseId:
      typeof id === "string" &&
      /^[A-Za-z0-9._:-]{1,256}$/.test(id) &&
      id === step.response.id
        ? id
        : null,
    finish:
      paired &&
      (step.finishReason === "stop" || step.finishReason === "tool-calls")
        ? step.finishReason
        : "other",
    tools: step.toolCalls.map((call) => {
      const results = step.toolResults.filter(
        (result) =>
          result.toolCallId === call.toolCallId &&
          result.toolName === call.toolName,
      );
      const name = names.find((name) => name === call.toolName) ?? "unknown";
      const code =
        !paired || results.length !== 1 || results[0].output === undefined
          ? "missing"
          : "error" in fields(results[0].output)
            ? "error"
            : "ok";
      const input =
        name === "unknown"
          ? noInput()
          : inputPolicy[name](
              fields(call.input),
              code === "ok" ? fields(results[0].output) : {},
            );
      return { name, code, ...input };
    }),
  };
}
