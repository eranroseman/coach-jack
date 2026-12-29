import { useAction, useQueries, type RequestForQueries } from "convex/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { api } from "../convex/_generated/api";
import { ACTIVITY_RECEIPT_BATCH_SIZE } from "../convex/domain/activityLimits";
import type { RecordId } from "../convex/records";

type Request = FunctionArgs<typeof api.coach.sendTurn>;
type Reply = FunctionReturnType<typeof api.coach.sendTurn>;
type Receipt = FunctionReturnType<typeof api.coachTurns.receipt>;
type RemovedActivityIds = FunctionReturnType<
  typeof api.coachTurns.historicalRemovals
>;
const MAX_CONTEXT_MESSAGES = 24;
const CONTEXT_CHARACTER_BUDGET = 24_000;
type TranscriptTurn = {
  id: string;
  consentVersion: number;
  message: string;
  reply?: string;
};
type Conversation = {
  transcript: TranscriptTurn[];
  context: Request["messages"];
  receipts: (Reply["receipts"][number] & { turnId: string })[];
  proposal?: Reply["proposal"];
  revoked?: boolean;
  turn?: {
    request: Request;
    delivery:
      | "sending"
      | "pending"
      | "lost"
      | "answered"
      | "recovered"
      | "interrupted";
    reservation?: "running" | "finished";
    stopped?: boolean;
  };
};
const empty: Conversation = { transcript: [], context: [], receipts: [] };

function recentContext(
  messages: Request["messages"],
  budget = CONTEXT_CHARACTER_BUDGET,
): Request["messages"] {
  // The context contains complete successful exchanges. Keep a contiguous
  // suffix and never split a user's message from its reply.
  let start = messages.length;
  while (start > 0 && messages.length - start < MAX_CONTEXT_MESSAGES) {
    const cost =
      messages[start - 2].content.length + messages[start - 1].content.length;
    if (cost > budget) break;
    budget -= cost;
    start -= 2;
  }
  return messages.slice(start);
}

// The subscription and action can arrive in either order. A removal is final,
// and a delayed running snapshot must never reopen a finished turn.
function mergeResult(
  chat: Conversation,
  result: Pick<Reply, "receipts" | "proposal">,
  finished: boolean,
  subscription = false,
): Conversation {
  const { turn } = chat;
  if (!turn) return chat;
  const receipts = new Map(
    chat.receipts.map((receipt) => [receipt.activityId, receipt]),
  );
  let changed = false;
  for (const receipt of result.receipts) {
    const previous = receipts.get(receipt.activityId);
    if (
      !previous ||
      (previous.status !== "removed" && receipt.status === "removed")
    ) {
      receipts.set(receipt.activityId, {
        ...receipt,
        turnId: turn.request.turnId,
      });
      changed = true;
    }
  }
  // A new reservation retires the old card. Keep a shown card mounted so
  // ProposalCard can display the result of accepting or declining it.
  const proposal =
    turn.reservation === "finished"
      ? subscription && result.proposal?.id === chat.proposal?.id
        ? result.proposal
        : chat.proposal
      : finished
        ? result.proposal
        : undefined;
  const reservation =
    finished || turn.reservation === "finished" ? "finished" : "running";
  if (
    !changed &&
    reservation === turn.reservation &&
    JSON.stringify(proposal) === JSON.stringify(chat.proposal)
  )
    return chat;
  return {
    ...chat,
    receipts: changed ? [...receipts.values()] : chat.receipts,
    proposal,
    turn: { ...turn, reservation },
  };
}

