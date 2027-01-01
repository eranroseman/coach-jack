import { topicLabels } from "./formatSchedule";
import { pillars, type Pillar } from "../convex/domain/actions";
import { KnowledgeLibrary } from "./KnowledgeLibrary";
import {
  Fragment,
  type RefObject,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ReceiptEditor } from "./EntryReview";
import type { ActivityId } from "../convex/activities";
import type { RecordId } from "../convex/records";
import { useConversation } from "./useConversation";
import { ActivityLogDraft } from "./ActivityLogDraft";
import { CoachReply } from "./CoachReply";
import { useQuery } from "convex/react";
import { api } from "../convex/_generated/api";
import { isPlainClick } from "./recordNavigation";
import { ProposalDecisionStatus } from "./ProposalDecisionStatus";
import "./Coach.css";

const ProposalCard = lazy(() =>
  import("./ProposalCard").then(({ ProposalCard }) => ({
    default: ProposalCard,
  })),
);

const starters: Record<Pillar, string> = {
  movement: "I'd like to talk about being active.",
  nutrition: "I'd like to talk about what I eat.",
  sleep: "I'd like to talk about my sleep.",
  stress: "I'd like to talk about handling stress.",
  connection: "I'd like to talk about connecting with people.",
  substances: "I'd like to talk about reducing risks from substance use.",
};
const TRANSCRIPT_PAGE_SIZE = 30;

type Props = {
  recordId: RecordId;
  conversationId?: string;
  contextVersion?: number;
  consentVersion: number | null;
  active?: boolean;
  onManageGoals?: () => void;
  onViewWeek?: () => void;
  onLogActivity?: (button: HTMLButtonElement) => void;
  draftStarter?: { message: string };
  onDraftStarterUsed?: (starter: { message: string }) => void;
  focusRequest?: object;
};

export function Coach(props: Props) {
  return (
    <Conversation
      key={JSON.stringify([props.recordId, props.conversationId])}
      {...props}
    />
  );
}

