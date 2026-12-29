import {
  useAction,
  useMutation,
  useQueries,
  type RequestForQueries,
} from "convex/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { api } from "../convex/_generated/api";
import { ACTIVITY_RECEIPT_BATCH_SIZE } from "../convex/domain/activityLimits";
import type { RecordId } from "../convex/records";

type Request = FunctionArgs<typeof api.coach.sendTurn>;
type Reply = FunctionReturnType<typeof api.coach.sendTurn>;
type Draft = NonNullable<Reply["draft"]>;
type Review = {
  request: Request;
  draft: Draft;
  status: "editing" | "saving" | "uncertain";
  conflict?: number;
  invalid?: boolean;
};
type Read = {
  request: Request;
  reads: Draft["reads"];
  failed?: boolean;
};

function turnFields({ recordId, conversationId, turnId }: Request) {
  return { recordId, conversationId, turnId };
}

function revoked(code: unknown) {
  return (
    code === "SIGN_IN_REQUIRED" ||
    code === "INVITATION_REQUIRED" ||
    code === "ACTIVE_RECORD_REQUIRED" ||
    code === "STALE_RECORD"
  );
}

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
  continued?: boolean;
};
type Conversation = {
  transcript: TranscriptTurn[];
  context: Request["messages"];
  receipts: (Reply["receipts"][number] & {
    turnId: string;
    detail?: Pick<Draft["activities"][number], "type" | "date" | "minutes">;
  })[];
  review?: Review;
  read?: Read;
  savedTurnId?: string;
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
  saveFor?: Request,
): Conversation {
  const { turn } = chat;
  if (!turn) return chat;
  const source = saveFor ?? turn.request;
  const review = chat.review;
  const confirmed =
    review &&
    review.request === source &&
    review.status !== "editing" &&
    result.receipts.length === review.draft.activities.length;
  const receipts = new Map(
    chat.receipts.map((receipt) => [receipt.activityId, receipt]),
  );
  let changed = false;
  for (const [index, receipt] of result.receipts.entries()) {
    const previous = receipts.get(receipt.activityId);
    // After the subscription resolves a save, the mutation can still remove
    // a confirmation on that turn, even after a new message has been sent.
    if (saveFor && !confirmed && previous?.turnId !== source.turnId) continue;
    if (
      !previous ||
      (previous.status !== "removed" && receipt.status === "removed")
    ) {
      const item = confirmed && review.draft.activities[index];
      receipts.set(receipt.activityId, {
        ...receipt,
        turnId: source.turnId,
        detail:
          item && receipt.status === "saved"
            ? { type: item.type.trim(), date: item.date, minutes: item.minutes }
            : undefined,
      });
      changed = true;
    }
  }
  if (confirmed) {
    chat = {
      ...chat,
      review: undefined,
      savedTurnId: source.turnId,
      read: review.draft.reads.length
        ? { request: source, reads: review.draft.reads }
        : undefined,
    };
  }
  // A confirmation for a previous draft never reserves a newer message.
  if (saveFor)
    return changed ? { ...chat, receipts: [...receipts.values()] } : chat;
  if (chat.review && chat.review.request !== source)
    chat = { ...chat, review: undefined };
  if (chat.read && chat.read.request !== source)
    chat = { ...chat, read: undefined };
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
  const confirm = useMutation(api.coachTurns.confirmActivities);
  const resumeRead = useAction(api.coach.continueAfterSave);
  const submitted = useRef(new WeakSet<Review>());
  const startedReads = useRef(new WeakSet<Read>());
  const sendTurn = useAction(api.coach.sendTurn);
  // Ordering stays per tab across renewals. Only the context sent to the model resets.
  const [conversationId] = useState(() => crypto.randomUUID());
  const [chat, setChat] = useState(empty);
  const { turn } = chat;
  const request = turn?.request;
  const currentId = request?.turnId;
  const review = chat.review;
  const savingRequest =
    review && review.status !== "editing" ? review.request : undefined;
  const queries = useMemo(() => {
    const queries: RequestForQueries = {};
    if (currentId && !turn?.stopped) {
      queries.current = {
        query: api.coachTurns.receipt,
        args: { recordId, conversationId, turnId: currentId },
      };
    }
    if (savingRequest && (savingRequest !== request || turn?.stopped)) {
      queries.save = {
        query: api.coachTurns.receipt,
        args: turnFields(savingRequest),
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
    request,
    savingRequest,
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
      let updated =
        current &&
        !(current instanceof Error) &&
        !Array.isArray(current) &&
        !state.turn.stopped
          ? mergeResult(state, current, current.state !== "running", true)
          : state;
      const save = observed.save;
      if (
        savingRequest &&
        save &&
        !Array.isArray(save) &&
        !(save instanceof Error)
      )
        updated = mergeResult(updated, save, true, true, savingRequest);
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
          removed.has(r.activityId)
            ? { ...r, detail: undefined, status: "removed" as const }
            : r,
        ),
      };
    });
  }, [request, observed, accessLost, savingRequest]);

  useLayoutEffect(() => {
    if (!request || request.consentVersion === consentVersion) return;
    setChat((state) => {
      if (state.turn?.request !== request) return state;
      // A pause is permanent for this read, even if the same selection returns.
      const review = state.review;
      return {
        ...state,
        context: [],
        read: undefined,
        review: review && { ...review, draft: { ...review.draft, reads: [] } },
        turn:
          state.turn.delivery === "answered"
            ? state.turn
            : { ...state.turn, delivery: "interrupted" },
      };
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
          review: reply.draft
            ? { request: next, draft: reply.draft, status: "editing" }
            : undefined,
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
        if (revoked(code)) {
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

  const savingDraft = !!savingRequest;
  const draftLocked =
    savingDraft ||
    (review?.request !== request && turn?.delivery === "sending");
  // Guard repeated events before React commits the disabled controls.
  function submitting() {
    return !!review && submitted.current.has(review);
  }

  function changeDraft(draft: Draft) {
    if (!review || draftLocked || submitting()) return;
    const index = review.conflict;
    const previous =
      index === undefined ? undefined : review.draft.activities[index];
    const conflict = previous?.match
      ? draft.activities.findIndex(
          (item) =>
            item.match === previous.match &&
            item.type === previous.type &&
            item.date === previous.date,
        )
      : -1;
    setChat({
      ...chat,
      review: {
        ...review,
        draft,
        invalid: false,
        conflict: conflict < 0 ? undefined : conflict,
      },
    });
  }

  function discardDraft() {
    if (!draftLocked && !submitting()) setChat({ ...chat, review: undefined });
  }

  async function saveDraft() {
    if (
      !review ||
      review.conflict !== undefined ||
      review.status === "saving" ||
      (draftLocked && review.status !== "uncertain") ||
      submitting()
    )
      return;
    submitted.current.add(review);
    const { request: source, draft } = review;
    setChat({
      ...chat,
      review: { ...review, status: "saving", invalid: false },
    });
    try {
      const receipts = await confirm({
        ...turnFields(source),
        activities: draft.activities.map(({ planned, ...item }) => item),
      });
      setChat((state) => mergeResult(state, { receipts }, true, false, source));
    } catch (error) {
      setChat((state) => {
        if (state.review?.request !== source) return state;
        if (!(error instanceof ConvexError))
          return { ...state, review: { ...state.review, status: "uncertain" } };
        if (revoked(error.data)) return { ...empty, revoked: true };
        if (error.data === "STALE_TURN") return { ...state, review: undefined };
        const conflict =
          error.data?.code === "MATCH_CHANGED" ? error.data.index : undefined;
        return {
          ...state,
          review: {
            ...state.review,
            status: "editing",
            conflict,
            invalid: conflict === undefined,
          },
        };
      });
    }
  }

  const read = chat.read;
  const finishRead = useCallback(
    async (pending: Read) => {
      if (startedReads.current.has(pending)) return;
      startedReads.current.add(pending);
      const { request: source, reads } = pending;
      try {
        const answer = await resumeRead({
          ...turnFields(source),
          messages: source.messages,
          reads,
        });
        setChat((state) => {
          if (state.read !== pending) return state;
          if (answer.interrupted)
            return { ...state, read: undefined, context: [] };
          if (answer.failed)
            return { ...state, read: { ...pending, failed: true } };
          return {
            ...state,
            read: undefined,
            transcript: state.transcript.map((entry) =>
              entry.id === source.turnId
                ? { ...entry, reply: answer.text, continued: true }
                : entry,
            ),
            context: recentContext([
              ...source.messages,
              { role: "assistant", content: answer.text },
            ]),
          };
        });
      } catch (error) {
        setChat((state) => {
          if (state.read !== pending) return state;
          const code = error instanceof ConvexError ? error.data : undefined;
          if (revoked(code)) return { ...empty, revoked: true };
          if (code === "STALE_TURN") return { ...state, read: undefined };
          if (code === "CONSENT_REQUIRED")
            return { ...state, read: undefined, context: [] };
          return { ...state, read: { ...pending, failed: true } };
        });
      }
    },
    [resumeRead],
  );
  useEffect(() => {
    if (
      read &&
      !read.failed &&
      !accessLost &&
      read.request.consentVersion === consentVersion
    )
      void finishRead(read);
  }, [read, accessLost, consentVersion, finishRead]);

  const finished = turn?.reservation === "finished";
  const waiting =
    !!turn &&
    !finished &&
    (turn.reservation === "running" || turn.delivery === "sending");
  const blocked = consentVersion === null || chat.revoked;
  const busy =
    savingDraft ||
    (waiting && !turn.stopped && request?.consentVersion === consentVersion);
  const canRetry =
    !blocked &&
    !savingDraft &&
    turn?.delivery === "lost" &&
    !turn.stopped &&
    !turn.reservation &&
    request?.consentVersion === consentVersion;

  function send(content: string) {
    if (blocked || busy || submitting() || !content.trim()) return;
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
      read: undefined,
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
    if (!canRetry || !request || submitting()) return;
    setChat({
      ...chat,
      read: undefined,
      turn: { request, delivery: "sending" },
    });
    void submit(request);
  }

  function setStopped(stopped: boolean) {
    setChat((state) =>
      state.turn ? { ...state, turn: { ...state.turn, stopped } } : state,
    );
  }

  return {
    draft: review?.draft,
    draftTurnId: review?.request.turnId,
    draftLocked,
    changeDraft,
    discardDraft,
    saveDraft,
    saveState:
      review?.status ??
      (chat.savedTurnId ? ("saved" as const) : ("editing" as const)),
    savedTurnId: chat.savedTurnId,
    conflict: review?.conflict,
    invalidDraft: review?.invalid,
    retryRead: read?.failed ? () => finishRead(read) : undefined,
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
