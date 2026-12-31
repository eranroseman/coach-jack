import { createOpenAI } from "@ai-sdk/openai";
import { generateText, isStepCount, tool } from "ai";
import { ConvexError, v } from "convex/values";
import { z } from "zod";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  action,
  env,
  internalAction,
  type ActionCtx,
} from "./_generated/server";
import { pillars } from "./domain/actions";
import { receiptValidator, type ActivityReceipt } from "./activities";
import {
  readCoachPromptBlob,
  checkPromptFingerprint,
  verificationArgs,
} from "./coachPrompts";
import type { EvidencePhase } from "./coachEvidenceTypes";
import { coachToolEvidence } from "./coachToolEvidence";
import {
  COACH_STEP_LIMIT,
  continuationFields,
  draftValidator,
  type ActivityLogDraft,
  type Continuation,
  type PendingRead,
} from "./coachTurns";
import { renderCoachPrompt } from "./domain/coachPrompt";
import { profileTopics, reviewTopics, type ReviewFacts } from "./coachingFacts";
import { weekOf, localDateAt } from "./domain/calendar";
import type { PlannedId } from "./domain/outcomes";
import {
  proposalValidator,
  type PlanChange,
  type ProposalView,
} from "./proposals";
import { sameSelection, type ModelSelection } from "./records";
import { turnFields } from "./schema";
import type { Turn } from "./turnAccess";
import type { readCoachWeek } from "./weekly";

const text = z.string().trim().min(1);
const optionalDraftText = text
  .nullish()
  .transform((value) => value ?? undefined);
const minutes = z.number().int().positive();
const planned = z.object({
  type: text,
  date: text.nullable(),
  minutes,
  intensity: text,
  schedule: z.string(),
  localTime: text.optional(),
  fallback: z.object({ condition: text, type: text, minutes }).optional(),
});
const plannedId = text;
const change = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("createWeek"),
    week: text,
    activities: z.array(planned).min(1),
  }),
  z.object({ kind: z.literal("addActivity"), week: text, activity: planned }),
  z.object({
    kind: z.literal("reviseActivity"),
    plannedId,
    patch: planned.partial().extend({
      localTime: text.nullable().optional(),
      fallback: planned.shape.fallback.unwrap().nullable().optional(),
    }),
  }),
  z.object({ kind: z.literal("skipActivity"), plannedId }),
  z.object({ kind: z.literal("unskipActivity"), plannedId }),
  z.object({ kind: z.literal("unlinkActivity"), plannedId, activityId: text }),
  z.object({
    kind: z.literal("reconsiderSubstitution"),
    plannedId,
    activityId: text,
  }),
  z.object({ kind: z.literal("removePlannedActivity"), plannedId }),
  z.object({
    kind: z.literal("linkActivity"),
    plannedId,
    activityId: text,
    basis: z.enum(["attempt", "fallback", "substitution", "shared"]),
    replaceActivityId: text.optional(),
  }),
]);
const week = z.object({ week: text });
const weekReadInput = z.object({
  week: text.describe(
    "A local YYYY-MM-DD date in the requested week, or its exact ISO week identifier.",
  ),
});

function resolveReadWeek(week: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(week) ? weekOf(week) : week;
}

const answer = text.nullable();
function answerFields<T extends readonly string[]>(topics: T) {
  return z.object(
    Object.fromEntries(
      topics.map((topic) => [topic, answer.optional()]),
    ) as Record<T[number], z.ZodOptional<typeof answer>>,
  );
}

type DraftState = {
  draft?: ActivityLogDraft;
  attempted?: boolean;
  invalid?: boolean;
  offered?: boolean;
  mode?: WorkKind;
};

const workKind = z.enum(["activityReport", "recordUpdate"]);
type WorkKind = z.infer<typeof workKind>;
const readToolNames = [
  "eligibleReminders",
  "readWeek",
  "readProgress",
  "readAnswers",
  "readReview",
  "readReflections",
] as const;
const updateToolNames = [
  "postponeReminder",
  "saveAnswers",
  "saveReview",
  "saveReflection",
  "declineSubstitution",
  "offer",
] as const;
const activityDraftTool = "draftActivities";
const workTool = "beginCoachWork";
const dateQuestionPrefix = "[activity-date]";

