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
import { receiptValidator, type ActivityReceipt } from "./activities";
import {
  readCoachPromptBlob,
  checkPromptFingerprint,
  verificationArgs,
} from "./coachPrompts";
import { coachToolEvidence } from "./coachToolEvidence";
import { renderCoachPrompt } from "./domain/coachPrompt";
import { profileTopics, reviewTopics } from "./coachingFacts";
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

const text = z.string().trim().min(1);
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
    basis: z.enum(["attempt", "fallback", "substitution"]),
  }),
]);
const week = z.object({ week: text });
const answer = text.nullable();
function answerFields<T extends readonly string[]>(topics: T) {
  return z.object(
    Object.fromEntries(
      topics.map((topic) => [topic, answer.optional()]),
    ) as Record<T[number], z.ZodOptional<typeof answer>>,
  );
}

function coachTools(ctx: ActionCtx, turn: Turn, asOf: string) {
  // Tool errors can contain validator inputs, record data or upstream response bodies.
  function operation<Input, Output>(
    inputSchema: z.ZodType<Input>,
    run: (input: Input) => Promise<Output>,
    description?: string,
  ) {
    return tool<Input, unknown, Record<string, never>>({
      inputSchema,
      description,
      execute: async (input: Input) => {
        try {
          return await run(input);
        } catch {
          return { error: "OPERATION_UNAVAILABLE" };
        }
      },
    });
  }

  const facts = internal.coachingFacts;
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
    postponeReminder: operation(
      z.object({ occurrenceId: text, until: text }),
      (input) =>
        ctx.runMutation(internal.reminders.postpone, { ...input, ...turn }),
    ),
    readWeek: operation(week, async (input) => {
      const result = await ctx.runQuery(internal.coachTurns.week, {
        ...input,
        asOf,
        ...turn,
      });
      const declinedSubstitutions = result.declinedSubstitutions.map((pair) => {
        refusals.set(pairKey(pair), {
          kind: "reconsiderSubstitution",
          ...pair,
        });
        return { plannedId: pair.plannedId, activityId: pair.activityId };
      });
      return { ...result, declinedSubstitutions };
    }),
    readProgress: operation(
      z.object({
        start: text,
        end: text,
        includePlanAdherence: z.boolean().optional(),
      }),
      (input) =>
        ctx.runQuery(internal.coachTurns.progress, { ...input, asOf, ...turn }),
      "Read aggregate progress for an inclusive date range.",
    ),
    saveActivities: operation(
      z.object({
        activities: z
          .array(
            z.object({
              plannedId: text.transform((id) => id as PlannedId).optional(),
              type: text,
              date: text,
              minutes: minutes.nullable(),
              start: text.optional(),
              intensity: text.optional(),
              notes: text.optional(),
            }),
          )
          .min(1),
      }),
      (input) =>
        ctx.runMutation(internal.coachTurns.saveActivities, {
          ...input,
          ...turn,
        }),
    ),
    readAnswers: operation(
      z.object({ topics: z.array(z.enum(profileTopics)) }),
      (input) => ctx.runQuery(facts.readAnswers, { ...input, ...turn }),
    ),
    saveAnswers: operation(
      z.object({ answers: answerFields(profileTopics) }),
      (input) => ctx.runMutation(facts.saveAnswers, { ...input, ...turn }),
    ),
    readReview: operation(week, (input) =>
      ctx.runQuery(facts.readReview, { ...input, asOf, ...turn }),
    ),
    saveReview: operation(
      week.extend({
        answers: answerFields(reviewTopics),
        complete: z.boolean(),
      }),
      (input) => ctx.runMutation(facts.saveReview, { ...input, ...turn }),
    ),
    readReflections: operation(week, (input) =>
      ctx.runQuery(facts.readReflections, { ...input, ...turn }),
    ),
    saveReflection: operation(
      z.object({ date: text, text, activityId: text.optional() }),
      ({ activityId, ...input }) =>
        ctx.runMutation(facts.saveReflection, {
          ...input,
          ...turn,
          activityId: activityId as Id<"activities"> | undefined,
        }),
    ),
    declineSubstitution: operation(
      z.object({
        plannedId: text.transform((id) => id as PlannedId),
        activityId: text.transform((id) => id as Id<"activities">),
      }),
      (input) =>
        ctx.runMutation(internal.planDeclines.decline, { ...input, ...turn }),
    ),
    offer: operation(z.object({ reason: text, change }), async (input) => {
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
    return fetch(input, {
      ...init,
      body: JSON.stringify({ ...request, provider }),
    });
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
      if (!result.text.trim()) throw new Error("Unavailable");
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
    { messages, sequence, consentVersion, ...turn },
  ): Promise<Reply> => {
    const latest = messages.at(-1);
    if (latest?.role !== "user" || !latest.content.trim())
      throw new ConvexError("MESSAGE_REQUIRED");
    const reservation = await ctx.runMutation(internal.coachTurns.reserve, {
      ...turn,
      sequence,
      consentVersion,
    });
    if (reservation.result) {
      if (reservation.state === "running") {
        return {
          pending: true,
          text: "This turn hasn’t finished.",
          receipts: reservation.result.receipts,
        };
      }
      return {
        recovered: true,
        text: "This turn already ended. Check the receipts below or This week.",
        ...reservation.result,
      };
    }
    let reply = "";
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
      const tools = coachTools(ctx, turn, today);
      const result = await generateText({
        ...gatewayOptions(reservation.selection, () =>
          ctx.runQuery(internal.coachTurns.checkAccess, turn),
        ),
        messages,
        system,
        tools,
        stopWhen: isStepCount(6),
      });
      reply = result.text.trim();
      coachToolEvidence.onTurn?.(sequence, result.steps, Object.keys(tools));
    } catch {
      // Never propagate SDK exceptions, which may include the entire prompt.
    }
    const saved = await ctx.runMutation(internal.coachTurns.finish, {
      ...turn,
      failed: !reply,
    });
    if (saved.interrupted) {
      return {
        text: "Chat settings changed. Review consent before sending a new message.",
        ...saved,
      };
    }
    return {
      text: reply || failureText,
      ...saved,
      ...(!reply ? { failed: true as const } : {}),
    };
  },
});