function Conversation({
  recordId,
  conversationId: tab,
  contextVersion = 0,
  consentVersion,
  active = true,
  onManageGoals,
  onViewWeek,
  onLogActivity,
  draftStarter,
  onDraftStarterUsed,
  focusRequest,
}: Props) {
  const [topicsOpen, setTopicsOpen] = useState(false);
  const [editing, setEditing] = useState<ActivityId>();
  const [conversationId] = useState(() => tab ?? crypto.randomUUID());
  const chat = useConversation(
    recordId,
    consentVersion,
    active,
    contextVersion,
    conversationId,
  );
  const latestTurn = chat.transcript.at(-1);
  const heading = useRef<HTMLHeadingElement>(null);
  const revokedNotice = useRef<HTMLParagraphElement>(null);
  const handledFocus = useRef<Props["focusRequest"]>(undefined);
  const latestResponse = useRef<HTMLElement>(null);
  const reviewResponse = useRef<HTMLElement>(null);
  const focusTurn = useRef<string | undefined>(undefined);
  const restoreRecoveryFocus = useRef(false);
  const earlierMessage = useRef<HTMLParagraphElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const unsent = useRef<{ consentVersion: number; text: string }>(undefined);
  const proposalPosition = useRef<HTMLDivElement>(null);
  const usedStarter = useRef<Props["draftStarter"]>(undefined);
  const replaceDraftButton = useRef<HTMLButtonElement>(null);
  const draftChoiceId = useId();
  const [invalidVersion, setInvalidVersion] = useState<number>();
  const [suggestion, setSuggestion] = useState<{
    turnId?: string;
    message: string;
    consentVersion: number;
  }>();
  const [earliestRevealed, setEarliestRevealed] = useState<number>();
  const transcriptStart = Math.min(
    earliestRevealed ?? Infinity,
    Math.max(0, chat.transcript.length - TRANSCRIPT_PAGE_SIZE),
  );
  const draftChoice =
    suggestion?.consentVersion === consentVersion &&
    (!suggestion.turnId || suggestion.turnId === chat.editOriginal?.turnId)
      ? suggestion
      : undefined;
  useLayoutEffect(() => {
    if (suggestion && !draftChoice) setSuggestion(undefined);
  }, [suggestion, draftChoice]);
  const recoveryAction = chat.retry ?? chat.stop ?? chat.resume;
  const recoveryLabel = chat.retry
    ? "Retry"
    : chat.stop
      ? "Stop waiting"
      : chat.resume
        ? "Resume waiting"
        : undefined;
  const recoveryControl = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    restoreRecoveryFocus.current = false;
    return () => {
      restoreRecoveryFocus.current = document.activeElement === button;
    };
  }, []);

  // Keep the uncontrolled composer in tab memory during an access check.
  useLayoutEffect(() => {
    if (chat.revoked || unsent.current?.consentVersion !== consentVersion)
      unsent.current = undefined;
    const input = composer.current;
    if (chat.accessCheck !== "clear" || !input || consentVersion === null)
      return;
    if (unsent.current) input.value = unsent.current.text;
    unsent.current = undefined;
    return () => {
      unsent.current = { consentVersion, text: input.value };
    };
  }, [consentVersion, chat.revoked, chat.accessCheck]);

  const offerMessage = useCallback(
    (message: string, turnId?: string) => {
      const input = composer.current;
      if (!input || chat.busy || consentVersion === null) return;
      if (input.value.trim() && input.value !== message) {
        setSuggestion({ message, consentVersion, turnId });
        return;
      }
      input.value = message;
      setSuggestion(undefined);
      setInvalidVersion(undefined);
      if (!input.closest("[hidden]")) input.focus();
    },
    [chat.busy, consentVersion],
  );

  useLayoutEffect(() => {
    const target = heading.current;
    if (
      !focusRequest ||
      handledFocus.current === focusRequest ||
      !target ||
      target.closest("[hidden]")
    ) {
      return;
    }
    handledFocus.current = focusRequest;
    if (
      draftStarter &&
      usedStarter.current !== draftStarter &&
      composer.current &&
      !chat.busy
    )
      return;
    if (document.activeElement === document.body) target.focus();
  }, [focusRequest, draftStarter, chat.busy]);

  useLayoutEffect(() => {
    if (
      !active ||
      consentVersion === null ||
      chat.accessCheck !== "clear" ||
      !composer.current ||
      chat.busy ||
      !draftStarter
    )
      return;
    if (usedStarter.current === draftStarter) return;
    usedStarter.current = draftStarter;
    offerMessage(draftStarter.message);
    onDraftStarterUsed?.(draftStarter);
  }, [
    active,
    consentVersion,
    chat.accessCheck,
    chat.busy,
    draftStarter,
    offerMessage,
    onDraftStarterUsed,
  ]);

  useLayoutEffect(() => {
    const button = replaceDraftButton.current;
    if (draftChoice && button && !button.closest("[hidden]")) button.focus();
  }, [draftChoice]);

  useLayoutEffect(() => {
    const sent = latestTurn && focusTurn.current === latestTurn.id;
    const restore =
      (chat.revoked || !recoveryLabel) &&
      restoreRecoveryFocus.current &&
      document.activeElement === document.body;
    if (sent) focusTurn.current = undefined;
    restoreRecoveryFocus.current = false;
    if (!sent && !restore) return;

    const target = chat.revoked
      ? revokedNotice.current
      : latestResponse.current;
    if (active && target && !target.closest("[hidden]")) target.focus();
  }, [active, chat.revoked, latestTurn, recoveryLabel]);

  useLayoutEffect(() => {
    const target = earlierMessage.current;
    if (
      earliestRevealed !== undefined &&
      target &&
      !target.closest("[hidden]")
    ) {
      target.focus();
    }
  }, [earliestRevealed]);

  if (chat.revoked)
    return (
      <p ref={revokedNotice} role="alert" tabIndex={-1}>
        This coaching record is no longer available.
      </p>
    );
  if (chat.accessCheck !== "clear")
    return chat.accessCheck === "checking" ? (
      <p role="status">Checking access to your coaching record…</p>
    ) : (
      <div>
        <p role="status">
          Checking access to your coaching record is taking longer than
          expected.
        </p>
        <button type="button" onClick={chat.checkAccessAgain}>
          Check access again
        </button>{" "}
        {/* biome-ignore lint/a11y/useValidAnchor: Week is a navigable destination with a native hash fallback. */}
        <a
          href="#this-week"
          onClick={(event) => {
            if (!onViewWeek || !isPlainClick(event)) return;
            event.preventDefault();
            onViewWeek();
          }}
        >
          Week
        </a>
      </div>
    );

  function save() {
    const target = reviewResponse.current;
    if (
      active &&
      !document.hidden &&
      target &&
      !target.closest("[hidden]") &&
      document.activeElement?.closest(".draft-controls")
    )
      target.focus();
    void chat.saveDraft();
  }

  const receiptsByTurn = new Map<string, typeof chat.receipts>();
  const visibleTurns = chat.transcript.slice(transcriptStart);
  const visibleTurnIds = new Set(visibleTurns.map(({ id }) => id));
  for (const receipt of chat.receipts) {
    if (!visibleTurnIds.has(receipt.turnId)) continue;
    const receipts = receiptsByTurn.get(receipt.turnId) ?? [];
    receipts.push(receipt);
    receiptsByTurn.set(receipt.turnId, receipts);
  }
  const pendingProposal =
    chat.proposal?.state === "pending" && !chat.proposalDecision;
  const invalid = invalidVersion === consentVersion;
  const waitingForReply =
    latestTurn &&
    latestTurn.reply === undefined &&
    !latestTurn.failure &&
    !chat.recovered &&
    !chat.interrupted &&
    !chat.retry;
  let status = "";
  if (chat.recovered)
    status =
      "The original reply was lost. Check the saved results here or in Week before reporting an activity again. Review other changes before asking again.";
  else if (chat.interrupted)
    status =
      "Chat settings changed. Your previous message won’t be sent again.";
  else if (chat.resume)
    status =
      "Waiting paused. Your message can still finish processing and save changes.";
  else if (waitingForReply) status = "Waiting for Coach Jack’s reply…";

  const original = chat.editOriginal;
  const viewWeek = onViewWeek && (
    <button type="button" onClick={onViewWeek}>
      View Week
    </button>
  );

  return (
    <section id="coach" className="panel" aria-labelledby="coach-heading">
      <div className="coach-header">
        <h2 ref={heading} id="coach-heading" tabIndex={-1}>
          Talk to Coach Jack
        </h2>
        {onLogActivity && (
          <button
            type="button"
            onClick={(event) => onLogActivity(event.currentTarget)}
          >
            Log activity
          </button>
        )}
      </div>
      {transcriptStart > 0 && (
        <button
          type="button"
          onClick={() =>
            setEarliestRevealed(
              Math.max(0, transcriptStart - TRANSCRIPT_PAGE_SIZE),
            )
          }
        >
          Show earlier messages
        </button>
      )}
      <div className="conversation" role="log" aria-label="Conversation">
        {visibleTurns.map((entry, index) => {
          const previous = chat.transcript[transcriptStart + index - 1];
          const decision = chat.displacedDecision(entry.id);
          const latest = entry.id === latestTurn?.id;
          const hasProposal = chat.proposalTurnId === entry.id;
          const hasActivityResults = receiptsByTurn.has(entry.id);
          const firstRevealed = index === 0 && earliestRevealed !== undefined;
          return (
            <div className="chat-turn" key={entry.id}>
              {previous &&
                (previous.consentVersion !== entry.consentVersion ||
                  previous.contextVersion !== entry.contextVersion) && (
                  <ConversationBoundary
                    renewed={previous.consentVersion !== entry.consentVersion}
                  />
                )}
              <p
                ref={firstRevealed ? earlierMessage : undefined}
                tabIndex={firstRevealed ? -1 : undefined}
                className="message"
                data-author="user"
              >
                <strong>You</strong>
                {entry.message}
              </p>
              <article
                className="chat-response"
                ref={(node) => {
                  if (latest) latestResponse.current = node;
                  if (entry.id === chat.draftTurnId)
                    reviewResponse.current = node;
                }}
                tabIndex={
                  latest ||
                  entry.id === chat.draftTurnId ||
                  entry.id === chat.savedTurnId
                    ? -1
                    : undefined
                }
                aria-label={
                  latest ? "Coach Jack’s reply and status" : undefined
                }
              >
                {entry.reply !== undefined && (
                  <CoachReply reply={entry.reply} continued={entry.continued} />
                )}
                {entry.failure && (
                  <p role="alert">Coach Jack couldn’t finish this reply.</p>
                )}
                {decision && (
                  <ProposalDecisionStatus
                    decision={decision}
                    goal={chat.goalDecision(entry.id)}
                  />
                )}
                {receiptsByTurn
                  .get(entry.id)
                  ?.map(({ activityId, status, detail }) => (
                    <Fragment key={activityId}>
                      <p className="chat-receipt">
                        <span>
                          {status === "saved"
                            ? "Activity saved."
                            : "Activity removed."}
                        </span>
                        {detail && (
                          <>
                            {" "}
                            {detail.type} ·{" "}
                            <time dateTime={detail.date ?? detail.week}>
                              {detail.date ?? detail.week}
                            </time>
                            {detail.minutes != null &&
                              ` · ${detail.minutes} minutes`}
                          </>
                        )}
                      </p>
                      {status === "saved" && (
                        <button
                          type="button"
                          onClick={() => setEditing(activityId)}
                        >
                          Review entry
                        </button>
                      )}
                    </Fragment>
                  ))}
                {latest && entry.failure && (
                  <>
                    {entry.failure.recovery === "readOnly" ? (
                      <p>You can ask your question again.</p>
                    ) : (
                      <>
                        <p>
                          {hasActivityResults
                            ? "Check the saved results here or in Week before reporting the activity again."
                            : !hasProposal &&
                              "If you reported an activity, check Week before reporting it again."}{" "}
                          {hasProposal
                            ? "Check the proposal below before requesting another change."
                            : "For other changes, check Week, Lifestyle goals or Settings before asking again."}
                        </p>
                        {(hasActivityResults || !hasProposal) && viewWeek}
                      </>
                    )}
                    {original?.turnId === entry.id && (
                      <button
                        type="button"
                        onClick={() =>
                          offerMessage(original.message, original.turnId)
                        }
                      >
                        Edit original message
                      </button>
                    )}
                  </>
                )}
                {entry.id === chat.savedTurnId && chat.readInterrupted && (
                  <p role="status">
                    Your activity was saved. Ask again for a fresh answer.
                  </p>
                )}
                {entry.id === chat.savedTurnId && chat.retryRead && (
                  <>
                    <p role="alert">
                      The activity was saved. Coach Jack couldn’t finish the
                      answer.
                    </p>
                    <button type="button" onClick={chat.retryRead}>
                      Retry answer
                    </button>
                  </>
                )}
                {latest && (
                  <>
                    <p role="status" className="action-status">
                      {status}
                    </p>
                    {chat.retry && (
                      <p role="alert">
                        No reply received. Retry to check the same request.
                        Check Week before reporting an activity again, or review
                        the relevant saved changes before making a new request.
                      </p>
                    )}
                    {(chat.retry || chat.recovered) && viewWeek}
                    {recoveryAction && (
                      <button
                        ref={recoveryControl}
                        type="button"
                        onClick={recoveryAction}
                      >
                        {recoveryLabel}
                      </button>
                    )}
                  </>
                )}
              </article>
              {latest && chat.proposal && (
                <div className="chat-jumps">
                  <button
                    type="button"
                    onClick={() => proposalPosition.current?.focus()}
                  >
                    {pendingProposal ? "Review proposal" : "See proposal"}
                  </button>
                </div>
              )}
            </div>
          );
        })}
        {latestTurn &&
          consentVersion !== null &&
          (latestTurn.consentVersion !== consentVersion ||
            latestTurn.contextVersion !== contextVersion) && (
            <ConversationBoundary
              renewed={latestTurn.consentVersion !== consentVersion}
            />
          )}
      </div>
      {active && latestTurn && consentVersion !== null && (
        <ReplyShortcut key={`reply-${consentVersion}`} composer={composer} />
      )}
      {editing && (
        <ReceiptEditor
          key={editing}
          recordId={recordId}
          activityId={editing}
          corrected={chat.corrected}
          close={() => setEditing(undefined)}
        />
      )}
      {chat.factReview && (
        <section className="chat-proposal" aria-label="Review answers to save">
          <h3>Remember for future conversations?</h3>
          <p>
            These answers replace any saved answers for the same topics. A skip
            records only that you skipped that topic.
          </p>
          <dl>
            {Object.entries(chat.factReview.answers).map(([topic, words]) => (
              <Fragment key={topic}>
                <dt>{topic.replaceAll("_", " ")}</dt>
                <dd
                  style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
                >
                  {words === null ? (
                    <strong>Skip this topic</strong>
                  ) : (
                    `Save this wording “${words}”`
                  )}
                </dd>
              </Fragment>
            ))}
          </dl>
          <button
            type="button"
            disabled={chat.busy}
            onClick={() => void chat.decideFacts(true)}
          >
            {chat.factOutcome === "skipped"
              ? "Record skip"
              : chat.factOutcome === "mixed"
                ? "Save answers and record skips"
                : "Save answers"}
          </button>
          <button
            type="button"
            disabled={chat.busy}
            onClick={() => void chat.decideFacts(false)}
          >
            Don’t save
          </button>
        </section>
      )}
      {chat.factStatus === "saved" && <p role="status">Answers saved.</p>}
      {chat.factStatus === "skipped" && <p role="status">Skip recorded.</p>}
      {chat.factStatus === "mixed" && (
        <p role="status">Answers saved and skips recorded.</p>
      )}
      {chat.factStatus === "cancelled" && (
        <p role="status">Answers declined.</p>
      )}
      {chat.factStatus === "failed" && (
        <p role="alert">
          Couldn’t confirm your choice. Check Saved answers in Settings.
        </p>
      )}
      {chat.proposal && (
        <div ref={proposalPosition} tabIndex={-1} className="chat-proposal">
          <Suspense fallback={<p role="status">Loading proposal…</p>}>
            <ProposalCard
              proposal={chat.proposal}
              decision={chat.proposalDecision}
              onDecide={chat.decide}
            />
          </Suspense>
        </div>
      )}
      {chat.draftTurnId && (
        <div className="draft-controls">
          {chat.countNotice && <p role="alert">{chat.countNotice}</p>}
          {chat.draft && (
            <ActivityLogDraft
              key={`${chat.draftTurnId}:${chat.draft.basis?.version}`}
              draft={chat.draft}
              locked={chat.draftLocked}
              conflict={chat.conflict}
              onChange={chat.changeDraft}
              onSave={save}
              onDiscard={() => {
                const target = composer.current ?? heading.current;
                if (
                  active &&
                  target &&
                  !target.closest("[hidden]") &&
                  document.activeElement?.closest(".draft-controls")
                )
                  target.focus();
                chat.discardDraft();
              }}
            />
          )}
          {chat.invalidDraft && (
            <p role="alert">
              Check each activity and date. Only completed activities through
              today can be saved.
            </p>
          )}
          {chat.saveState === "saving" && <p role="status">Saving activity…</p>}
          {chat.saveState === "uncertain" && (
            <>
              <p role="alert">
                The save couldn’t be confirmed. Reloading clears this draft.
                Retry save to check the same request. Check Week for saved
                activities before reporting the activity again.
              </p>
              {viewWeek}
              <button type="button" onClick={save}>
                Retry save
              </button>
            </>
          )}
        </div>
      )}
      {consentVersion !== null && (
        <form
          className="coach-composer"
          key={consentVersion}
          onSubmit={(event) => {
            event.preventDefault();
            const input = composer.current;
            if (!input) return;
            const message = input.value.trim();
            if (!message) {
              setInvalidVersion(consentVersion);
              input.focus();
              return;
            }
            const turnId = chat.send(message);
            if (!turnId) return;
            focusTurn.current = turnId;
            event.currentTarget.reset();
            setInvalidVersion(undefined);
            setSuggestion(undefined);
          }}
        >
          <label>
            Message
            <textarea
              ref={composer}
              name="message"
              placeholder={
                !latestTurn
                  ? "I’d like help fitting a walk into my day."
                  : undefined
              }
              required
              readOnly={chat.busy}
              aria-invalid={invalid || undefined}
              aria-describedby={
                [
                  invalid && "chat-error",
                  pendingProposal && "proposal-warning",
                  chat.draft && "draft-warning",
                  draftChoice && draftChoiceId,
                ]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
              onInput={() => setInvalidVersion(undefined)}
            />
          </label>
          {invalid && (
            <p id="chat-error" role="alert">
              Enter a message before sending.
            </p>
          )}
          {draftChoice && (
            <div className="chat-starter-choice">
              <p id={draftChoiceId}>
                You already have a draft. Use the{" "}
                {draftChoice.turnId ? "original message" : "starter"} in its
                place?
              </p>
              <div className="chat-jumps">
                <button
                  ref={replaceDraftButton}
                  type="button"
                  aria-describedby={draftChoiceId}
                  onClick={() => {
                    if (!composer.current || chat.busy) return;
                    composer.current.value = draftChoice.message;
                    composer.current.focus();
                    setSuggestion(undefined);
                    setInvalidVersion(undefined);
                  }}
                >
                  {draftChoice.turnId ? "Use original message" : "Use starter"}
                </button>
                <button
                  type="button"
                  aria-describedby={draftChoiceId}
                  onClick={() => {
                    composer.current?.focus();
                    setSuggestion(undefined);
                  }}
                >
                  Keep draft
                </button>
              </div>
            </div>
          )}
          {pendingProposal && (
            <p id="proposal-warning" className="muted">
              A new request to change the record can close this proposal.
            </p>
          )}
          {!chat.draftTurnId && chat.countNotice && (
            <p role="alert">{chat.countNotice}</p>
          )}
          {chat.draft && (
            <p id="draft-warning" className="muted">
              A new activity report can replace this unsaved draft.
            </p>
          )}
          <div className="chat-jumps">
            <button type="submit" disabled={chat.busy}>
              Send
            </button>
            {!latestTurn && (
              <button
                type="button"
                aria-expanded={topicsOpen}
                onClick={() => setTopicsOpen(!topicsOpen)}
              >
                Choose a topic
              </button>
            )}
          </div>
          {!latestTurn && (
            <p className="coach-intro">
              Choosing a topic fills an editable draft.
            </p>
          )}
          {!latestTurn && topicsOpen && (
            <div className="coach-starters">
              {pillars.map((pillar) => (
                <button
                  type="button"
                  key={pillar}
                  onClick={() => offerMessage(starters[pillar])}
                >
                  {topicLabels[pillar]}
                </button>
              ))}
            </div>
          )}
        </form>
      )}
      {active && (
        <GoalFocus recordId={recordId} onManageGoals={onManageGoals} />
      )}
      <p className="muted coach-data-note">
        Reloading or closing this tab clears this chat. Saved activities and
        answers carry over to other devices.
      </p>
      {active && <KnowledgeLibrary />}
    </section>
  );
}