export function useConversation(
  recordId: RecordId,
  consentVersion: number | null,
  active: boolean,
) {
  const sendTurn = useAction(api.coach.sendTurn);
  // Ordering stays per tab across renewals. Only the context sent to the model resets.
  const [conversationId] = useState(() => crypto.randomUUID());
  const [chat, setChat] = useState(empty);
  const { turn } = chat;
  const request = turn?.request;
  const currentId = request?.turnId;
  const queries = useMemo(() => {
    const queries: RequestForQueries = {};
    if (currentId && !turn?.stopped) {
      queries.current = {
        query: api.coachTurns.receipt,
        args: { recordId, conversationId, turnId: currentId },
      };
    }
    if (active) {
      const activityIds = chat.receipts.flatMap(
        ({ activityId, turnId, status }) =>
          turnId !== currentId && status === "saved" ? [activityId] : [],
      );
      for (
        let offset = 0;
        offset < activityIds.length;
        offset += ACTIVITY_RECEIPT_BATCH_SIZE
      ) {
        queries[`history-${offset}`] = {
          query: api.coachTurns.historicalRemovals,
          args: {
            recordId,
            activityIds: activityIds.slice(
              offset,
              offset + ACTIVITY_RECEIPT_BATCH_SIZE,
            ),
          },
        };
      }
    }
    return queries;
  }, [
    recordId,
    conversationId,
    currentId,
    turn?.stopped,
    chat.receipts,
    active,
  ]);
  const observed: Record<
    string,
    Receipt | RemovedActivityIds | Error | undefined
  > = useQueries(queries);
  const accessLost = Object.values(observed).some(
    (result) => result instanceof Error,
  );

  useEffect(() => {
    if (!request) return;
    setChat((state) => {
      if (state.turn?.request !== request) return state;
      if (accessLost) return { ...empty, revoked: true };
      // A missing turn may still be starting. Earlier turns can only update
      // visible receipts, never the current proposal or reply.
      const current = observed.current;
      const updated =
        current &&
        !(current instanceof Error) &&
        !Array.isArray(current) &&
        !state.turn.stopped
          ? mergeResult(state, current, current.state !== "running", true)
          : state;
      const removed = new Set(
        Object.values(observed).flatMap((result) =>
          Array.isArray(result) ? result : [],
        ),
      );
      if (
        !updated.receipts.some(
          (r) => r.status === "saved" && removed.has(r.activityId),
        )
      )
        return updated;
      return {
        ...updated,
        receipts: updated.receipts.map((r) =>
          removed.has(r.activityId) ? { ...r, status: "removed" as const } : r,
        ),
      };
    });
  }, [request, observed, accessLost]);

  useLayoutEffect(() => {
    if (!request || request.consentVersion === consentVersion) return;
    setChat((state) => {
      if (state.turn?.request !== request || state.turn.delivery === "answered")
        return state;
      return { ...state, turn: { ...state.turn, delivery: "interrupted" } };
    });
  }, [request, consentVersion]);

  async function submit(next: Request) {
    try {
      const reply = await sendTurn(next);
      setChat((state) => {
        if (state.turn?.request !== next) return state;
        const delivery =
          reply.interrupted || state.turn.delivery === "interrupted"
            ? "interrupted"
            : reply.pending
              ? "pending"
              : reply.recovered
                ? "recovered"
                : "answered";
        const updated = mergeResult(
          { ...state, turn: { ...state.turn, delivery } },
          reply,
          !reply.pending,
        );
        if (delivery !== "answered") return updated;
        const message = { role: "assistant" as const, content: reply.text };
        return {
          ...updated,
          transcript: state.transcript.map((entry) =>
            entry.id === next.turnId ? { ...entry, reply: reply.text } : entry,
          ),
          context: reply.failed
            ? state.context
            : recentContext([
                ...state.context,
                next.messages[next.messages.length - 1],
                message,
              ]),
        };
      });
    } catch (error) {
      setChat((state) => {
        if (state.turn?.request !== next) return state;
        const code = error instanceof ConvexError ? error.data : undefined;
        if (
          [
            "SIGN_IN_REQUIRED",
            "INVITATION_REQUIRED",
            "ACTIVE_RECORD_REQUIRED",
          ].includes(code)
        ) {
          return { ...empty, revoked: true };
        }
        const delivery =
          code === "CONSENT_REQUIRED" || state.turn.delivery === "interrupted"
            ? "interrupted"
            : "lost";
        return { ...state, turn: { ...state.turn, delivery } };
      });
    }
  }

  const finished = turn?.reservation === "finished";
  const waiting =
    !!turn &&
    !finished &&
    (turn.reservation === "running" || turn.delivery === "sending");
  const blocked = consentVersion === null || chat.revoked;
  const busy =
    waiting && !turn.stopped && request?.consentVersion === consentVersion;
  const canRetry =
    !blocked &&
    turn?.delivery === "lost" &&
    !turn.stopped &&
    !turn.reservation &&
    request?.consentVersion === consentVersion;

  function send(content: string) {
    if (blocked || busy || !content.trim()) return;
    // Only answered exchanges enter context. A new send must not silently
    // replay a request the person stopped waiting for or chose not to retry.
    const context =
      request?.consentVersion === consentVersion ? chat.context : [];
    const message = { role: "user" as const, content: content.trim() };
    const next: Request = {
      recordId,
      conversationId,
      consentVersion,
      turnId: crypto.randomUUID(),
      sequence: (request?.sequence ?? 0) + 1,
      messages: [
        ...recentContext(
          context,
          CONTEXT_CHARACTER_BUDGET - message.content.length,
        ),
        message,
      ],
    };
    setChat({
      ...chat,
      transcript: [
        ...chat.transcript,
        { id: next.turnId, consentVersion, message: message.content },
      ],
      context,
      turn: { request: next, delivery: "sending" },
    });
    void submit(next);
    return next.turnId;
  }

  function retry() {
    if (!canRetry || !request) return;
    setChat({ ...chat, turn: { request, delivery: "sending" } });
    void submit(request);
  }

  function setStopped(stopped: boolean) {
    setChat((state) =>
      state.turn ? { ...state, turn: { ...state.turn, stopped } } : state,
    );
  }

  return {
    transcript: chat.transcript,
    receipts: chat.receipts,
    proposal: chat.proposal,
    revoked: chat.revoked || accessLost,
    busy,
    send,
    retry: canRetry ? retry : undefined,
    stop: waiting && !turn.stopped ? () => setStopped(true) : undefined,
    resume: !finished && turn?.stopped ? () => setStopped(false) : undefined,
    recovered:
      finished &&
      (turn.delivery === "lost" ||
        turn.delivery === "pending" ||
        turn.delivery === "recovered"),
    interrupted: turn?.delivery === "interrupted",
  };
}