function isBareActivityDate(message: string) {
  const date = message.trim().replace(/[.!?]+$/, "");
  return /^(?:on\s+)?(?:today|yesterday|the day before yesterday|\d{4}-\d{2}-\d{2}|(?:(?:last|this)\s+)?(?:mon|tues|wednes|thurs|fri|satur|sun)day)(?:\s+(?:morning|afternoon|evening|night))?$/i.test(
    date,
  );
}

const workInstructions = `
The first part of each turn is read-only. Answer an activity log status question in ordinary chat. For a specific identifiable save, use its confirmation in the chat history. For a general question or when the save is unclear, look up the current record with readWeek for the relevant date. If several entries match, report how many and ask which one they mean when it matters.

Use beginCoachWork with kind activityReport only for a separate new activity report with a resolved date, an explicitly weekly report naming a week, or a direct answer to its pending clarification. If another exchange intervened, ask which activity a bare answer such as "Yesterday" refers to. An explicit answer naming the activity can continue the report. A request to log only if the entry is missing calls for a lookup first and, if it is missing, ask before drafting. Never use beginCoachWork just to answer a status or advice question.

When your reply asks for the missing date of a reported activity, start the reply with ${dateQuestionPrefix} followed by the question. This allows a short date answer on the next turn. Use this marker only when asking for an activity's date.

If the message checks a previous save and separately reports a new outing, resolve the status first and supply that answer as statusAnswer when calling beginCoachWork. Then draft only the newly reported activity, even if its details match an earlier entry. For a plan proposal, explicit profile or check-in update, reflection, substitution decision, or reminder change, use beginCoachWork with kind recordUpdate. Read-only tools can be used before or after requesting access. After beginCoachWork succeeds, use the now available tool for the authorized operation.`;

function modelWeek(week: Awaited<ReturnType<typeof readCoachWeek>>) {
  return {
    ...week,
    declinedSubstitutions: week.declinedSubstitutions.map(
      ({ plannedId, activityId }) => ({ plannedId, activityId }),
    ),
  };
}

// The server binds saves to the facts it read. Versions never enter the prompt.
function modelReview(
  versions: Record<string, number>,
  { version, ...facts }: ReviewFacts,
) {
  versions[facts.summary.week] = version;
  return facts;
}