function ReplyShortcut({
  composer,
}: {
  composer: RefObject<HTMLTextAreaElement | null>;
}) {
  const [below, setBelow] = useState(false);
  // The following form attaches its ref after this sibling's layout effects.
  useEffect(() => {
    const input = composer.current;
    if (!input || typeof IntersectionObserver === "undefined") return;
    const update = () =>
      setBelow(input.getBoundingClientRect().top >= window.innerHeight);
    const observer = new IntersectionObserver(update);
    observer.observe(input);
    // A jump from above the viewport to below it can skip an intersection.
    window.addEventListener("scroll", update);
    update();
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", update);
    };
  }, [composer]);

  return (
    <div className="reply-toolbar" data-below={below}>
      <button type="button" onClick={() => composer.current?.focus()}>
        Write a reply
      </button>
    </div>
  );
}

function GoalFocus({
  recordId,
  onManageGoals,
}: Pick<Props, "recordId" | "onManageGoals">) {
  const state = useQuery(api.goals.list, { recordId });
  const focus = state?.goals.find((goal) => goal.id === state.focusId);
  return (
    <p>
      {state &&
        (focus
          ? `Current focus: ${focus.words} `
          : "Choose a goal to focus on. ")}
      {/* biome-ignore lint/a11y/useValidAnchor: Keep native navigation for modified clicks. */}
      <a
        href="#this-week/goals"
        onClick={(event) => {
          if (!onManageGoals || !isPlainClick(event)) return;
          event.preventDefault();
          onManageGoals();
        }}
      >
        Manage goals
      </a>
    </p>
  );
}

function ConversationBoundary({ renewed }: { renewed: boolean }) {
  return (
    <p className="conversation-boundary">
      {renewed
        ? "New conversation."
        : "Saved answers or rating settings changed."}{" "}
      Earlier messages stay visible here. Coach Jack starts with a fresh chat
      history.
    </p>
  );
}
