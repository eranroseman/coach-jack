import {
  useAction,
  useConvex,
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
import type { ActivityId } from "../convex/activities";
import { api } from "../convex/_generated/api";
import { ACTIVITY_RECEIPT_BATCH_SIZE } from "../convex/domain/activityLimits";
import type { ProposalReceipt } from "../convex/proposals";
import type { RecordId } from "../convex/records";

type DecisionArgs = FunctionArgs<typeof api.proposals.respond>;
export type DecisionView =
  | { state: "saving" | "failed" | ProposalReceipt["state"] }
  | { state: "uncertain"; retry(): void };
type Decision = {
  goal: boolean;
  args: DecisionArgs;
  state: DecisionView["state"];
};

type Request = FunctionArgs<typeof api.coach.sendTurn>;
type Reply = FunctionReturnType<typeof api.coach.sendTurn>;
type Draft = NonNullable<Reply["draft"]>;
type Review = {
  request: Request;
  draft: Draft;
  conflict?: number;
  invalid?: boolean;
  countNotice?: string;
  readInterrupted?: boolean;
};
type PendingSave = {
  basis?: Draft["basis"];
  report?: Draft["report"];
  request: Request;
  activities: FunctionArgs<
    typeof api.coachTurns.confirmActivities
  >["activities"];
  status: "saving" | "uncertain";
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
const noQueries: RequestForQueries = {};
const MAX_CONTEXT_MESSAGES = 24;
const CONTEXT_CHARACTER_BUDGET = 24_000;
type FailureRecovery = NonNullable<NonNullable<Receipt>["failureRecovery"]>;
type TurnFailure = { recovery?: FailureRecovery };
type EditOriginal = { turnId: string; message: string };
type TranscriptTurn = {
  failure?: TurnFailure;
  id: string;
  consentVersion: number;
  contextVersion: number;
  message: string;
  reply?: string;
  continued?: boolean;
};
type ContextMessage = Request["messages"][number] & {
  reviewedTurnId?: string;
  continued?: boolean;
};
type ReceiptDetail = Pick<
  Draft["activities"][number],
  "type" | "date" | "week" | "minutes"
>;
function receiptDetail({
  type,
  date,
  week,
  minutes,
}: ReceiptDetail): ReceiptDetail {
  return { type: type.trim(), date, week, minutes };
}
type Conversation = {
  factReview?: FunctionArgs<typeof api.coachingFacts.confirm>;
  factStatus?:
    | "saving"
    | "saved"
    | "skipped"
    | "mixed"
    | "cancelled"
    | "failed";
  decisions: ReadonlyMap<string, Decision>;
  transcript: TranscriptTurn[];
  context: ContextMessage[];
  reviewSnapshotId?: string;
  receipts: (Reply["receipts"][number] & {
    turnId: string;
    detail?: ReceiptDetail;
  })[];
  review?: Review;
  save?: PendingSave;
  read?: Read;
  savedTurnId?: string;
  readInterrupted?: boolean;
  proposal?: { turnId: string; card: NonNullable<Reply["proposal"]> };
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
const empty: Conversation = {
  transcript: [],
  context: [],
  receipts: [],
  decisions: new Map(),
};

function paused(turn: Conversation["turn"]) {
  // A completed receipt can precede the reply. Once both arrive, keep
  // watching for removals and proposal changes even if waiting was paused.
  return (
    turn?.stopped &&
    (turn.reservation !== "finished" || turn.delivery === "sending")
  );
}

function recentContext<Message extends Request["messages"][number]>(
  messages: Message[],
  budget = CONTEXT_CHARACTER_BUDGET,
): Message[] {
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

function refreshProposal(
  chat: Conversation,
  turnId: string,
  card: Reply["proposal"],
) {
  const shown = chat.proposal;
  if (
    !card ||
    shown?.turnId !== turnId ||
    shown.card.id !== card.id ||
    JSON.stringify(shown.card) === JSON.stringify(card)
  )
    return chat;
  return { ...chat, proposal: { turnId, card } };
}

function failTurn(
  chat: Conversation,
  recovery?: FailureRecovery,
): Conversation {
  const latest = chat.transcript.at(-1);
  if (!latest || (latest.failure && latest.failure.recovery === recovery))
    return chat;
  return {
    ...chat,
    transcript: [
      ...chat.transcript.slice(0, -1),
      { ...latest, failure: { recovery } },
    ],
  };
}

// The subscription and action can arrive in either order. A removal is final,
// and a delayed running snapshot must never reopen a finished turn.
function mergeResult(
  chat: Conversation,
  result: Pick<Reply, "receipts" | "proposal" | "preservesReview">,
  finished: boolean,
  subscription = false,
  saveFor?: Request,
): Conversation {
  const { turn } = chat;
  if (!turn) return chat;
  const source = saveFor ?? turn.request;
  const review = chat.review;
  const save = chat.save;
  const confirmed =
    save &&
    save.request.turnId === source.turnId &&
    result.receipts.length === save.activities.length;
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
      const item = confirmed && save.activities[index];
      receipts.set(receipt.activityId, {
        ...receipt,
        turnId: source.turnId,
        detail:
          item && receipt.status === "saved" ? receiptDetail(item) : undefined,
      });
      changed = true;
    }
  }
  if (confirmed) {
    // The editor owns permission to continue. A later grant retires
    // that permission without losing the frozen save or its receipts.
    const currentReview = review?.request.turnId === source.turnId;
    chat = {
      ...chat,
      save: undefined,
      review: currentReview ? undefined : review,
      savedTurnId: source.turnId,
      readInterrupted: currentReview && review.readInterrupted,
      read:
        currentReview &&
        review.request.messages.length &&
        review.draft.reads.length
          ? { request: review.request, reads: review.draft.reads }
          : chat.read,
    };
  }
  // A confirmation for a previous draft never reserves a newer message.
  if (saveFor)
    return changed ? { ...chat, receipts: [...receipts.values()] } : chat;
  if (
    !result.preservesReview &&
    chat.review &&
    chat.review.request.turnId !== source.turnId
  )
    chat = { ...chat, review: undefined };
  if (
    !result.preservesReview &&
    chat.read &&
    chat.read.request.turnId !== source.turnId
  )
    chat = { ...chat, read: undefined };
  if (
    !result.preservesReview &&
    chat.factReview &&
    chat.factReview.turnId !== source.turnId
  )
    chat = { ...chat, factReview: undefined };
  if (turn.reservation === "finished") {
    // Refresh only the matching card so an older snapshot cannot reopen it.
    if (subscription)
      chat = refreshProposal(chat, source.turnId, result.proposal);
    return changed ? { ...chat, receipts: [...receipts.values()] } : chat;
  }
  // A grant retires the old card even while the turn is still running.
  const proposal = result.preservesReview
    ? chat.proposal
    : finished && result.proposal
      ? { turnId: source.turnId, card: result.proposal }
      : undefined;
  if (
    !changed &&
    !finished &&
    turn.reservation === "running" &&
    proposal === chat.proposal
  )
    return chat;
  return {
    ...chat,
    receipts: changed ? [...receipts.values()] : chat.receipts,
    proposal,
    turn: finished
      ? { ...turn, reservation: "finished", stopped: false }
      : { ...turn, reservation: "running" },
  };
}

function clearHistory(state: Conversation): Conversation {
  // Keep turn identities for receipt recovery and deliberate saves. A request
  // stripped of its messages can never become retryable on a later renewal.
  function strip(request: Request): Request {
    return { ...request, messages: [], reviewSnapshotId: undefined };
  }
  const { review, save, turn } = state;
  return {
    ...state,
    factReview: undefined,
    context: [],
    reviewSnapshotId: undefined,
    read: undefined,
    readInterrupted: !!state.read || state.readInterrupted,
    review: review && {
      ...review,
      request: strip(review.request),
      readInterrupted: !!review.draft.reads.length || review.readInterrupted,
      draft: { ...review.draft, reads: [] },
    },
    save: save && {
      ...save,
      request: strip(save.request),
    },
    turn: turn && {
      ...turn,
      request: strip(turn.request),
      delivery: turn.delivery === "answered" ? "answered" : "interrupted",
    },
  };
}

export function useConversation(
  recordId: RecordId,
  consentVersion: number | null,
  active: boolean,
  contextVersion: number,
  conversationId: string,
) {
  const convex = useConvex();
  const confirmFacts = useMutation(api.coachingFacts.confirm);
  const cancelFacts = useMutation(api.coachingFacts.cancel);
  const factAttempts = useRef(new WeakSet<object>());
  const respond = useMutation(api.proposals.respond);
  const submittedDecisions = useRef(new WeakSet<object>());
  const confirm = useMutation(api.coachTurns.confirmActivities);
  const resumeRead = useAction(api.coach.continueAfterSave);
  const submitted = useRef(new WeakSet<Review | PendingSave>());
  const startedReads = useRef(new WeakSet<Read>());
  const sendTurn = useAction(api.coach.sendTurn);
  // Ordering stays per tab across renewals. Only the context sent to the model resets.
  const [chat, setChat] = useState(empty);
  const { turn } = chat;
  const request = turn?.request;
  const stopped = paused(turn);
  const currentId = request?.turnId;
  const review = chat.review;
  const save = chat.save;
  const savingRequest = save?.request;
  const proposalTurnId = chat.proposal?.turnId;
  const [recheck, setRecheck] = useState<
    "waiting" | "resubscribe" | "pending"
  >();
  const queries = useMemo(() => {
    const queries: RequestForQueries = {};
    if (currentId && !stopped) {
      queries.current = {
        query: api.coachTurns.receipt,
        args: { recordId, conversationId, turnId: currentId },
      };
    }
    if (proposalTurnId && proposalTurnId !== currentId) {
      queries.proposal = {
        query: api.coachTurns.receipt,
        args: { recordId, conversationId, turnId: proposalTurnId },
      };
    }
    if (savingRequest && (savingRequest.turnId !== currentId || stopped)) {
      queries.save = {
        query: api.coachTurns.receipt,
        args: turnFields(savingRequest),
      };
    }
    // A different tab cannot verify a failed historical receipt check.
    if (active || recheck) {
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
    if (recheck && request && Object.keys(queries).length === 0) {
      // A save may have settled while the current turn was paused.
      queries.verify = {
        query: api.coachTurns.receipt,
        args: turnFields(request),
      };
    }
    return queries;
  }, [
    recordId,
    conversationId,
    currentId,
    proposalTurnId,
    request,
    savingRequest,
    stopped,
    chat.receipts,
    active,
    recheck,
  ]);
  const observed: Record<
    string,
    Receipt | RemovedActivityIds | Error | undefined
  > = useQueries(recheck === "resubscribe" ? noQueries : queries);
  const results = Object.values(observed);
  const accessLost = results.some(
    (result) => result instanceof ConvexError && revoked(result.data),
  );
  const failed = results.some((result) => result instanceof Error);
  const pending = results.includes(undefined) || results.length === 0;
  const accessCheck: "clear" | "checking" | "delayed" =
    recheck === "pending"
      ? "delayed"
      : failed || recheck
        ? "checking"
        : "clear";
  const checkingAccess = accessCheck !== "clear";

  useEffect(() => {
    if (!request || accessLost) return;
    if (recheck === "resubscribe") setRecheck("pending");
    else if (!failed && !pending) setRecheck(undefined);
    else if (failed && !recheck) setRecheck("waiting");
    else if (recheck === "waiting" || (recheck === "pending" && failed)) {
      const timer = setTimeout(() => setRecheck("resubscribe"), 5_000);
      return () => clearTimeout(timer);
    }
  }, [request, accessLost, failed, pending, recheck]);

  useEffect(() => {
    if (!request) return;
    setChat((state) => {
      if (state.turn?.request !== request) return state;
      if (accessLost) return { ...empty, revoked: true };
      // Only the current turn can prove a grant and retire the old card.
      const current = observed.current;
      let updated = state;
      if (
        current &&
        !(current instanceof Error) &&
        !Array.isArray(current) &&
        !paused(state.turn)
      ) {
        updated = mergeResult(
          state,
          current,
          current.state !== "running",
          true,
        );
        if (current.state === "failed")
          updated = failTurn(updated, current.failureRecovery);
      }
      const previous = observed.proposal;
      if (
        proposalTurnId &&
        previous &&
        !Array.isArray(previous) &&
        !(previous instanceof Error)
      )
        updated = refreshProposal(updated, proposalTurnId, previous.proposal);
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
  }, [request, observed, accessLost, savingRequest, proposalTurnId]);

  const currentContext =
    request?.consentVersion === consentVersion &&
    request.contextVersion === contextVersion;
  useLayoutEffect(() => {
    if (!request?.messages.length || currentContext) return;
    setChat((state) =>
      state.turn?.request === request ? clearHistory(state) : state,
    );
  }, [request, currentContext]);

  async function submit(next: Request) {
    try {
      const reply = await sendTurn(next);
      setChat((state) => {
        if (state.turn?.request.turnId !== next.turnId) return state;
        const delivery =
          reply.interrupted || state.turn.delivery === "interrupted"
            ? "interrupted"
            : reply.pending
              ? "pending"
              : reply.recovered
                ? "recovered"
                : "answered";
        let updated = mergeResult(
          { ...state, turn: { ...state.turn, delivery } },
          reply,
          !reply.pending,
        );
        // A duplicate can omit the failure flag. Never discard stronger
        // evidence that already arrived with the receipt.
        const failure = updated.transcript.at(-1)?.failure;
        if (!failure && (reply.failed || reply.interrupted))
          updated = failTurn(updated);
        if (delivery === "interrupted") return clearHistory(updated);
        if (delivery !== "answered" || reply.failed || failure) return updated;
        const message: ContextMessage = {
          role: "assistant",
          content: reply.text,
          reviewedTurnId: reply.draft ? next.turnId : undefined,
        };
        return {
          ...updated,
          ...(reply.factReview && {
            factReview: { ...turnFields(next), ...reply.factReview },
            factStatus: undefined,
          }),
          reviewSnapshotId: reply.reviewSnapshotId,
          review: reply.draft
            ? { request: next, draft: reply.draft }
            : updated.review,
          transcript: state.transcript.map((entry) =>
            entry.id === next.turnId ? { ...entry, reply: reply.text } : entry,
          ),
          context: recentContext([
            ...state.context,
            next.messages[next.messages.length - 1],
            message,
          ]),
        };
      });
    } catch (error) {
      setChat((state) => {
        if (state.turn?.request.turnId !== next.turnId) return state;
        const code = error instanceof ConvexError ? error.data : undefined;
        if (revoked(code)) {
          return { ...empty, revoked: true };
        }
        const delivery =
          code === "STALE_CONTEXT" ||
          code === "CONSENT_REQUIRED" ||
          state.turn.delivery === "interrupted"
            ? "interrupted"
            : "lost";
        if (delivery === "interrupted") return clearHistory(state);
        return { ...state, turn: { ...state.turn, delivery } };
      });
    }
  }

  async function submitDecision(
    turnId: string,
    args: DecisionArgs,
  ): Promise<void> {
    const previous = chat.decisions.get(turnId);
    const control = previous ?? chat.proposal?.card;
    if (
      !control ||
      submittedDecisions.current.has(control) ||
      checkingAccess ||
      accessLost ||
      chat.revoked
    )
      return;
    submittedDecisions.current.add(control);
    const goal =
      previous?.goal ?? chat.proposal?.card.change.kind === "createGoal";
    const attempt: Decision = { args, goal, state: "saving" };
    setChat((state) => ({
      ...state,
      decisions: new Map(state.decisions).set(turnId, attempt),
    }));
    let outcome: Decision["state"];
    try {
      const receipt = await respond(args);
      outcome =
        receipt.proposalId === args.proposalId ? receipt.state : "uncertain";
    } catch (error) {
      if (error instanceof ConvexError && revoked(error.data)) {
        setChat((state) =>
          state.decisions.get(turnId) === attempt
            ? { ...empty, revoked: true }
            : state,
        );
        return;
      }
      outcome = error instanceof ConvexError ? "failed" : "uncertain";
    }
    setChat((state) =>
      state.decisions.get(turnId) === attempt
        ? {
            ...state,
            decisions: new Map(state.decisions).set(turnId, {
              args,
              goal,
              state: outcome,
            }),
          }
        : state,
    );
  }

  function decide(choice: DecisionArgs["decision"]) {
    const proposal = chat.proposal;
    if (
      proposal?.card.state !== "pending" ||
      chat.decisions.has(proposal.turnId)
    )
      return;
    const {
      id,
      change: { kind },
    } = proposal.card;
    const args = Object.freeze({
      recordId,
      proposalId: id,
      decision: choice,
      ...(choice === "accept" &&
        (kind === "unskipActivity" ||
          kind === "unlinkActivity" ||
          kind === "reconsiderSubstitution") && { reviewedKind: kind }),
    });
    void submitDecision(proposal.turnId, args);
  }
  function decisionView(turnId: string): DecisionView | undefined {
    const decision = chat.decisions.get(turnId);
    if (!decision) return;
    return decision.state === "uncertain"
      ? {
          state: "uncertain",
          retry: () => void submitDecision(turnId, decision.args),
        }
      : { state: decision.state };
  }

  const latest = chat.transcript.at(-1);
  const waiting =
    !latest?.failure &&
    (turn?.reservation === "running" || turn?.delivery === "sending");
  const savingDraft = !!savingRequest;
  const draftLocked =
    savingDraft || (review?.request.turnId !== currentId && waiting);
  // Guard repeated events before React commits the disabled controls.
  const attempt = save ?? review;
  function submitting() {
    return !!attempt && submitted.current.has(attempt);
  }

  function changeDraft(draft: Draft) {
    if (!review || draftLocked || submitting()) return;
    const index = review.conflict;
    const previous =
      index === undefined ? undefined : review.draft.activities[index];
    const conflict =
      previous?.match || previous?.matches
        ? draft.activities.findIndex(
            (item) =>
              item.match === previous.match &&
              item.matches === previous.matches &&
              item.type === previous.type &&
              item.date === previous.date &&
              item.week === previous.week &&
              item.pillar === previous.pillar,
          )
        : -1;
    setChat((state) => ({
      ...state,
      review: {
        ...review,
        draft,
        invalid: false,
        conflict: conflict < 0 ? undefined : conflict,
      },
    }));
  }

  function discardDraft() {
    if (!draftLocked && !submitting())
      setChat((state) => ({ ...state, review: undefined }));
  }

  async function saveDraft() {
    if (!attempt || submitting() || save?.status === "saving") return;
    if (!save && (review?.conflict !== undefined || draftLocked)) return;
    submitted.current.add(attempt);
    const source = attempt.request;
    const { basis, report } = "activities" in attempt ? attempt : attempt.draft;
    const activities =
      "activities" in attempt
        ? attempt.activities
        : attempt.draft.activities.map(({ planned, ...item }) => item);
    setChat((state) => ({
      ...state,
      save: { request: source, activities, basis, report, status: "saving" },
      review: review && { ...review, invalid: false },
    }));
    try {
      const receipts = await confirm({
        ...turnFields(source),
        activities,
        ...(basis && { basis }),
      });
      setChat((state) => mergeResult(state, { receipts }, true, false, source));
    } catch (error) {
      const stale =
        error instanceof ConvexError && error.data === "COUNT_CHANGED";
      const fresh =
        stale && report
          ? await convex
              .query(api.activities.reviewCount, { recordId, report })
              .catch(() => undefined)
          : undefined;
      setChat((state) => {
        if (state.save?.request.turnId !== source.turnId) return state;
        if (!(error instanceof ConvexError))
          return { ...state, save: { ...state.save, status: "uncertain" } };
        if (revoked(error.data)) return { ...empty, revoked: true };
        if (state.review?.request.turnId !== source.turnId)
          return { ...state, save: undefined };
        if (error.data === "STALE_TURN")
          return { ...state, save: undefined, review: undefined };
        if (stale) {
          const countNotice = !fresh
            ? "The week changed. Discard this draft and report the count again."
            : fresh.clarify
              ? "The week changed. Discard this draft and clarify the total or additional occasions."
              : !fresh.items.length
                ? "Already counted. Discard this draft."
                : `The week changed. ${fresh.known} already logged. Review the new entries before saving.`;
          return {
            ...state,
            save: undefined,
            review: {
              ...state.review,
              countNotice,
              draft: {
                ...state.review.draft,
                basis: fresh?.basis,
                choices: fresh?.choices,
                activities: fresh?.items ?? [],
              },
            },
          };
        }
        const conflict =
          error.data?.code === "MATCH_CHANGED" ? error.data.index : undefined;
        return {
          ...state,
          save: undefined,
          review: {
            ...state.review,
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
          if (answer.interrupted) return clearHistory(state);
          if (answer.failed)
            return { ...state, read: { ...pending, failed: true } };
          return {
            ...state,
            read: undefined,
            reviewSnapshotId: answer.reviewSnapshotId ?? state.reviewSnapshotId,
            transcript: state.transcript.map((entry) =>
              entry.id === source.turnId
                ? { ...entry, reply: answer.text, continued: true }
                : entry,
            ),
            context: recentContext(
              state.context.map((message) =>
                message.reviewedTurnId === source.turnId
                  ? { ...message, content: answer.text, continued: true }
                  : message,
              ),
            ),
          };
        });
      } catch (error) {
        setChat((state) => {
          if (state.read !== pending) return state;
          const code = error instanceof ConvexError ? error.data : undefined;
          if (revoked(code)) return { ...empty, revoked: true };
          if (code === "STALE_TURN") return { ...state, read: undefined };
          if (code === "CONSENT_REQUIRED" || code === "STALE_CONTEXT")
            return clearHistory(state);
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
      !checkingAccess &&
      read.request.consentVersion === consentVersion &&
      read.request.contextVersion === contextVersion
    )
      void finishRead(read);
  }, [read, checkingAccess, consentVersion, contextVersion, finishRead]);

  const finished = turn?.reservation === "finished";
  const blocked = consentVersion === null || chat.revoked;
  const busy =
    checkingAccess ||
    chat.factStatus === "saving" ||
    savingDraft ||
    (waiting && !stopped && currentContext);
  // The transcript preserves the outcome. Only the live subscription can
  // authorize copying the original message back into the composer.
  const receipt = observed.current;
  const editOriginal: EditOriginal | undefined =
    active &&
    !blocked &&
    !busy &&
    !accessLost &&
    currentContext &&
    request.recordId === recordId &&
    request.conversationId === conversationId &&
    request.messages.length &&
    latest?.id === request.turnId &&
    latest.failure?.recovery === "readOnly" &&
    receipt &&
    !(receipt instanceof Error) &&
    !Array.isArray(receipt) &&
    receipt.state === "failed" &&
    receipt.failureRecovery === "readOnly"
      ? { turnId: latest.id, message: latest.message }
      : undefined;
  const canRetry =
    !blocked &&
    !savingDraft &&
    turn?.delivery === "lost" &&
    !stopped &&
    !turn.reservation &&
    currentContext;

  function send(content: string) {
    if (blocked || busy || submitting() || !content.trim()) return;
    // Only answered exchanges enter context. A new send must not silently
    // replay a request the person stopped waiting for or chose not to retry.
    const context = currentContext ? chat.context : [];
    const modelContext = context.map(
      ({ role, content, reviewedTurnId, continued }) => {
        if (!reviewedTurnId) return { role, content };
        // Use the receipts for this draft, including removals received later.
        const receipts = chat.receipts.filter(
          (r) => r.turnId === reviewedTurnId,
        );
        if (receipts.length === 0) return { role, content };
        const saved = receipts.filter((r) => r.status === "saved").length;
        const confirmation = `Activity review completed. Activities saved: ${saved}. Activities removed: ${receipts.length - saved}.`;
        return {
          role,
          content: continued ? `${confirmation}\n\n${content}` : confirmation,
        };
      },
    );
    const message = { role: "user" as const, content: content.trim() };
    const next: Request = {
      recordId,
      conversationId,
      consentVersion,
      contextVersion,
      ...(chat.reviewSnapshotId && currentContext
        ? { reviewSnapshotId: chat.reviewSnapshotId }
        : {}),
      turnId: crypto.randomUUID(),
      sequence: (request?.sequence ?? 0) + 1,
      messages: [
        ...recentContext(
          modelContext,
          CONTEXT_CHARACTER_BUDGET - message.content.length,
        ),
        message,
      ],
    };
    setChat((state) => ({
      ...state,
      factStatus: undefined,
      read: undefined,
      readInterrupted: false,
      transcript: [
        ...state.transcript,
        {
          id: next.turnId,
          consentVersion,
          contextVersion,
          message: message.content,
        },
      ],
      context,
      turn: { request: next, delivery: "sending" },
    }));
    void submit(next);
    return next.turnId;
  }

  function retry() {
    if (!canRetry || !request || submitting()) return;
    setChat((state) => ({
      ...state,
      read: undefined,
      turn: { request, delivery: "sending" },
    }));
    void submit(request);
  }

  function setStopped(stopped: boolean) {
    setChat((state) =>
      state.turn && state.turn.request === request
        ? { ...state, turn: { ...state.turn, stopped } }
        : state,
    );
  }

  const values = Object.values(chat.factReview?.answers ?? {});
  const factOutcome = values.includes(null)
    ? values.some((value) => value !== null)
      ? "mixed"
      : "skipped"
    : "saved";
  async function decideFacts(save: boolean) {
    const review = chat.factReview;
    if (
      !review ||
      busy ||
      blocked ||
      !currentContext ||
      factAttempts.current.has(review)
    )
      return;
    factAttempts.current.add(review);
    setChat((state) => ({ ...state, factStatus: "saving" }));
    let status: Conversation["factStatus"] = save ? factOutcome : "cancelled";
    try {
      if (save) await confirmFacts(review);
      else {
        const { recordId, conversationId, turnId } = review;
        await cancelFacts({ recordId, conversationId, turnId });
      }
    } catch (error) {
      if (error instanceof ConvexError && revoked(error.data)) {
        setChat({ ...empty, revoked: true });
        return;
      }
      status = "failed";
    }
    setChat((state) =>
      state.factStatus === "saving"
        ? { ...state, factReview: undefined, factStatus: status }
        : state,
    );
  }
  return {
    factReview: currentContext ? chat.factReview : undefined,
    factStatus: chat.factStatus,
    factOutcome,
    decideFacts,
    goalDecision: (turnId: string) => chat.decisions.get(turnId)?.goal,
    draft: review?.draft,
    draftTurnId: savingRequest?.turnId ?? review?.request.turnId,
    draftLocked,
    changeDraft,
    discardDraft,
    saveDraft,
    saveState:
      save?.status ??
      (!review && chat.savedTurnId ? ("saved" as const) : ("editing" as const)),
    savedTurnId: chat.savedTurnId,
    conflict: review?.conflict,
    invalidDraft: review?.invalid,
    countNotice: review?.countNotice,
    readInterrupted: chat.readInterrupted,
    retryRead:
      read?.failed &&
      read.request.contextVersion === contextVersion &&
      read.request.consentVersion === consentVersion
        ? () => finishRead(read)
        : undefined,
    transcript: chat.transcript,
    editOriginal,
    receipts: chat.receipts,
    corrected(activityId: ActivityId, updated: ReceiptDetail) {
      const detail = receiptDetail(updated);
      setChat((state) => ({
        ...state,
        receipts: state.receipts.map((receipt) =>
          receipt.activityId === activityId && receipt.status === "saved"
            ? { ...receipt, detail }
            : receipt,
        ),
      }));
    },
    proposalTurnId,
    proposal: chat.proposal?.card,
    proposalDecision: proposalTurnId ? decisionView(proposalTurnId) : undefined,
    displacedDecision(turnId: string): DecisionView | undefined {
      if (turnId !== proposalTurnId) return decisionView(turnId);
    },
    decide,
    revoked: chat.revoked || accessLost,
    accessCheck,
    checkAccessAgain: () => setRecheck("resubscribe"),
    busy,
    send,
    retry: canRetry ? retry : undefined,
    stop: waiting && !stopped ? () => setStopped(true) : undefined,
    resume: stopped ? () => setStopped(false) : undefined,
    recovered:
      !latest?.failure &&
      finished &&
      (turn.delivery === "lost" ||
        turn.delivery === "pending" ||
        turn.delivery === "recovered"),
    interrupted: turn?.delivery === "interrupted",
  };
}