function coachTools(
  ctx: ActionCtx,
  turn: Turn,
  asOf: string,
  state: DraftState,
  versions: Record<string, number>,
) {
  // Tool errors can contain validator inputs, record data or upstream response bodies.
  function operation<Input, Output>(
    inputSchema: z.ZodType<Input>,
    run: (input: Input) => Promise<Output>,
    description?: string,
    requiredMode?: WorkKind,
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
        } catch {
          return { error: "OPERATION_UNAVAILABLE" };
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

  const facts = internal.coachingFacts;
  const reflectionCursors = new Map<string, string>();
  // A refusal identifies the decision we read, even if another tab replaces it.
  // Keep that identity inside the turn and let the model select only the pair.
  type Reconsideration = Extract<
    PlanChange,
    { kind: "reconsiderSubstitution" }
  >;
  const refusals = new Map<string, Reconsideration>();
  const pairKey = (pair: { plannedId: string; activityId: string }) =>
    JSON.stringify([pair.plannedId, pair.activityId]);

  function resolveChange(input: z.infer<typeof change>): PlanChange {
    if (input.kind !== "reconsiderSubstitution") return input as PlanChange;
    const refusal = refusals.get(pairKey(input));
    if (!refusal) throw new ConvexError("STALE_SUBSTITUTION_DECLINE");
    return refusal;
  }

  return {
    eligibleReminders: operation(z.object({}), () =>
      ctx.runQuery(internal.reminders.eligible, turn),
    ),
    postponeReminder: update(
      z.object({ occurrenceId: text, until: text }),
      (input) =>
        ctx.runMutation(internal.reminders.postpone, { ...input, ...turn }),
    ),
    readWeek: operation(
      weekReadInput,
      async ({ week }) => {
        const result = await ctx.runQuery(internal.coachTurns.week, {
          week: resolveReadWeek(week),
          asOf,
          ...turn,
        });
        for (const pair of result.declinedSubstitutions) {
          refusals.set(pairKey(pair), {
            kind: "reconsiderSubstitution",
            ...pair,
          });
        }
        return modelWeek(result);
      },
      "Read the plan and entries for the week containing a local date. Returns the canonical ISO week.",
    ),
    readProgress: operation(
      z.object({
        start: text,
        end: text,
        includePlanAdherence: z.boolean().optional(),
      }),
      (input) =>
        ctx.runQuery(internal.coachTurns.progress, { ...input, asOf, ...turn }),
      "Read current totals and weekly rows for up to 84 inclusive dates, including empty weeks. completedCount covers all pillars. Physical activity, active days and duration metrics cover movement only. Disclose excludedUndatedCount when partial weeks omit actions of unknown date. If the person asks to save first, defer this lookup in draftActivities.reads. Calling it now would omit the new activity.",
    ),
    draftActivities: operation(
      z.object({
        reads: z
          .array(
            z.discriminatedUnion("name", [
              z.object({ name: z.literal("readWeek"), args: weekReadInput }),
              z.object({ name: z.literal("readReview"), args: weekReadInput }),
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
            z.object({
              plannedId: optionalDraftText.transform(
                (id) => id as PlannedId | undefined,
              ),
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
            }),
          )
          .min(1),
      }),
      async (input) => {
        state.attempted = true;
        if (state.offered) throw new Error("Draft conflicts with proposal");
        state.draft = await ctx.runQuery(internal.coachTurns.prepareDraft, {
          ...input,
          reads: (input.reads ?? []).map((read) =>
            read.name === "readProgress"
              ? read
              : {
                  name: read.name,
                  args: { week: resolveReadWeek(read.args.week) },
                },
          ),
          ...turn,
        });
        return { reviewPending: true };
      },
      "Prepare a new activity report or finish its pending clarification. Use date null with ISO week and pillar only for explicitly weekly reports. Ask for a missing date for an individual outing. For a question about the status of a previous save, check the receipt or use readWeek and leave the draft closed. When asked to save first, put the follow-up lookups in reads. Use a plannedId only for an explicitly identified ordinary attempt.",
      "activityReport",
    ),
    readAnswers: operation(
      z.object({ topics: z.array(z.enum(profileTopics)) }),
      (input) => ctx.runQuery(facts.readAnswers, { ...input, ...turn }),
    ),
    saveAnswers: update(
      z.object({ answers: answerFields(profileTopics) }),
      (input) => ctx.runMutation(facts.saveAnswers, { ...input, ...turn }),
    ),
    readReview: operation(
      weekReadInput,
      async ({ week }) =>
        modelReview(
          versions,
          await ctx.runQuery(facts.readReview, {
            week: resolveReadWeek(week),
            asOf,
            ...turn,
          }),
        ),
      "Read the check-in and totals for the week containing a local date. Returns the canonical ISO week in summary.week. If the person asks to save first, defer this lookup in draftActivities.reads so the check-in includes the new activity.",
    ),
    saveReview: update(
      week.extend({
        answers: answerFields(reviewTopics),
        complete: z.boolean(),
      }),
      async (input) => {
        versions[input.week] = await ctx.runMutation(facts.saveReview, {
          ...input,
          ...turn,
          expectedVersion: versions[input.week] ?? 0,
        });
        return "saved";
      },
    ),
    readReflections: operation(
      week.extend({ more: z.boolean().optional() }),
      async ({ week, more }) => {
        const cursor = more ? reflectionCursors.get(week) : null;
        if (cursor === undefined) throw new Error("No more reflections");
        const { page, isDone, continueCursor } = await ctx.runQuery(
          facts.readReflections,
          { ...turn, week, cursor },
        );
        if (isDone) reflectionCursors.delete(week);
        else reflectionCursors.set(week, continueCursor);
        return { reflections: page, hasMore: !isDone };
      },
      "Read the latest reflections for an ISO week. When hasMore is true, use more: true for the next page before summarizing the whole week.",
    ),
    saveReflection: update(
      z.object({ date: text, text, activityId: text.optional() }),
      ({ activityId, ...input }) =>
        ctx.runMutation(facts.saveReflection, {
          ...input,
          ...turn,
          activityId: activityId as Id<"activities"> | undefined,
        }),
    ),
    declineSubstitution: update(
      z.object({
        plannedId: text.transform((id) => id as PlannedId),
        activityId: text.transform((id) => id as Id<"activities">),
      }),
      (input) =>
        ctx.runMutation(internal.planDeclines.decline, { ...input, ...turn }),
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
  };
}

type Reply = {
  reviewSnapshotId?: string;
  preservesReview?: true;
  draft?: ActivityLogDraft;
  pending?: true;
  recovered?: true;
  interrupted?: true;
  failed?: true;
  text: string;
  receipts: ActivityReceipt[];
  proposal?: ProposalView;
};

function gatewayOptions(
  selection: ModelSelection,
  checkAccess: () => Promise<ModelSelection>,
  evidence?: { sequence: number; phase: EvidencePhase },
) {
  if (!env.KILO_API_KEY) throw new Error("Unavailable");
  const gatewayFetch: typeof fetch = async (input, init) => {
    if (typeof init?.body !== "string")
      throw new Error("Invalid Kilo request body");
    const request = JSON.parse(init.body) as Record<string, unknown>;
    // Check at the last possible moment, including the first request and every
    // follow-up. Never switch a running conversation to a different model.
    const current = await checkAccess();
    if (
      !sameSelection(selection, current) ||
      request.model !== selection.model
    ) {
      throw new ConvexError("CONSENT_REQUIRED");
    }
    const provider = {
      only: current.providers,
      data_collection: "deny",
      allow_fallbacks: false,
    };
    const options = {
      ...init,
      body: JSON.stringify({ ...request, provider }),
    };
    const finish =
      evidence &&
      coachToolEvidence.onGatewayStart?.(evidence.sequence, evidence.phase);
    let response: Response;
    try {
      response = await fetch(input, options);
    } finally {
      finish?.();
    }
    if (!response.ok && evidence)
      coachToolEvidence.onGatewayFailure?.(
        evidence.sequence,
        evidence.phase,
        response.status,
      );
    return response;
  };
  const kilo = createOpenAI({
    baseURL: "https://ai-gateway.kilo.ai/api/v1",
    apiKey: env.KILO_API_KEY,
    fetch: gatewayFetch,
  });
  return {
    model: kilo.chat(selection.model),
    providerOptions: {
      openai: { parallelToolCalls: false, strictJsonSchema: false },
    },
    maxRetries: 0,
  };
}

function completedText(result: {
  text: string;
  steps: readonly { finishReason: string; toolCalls: readonly unknown[] }[];
}) {
  const final = result.steps.at(-1);
  return final?.finishReason === "stop" && !final.toolCalls.length
    ? result.text.trim()
    : "";
}

export const verifyLivePrompt = internalAction({
  args: verificationArgs,
  returns: v.object({
    activationId: v.id("coachPromptActivations"),
    revisionId: v.id("coachPromptRevisions"),
    fingerprint: v.string(),
  }),
  handler: async (
    ctx,
    args,
  ): Promise<{
    activationId: Id<"coachPromptActivations">;
    revisionId: Id<"coachPromptRevisions">;
    fingerprint: string;
  }> => {
    const current = () =>
      ctx.runQuery(internal.coachPrompts.liveVerificationTarget, args);
    const { revisionId, fingerprint, storageId, selection } = await current();
    try {
      const { bytes, template } = await readCoachPromptBlob(
        await ctx.storage.get(storageId),
      );
      await checkPromptFingerprint(bytes, fingerprint);
      const today = localDateAt(Date.now(), "UTC");
      const result = await generateText({
        ...gatewayOptions(selection, async () => (await current()).selection),
        system: renderCoachPrompt(template, today, weekOf(today)),
        prompt: "Are you available? Reply briefly.",
      });
      if (!completedText(result)) throw new Error("Unavailable");
    } catch {
      throw new ConvexError("PROMPT_VERIFICATION_FAILED");
    }
    await current();
    return { activationId: args.activationId, revisionId, fingerprint };
  },
});

export const sendTurn = action({
  args: {
    ...turnFields,
    reviewSnapshotId: v.optional(v.string()),
    sequence: v.number(),
    consentVersion: v.number(),
    messages: v.array(
      v.object({
        role: v.union(v.literal("user"), v.literal("assistant")),
        content: v.string(),
      }),
    ),
  },
  returns: v.object({
    reviewSnapshotId: v.optional(v.string()),
    preservesReview: v.optional(v.literal(true)),
    draft: v.optional(draftValidator),
    pending: v.optional(v.literal(true)),
    recovered: v.optional(v.literal(true)),
    interrupted: v.optional(v.literal(true)),
    failed: v.optional(v.literal(true)),
    text: v.string(),
    receipts: v.array(receiptValidator),
    proposal: v.optional(proposalValidator),
  }),
  handler: async (
    ctx,
    { messages, sequence, consentVersion, reviewSnapshotId, ...turn },
  ): Promise<Reply> => {
    const latest = messages.at(-1);
    if (latest?.role !== "user" || !latest.content.trim())
      throw new ConvexError("MESSAGE_REQUIRED");
    const reservation = await ctx.runMutation(internal.coachTurns.reserve, {
      ...turn,
      reviewSnapshotId,
      sequence,
      consentVersion,
    });
    if (reservation.result) {
      if (reservation.state === "running") {
        return {
          pending: true,
          text: "This turn hasn’t finished.",
          receipts: reservation.result.receipts,
          ...(reservation.result.preservesReview && {
            preservesReview: true as const,
          }),
        };
      }
      return {
        recovered: true,
        text: "This turn already ended. Check the receipts below or This week.",
        ...reservation.result,
      };
    }
    let reply = "";
    const state: DraftState = {};
    const versions = reservation.reviewVersions ?? {};
    let draft: ActivityLogDraft | undefined;
    let asksActivityDate = false;
    let failureText =
      "I couldn’t finish this reply. Check This week before reporting an activity again.";
    try {
      const { prompt, today } = reservation;
      let system: string;
      try {
        const blob =
          prompt?.storageId && (await ctx.storage.get(prompt.storageId));
        const { template } = await readCoachPromptBlob(blob ?? null);
        system = renderCoachPrompt(template, today, weekOf(today));
      } catch {
        failureText = "Chat is temporarily unavailable. Try again later.";
        throw new Error("Unavailable");
      }
      const tools = coachTools(ctx, turn, today, state, versions);
      let granted: WorkKind | undefined;
      let statusAnswer: string | undefined;
      let needsActivity = false;
      const turnTools = {
        ...tools,
        [workTool]: tool({
          inputSchema: z.object({
            kind: workKind,
            statusAnswer: optionalDraftText,
          }),
          description:
            "Request access to prepare a new activity log draft or carry out separate requested record work. Status lookups and ordinary conversation do not need access.",
          execute: async ({ kind, statusAnswer: answer }) => {
            if (granted || state.invalid)
              return { error: "OPERATION_UNAVAILABLE" };
            if (
              kind === "activityReport" &&
              !reservation.answersActivityDate &&
              isBareActivityDate(latest.content)
            ) {
              needsActivity = true;
              return {
                error: "AMBIGUOUS_ACTIVITY_DATE",
                instruction: "Ask which activity the date refers to.",
              };
            }
            try {
              await ctx.runMutation(internal.coachTurns.grantWork, turn);
              granted = kind;
              if (kind === "activityReport") statusAnswer = answer;
              return { ready: true };
            } catch {
              return { error: "OPERATION_UNAVAILABLE" };
            }
          },
        }),
      };
      const result = await generateText({
        ...gatewayOptions(
          reservation.selection,
          () => ctx.runQuery(internal.coachTurns.checkAccess, turn),
          { sequence, phase: "initial" },
        ),
        prepareStep: ({ steps }) => {
          if (steps.at(-1)?.toolCalls.some((call) => call.invalid))
            state.invalid = true;
          state.mode = granted;
          if (state.attempted) return { activeTools: [], toolChoice: "none" };
          if (granted === "activityReport")
            return { activeTools: [...readToolNames, activityDraftTool] };
          if (granted === "recordUpdate")
            return { activeTools: [...readToolNames, ...updateToolNames] };
          return { activeTools: [...readToolNames, workTool] };
        },
        messages,
        system: [
          { role: "system", content: system },
          { role: "system", content: workInstructions },
        ],
        tools: turnTools,
        ...coachToolEvidence.captureOptions?.(ctx, turn),
        stopWhen: ({ steps }) =>
          needsActivity || steps.length >= COACH_STEP_LIMIT + (granted ? 1 : 0),
      });
      const calls = result.steps.flatMap((step) => step.toolCalls);
      const completed = completedText(result);
      const validCalls =
        !state.invalid &&
        calls.every(
          (call) => !call.invalid && Object.hasOwn(turnTools, call.toolName),
        );
      const draftStep = result.steps.at(-2)?.toolCalls;
      const validDraft =
        state.draft &&
        !state.offered &&
        draftStep?.length === 1 &&
        draftStep[0].toolName === "draftActivities";
      const activityCall = calls.some(({ toolName }) =>
        ["draftActivities", "saveActivities", "confirmActivities"].includes(
          toolName,
        ),
      );
      const dateQuestion = completed.startsWith(dateQuestionPrefix);
      const answerText = dateQuestion
        ? completed.slice(dateQuestionPrefix.length).trim()
        : completed;
      if (needsActivity) {
        reply = "Which activity does that date refer to?";
      } else if (answerText && !activityCall && !state.attempted) {
        reply = answerText;
        asksActivityDate = dateQuestion && !granted && validCalls;
      } else if (completed && validCalls && validDraft) {
        draft = state.draft;
        reply = [
          statusAnswer,
          "Review the activities below and choose Save activity when you’re ready.",
        ]
          .filter(Boolean)
          .join("\n\n");
      }
      // Omit successful work requests from the record tool sequence.
      coachToolEvidence.onTurn?.(
        sequence,
        result.steps.filter(
          (step) =>
            !step.toolResults.some(
              (call) =>
                call.toolName === workTool &&
                call.output !== null &&
                typeof call.output === "object" &&
                "ready" in call.output,
            ),
        ),
        Object.keys(turnTools),
      );
    } catch {
      // Never propagate SDK exceptions, which may include the entire prompt.
    }
    const saved = await ctx.runMutation(internal.coachTurns.finish, {
      ...turn,
      failed: !reply,
      ...(asksActivityDate && { asksActivityDate: true as const }),
      reviewVersions: Object.keys(versions).length ? versions : undefined,
      ...(draft
        ? {
            draftOffered: true as const,
            ...(draft.reads.length
              ? { continuation: { reads: draft.reads, messages } }
              : {}),
          }
        : {}),
    });
    if (saved.interrupted) {
      return {
        text: "Chat settings changed. Review consent before sending a new message.",
        ...saved,
      };
    }
    return {
      text: reply || failureText,
      ...(draft && !saved.proposal ? { draft } : {}),
      ...saved,
      ...(!reply ? { failed: true as const } : {}),
    };
  },
});

function continuationTools(
  ctx: ActionCtx,
  args: Continuation,
  completed: Set<number>,
  versions: Record<string, number>,
) {
  const claimed = new Set<number>();
  async function read(
    name: PendingRead["name"],
    input: Record<string, unknown>,
  ) {
    const index = args.reads.findIndex((entry, i) => {
      if (entry.name !== name || claimed.has(i)) return false;
      if (entry.name === "readProgress")
        return (
          entry.args.start === input.start &&
          entry.args.end === input.end &&
          (entry.args.includePlanAdherence ?? false) ===
            (input.includePlanAdherence ?? false)
        );
      return entry.args.week === input.week;
    });
    if (index < 0) return { error: "INVALID_CONTINUATION" };
    claimed.add(index);
    try {
      const facts = await ctx.runQuery(internal.coachTurns.continuationRead, {
        ...args,
        index,
      });
      completed.add(index);
      if ("summary" in facts) return modelReview(versions, facts);
      return "declinedSubstitutions" in facts ? modelWeek(facts) : facts;
    } catch {
      claimed.delete(index);
      return { error: "OPERATION_UNAVAILABLE" };
    }
  }
  const names = new Set(args.reads.map((entry) => entry.name));
  function weeklyRead(name: "readWeek" | "readReview") {
    return tool({
      inputSchema: z.strictObject({ week: z.string() }),
      async execute({ week }) {
        try {
          return await read(name, { week: resolveReadWeek(week) });
        } catch {
          return { error: "INVALID_CONTINUATION" };
        }
      },
    });
  }
  return {
    ...(names.has("readWeek") && {
      readWeek: weeklyRead("readWeek"),
    }),
    ...(names.has("readReview") && {
      readReview: weeklyRead("readReview"),
    }),
    ...(names.has("readProgress") && {
      readProgress: tool({
        inputSchema: z.strictObject({
          start: z.string(),
          end: z.string(),
          includePlanAdherence: z.boolean().optional(),
        }),
        execute: (input) => read("readProgress", input),
      }),
    }),
  };
}

export type RegisteredCoachTool =
  | typeof workTool
  | keyof ReturnType<typeof coachTools>
  | keyof ReturnType<typeof continuationTools>;

type ContinuationReply = {
  text: string;
  interrupted?: true;
  failed?: true;
  reviewSnapshotId?: string;
};
export const continueAfterSave = action({
  args: continuationFields,
  returns: v.object({
    reviewSnapshotId: v.optional(v.string()),
    text: v.string(),
    interrupted: v.optional(v.literal(true)),
    failed: v.optional(v.literal(true)),
  }),
  handler: async (ctx, args): Promise<ContinuationReply> => {
    const { recordId, conversationId, turnId } = args;
    const turn = { recordId, conversationId, turnId };
    const access = () =>
      ctx.runQuery(internal.coachTurns.continuationAccess, args);
    try {
      const { selection, storageId, today, sequence } = await access();
      const completed = new Set<number>();
      const versions: Record<string, number> = {};
      const tools = continuationTools(ctx, args, completed, versions);
      let answer = "";
      try {
        const { template } = await readCoachPromptBlob(
          await ctx.storage.get(storageId),
        );
        const result = await generateText({
          ...gatewayOptions(selection, async () => (await access()).selection, {
            sequence,
            phase: "continuation",
          }),
          system:
            renderCoachPrompt(template, today, weekOf(today)) +
            "\nThe reviewed activity save is complete. Finish only the outstanding reads below. The user may have edited the original report. Use fresh record results for totals and credit.\n" +
            JSON.stringify(args.reads),
          messages: args.messages,
          tools,
          ...coachToolEvidence.captureOptions?.(ctx, turn, "continuation"),
          stopWhen: isStepCount(COACH_STEP_LIMIT),
        });
        coachToolEvidence.onTurn?.(sequence, result.steps, Object.keys(tools));
        if (completed.size === args.reads.length)
          answer = completedText(result);
      } catch {
        // SDK errors can include the private request and response.
      }
      if (answer && Object.keys(versions).length) {
        const reviewSnapshotId = await ctx.runMutation(
          internal.coachTurns.rememberContinuedReviews,
          {
            ...args,
            versions,
          },
        );
        return { text: answer, reviewSnapshotId };
      }
      await access();
      return answer
        ? { text: answer }
        : {
            failed: true,
            text: "Your activity was saved. Retry the answer to check the fresh record.",
          };
    } catch (error) {
      if (error instanceof ConvexError && error.data === "CONSENT_REQUIRED")
        return {
          interrupted: true,
          text: "Chat settings changed. Review consent before sending a new message.",
        };
      throw error;
    }
  },
});
