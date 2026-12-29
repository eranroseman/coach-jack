import {
  lazy,
  Suspense,
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { RecordId } from "../convex/records";
import { useConversation } from "./useConversation";
import "./Coach.css";

const ProposalCard = lazy(() =>
  import("./ProposalCard").then(({ ProposalCard }) => ({
    default: ProposalCard,
  })),
);

const starters = [
  { label: "Plan my week", message: "Can we make a plan for this week?" },
  {
    label: "Talk through a setback",
    message: "Can you help me get moving after a setback?",
  },
];

type Props = {
  recordId: RecordId;
  consentVersion: number | null;
  onLogActivity?: (button: HTMLButtonElement) => void;
  draftStarter?: { message: string };
  focusRequest?: object;
};

export function Coach(props: Props) {
  return <Conversation key={props.recordId} {...props} />;
}

function Conversation({
  recordId,
  consentVersion,
  onLogActivity,
  draftStarter,
  focusRequest,
}: Props) {
  const chat = useConversation(recordId, consentVersion);
  const latestTurn = chat.transcript.at(-1);
  const heading = useRef<HTMLHeadingElement>(null);
  const handledFocus = useRef<Props["focusRequest"]>(undefined);
  const latestResponse = useRef<HTMLElement>(null);
  const focusTurn = useRef<string | undefined>(undefined);
  const composer = useRef<HTMLTextAreaElement>(null);
  const proposalPosition = useRef<HTMLDivElement>(null);
  const usedStarter = useRef<Props["draftStarter"]>(undefined);
  const useStarterButton = useRef<HTMLButtonElement>(null);
  const draftChoiceId = useId();
  const [invalidVersion, setInvalidVersion] = useState<number>();
  const [suggestion, setSuggestion] = useState<{
    message: string;
    consentVersion: number;
  }>();
  const [decidedProposal, setDecidedProposal] = useState<string>();
  const starterChoice =
    suggestion?.consentVersion === consentVersion ? suggestion : undefined;

  const offerStarter = useCallback(
    (message: string) => {
      const input = composer.current;
      if (!input || chat.busy || consentVersion === null) return;
      if (input.value.trim() && input.value !== message) {
        setSuggestion({ message, consentVersion });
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
    if (!composer.current || chat.busy || !draftStarter) return;
    if (usedStarter.current === draftStarter) return;
    usedStarter.current = draftStarter;
    offerStarter(draftStarter.message);
  }, [chat.busy, draftStarter, offerStarter]);

  useLayoutEffect(() => {
    const button = useStarterButton.current;
    if (starterChoice && button && !button.closest("[hidden]")) button.focus();
  }, [starterChoice]);

  useLayoutEffect(() => {
    if (!latestTurn || focusTurn.current !== latestTurn.id) return;
    focusTurn.current = undefined;
    const response = latestResponse.current;
    if (response && !response.closest("[hidden]")) response.focus();
  }, [latestTurn]);

  if (chat.revoked)
    return <p role="alert">This coaching record is no longer available.</p>;

  const receiptsByTurn = new Map<string, typeof chat.receipts>();
  for (const receipt of chat.receipts) {
    const receipts = receiptsByTurn.get(receipt.turnId) ?? [];
    receipts.push(receipt);
    receiptsByTurn.set(receipt.turnId, receipts);
  }
  const pendingProposal =
    chat.proposal?.state === "pending" && chat.proposal.id !== decidedProposal;
  const invalid = invalidVersion === consentVersion;
  const waitingForReply =
    latestTurn &&
    latestTurn.reply === undefined &&
    !chat.recovered &&
    !chat.interrupted &&
    !chat.retry;
  const status = chat.resume
    ? "Waiting paused. Your message can still finish processing and save changes."
    : waitingForReply
      ? "Waiting for Coach Jack’s reply…"
      : "";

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
      {!latestTurn && consentVersion !== null && (
        <p className="coach-intro">
          Tell me how you’d like to be more active or what’s getting in the way.
        </p>
      )}
      <p className="muted coach-data-note">
        Reloading or closing this tab clears this chat. Saved activities and
        coaching facts carry over to other devices.
      </p>
      <div className="conversation" role="log" aria-label="Conversation">
        {chat.transcript.map((entry, index) => {
          const previous = chat.transcript[index - 1];
          const latest = entry.id === latestTurn?.id;
          return (
            <div className="chat-turn" key={entry.id}>
              {previous && previous.consentVersion !== entry.consentVersion && (
                <ConversationBoundary />
              )}
              <p className="message" data-author="user">
                <strong>You</strong>
                {entry.message}
              </p>
              <article
                className="chat-response"
                ref={latest ? latestResponse : undefined}
                tabIndex={latest ? -1 : undefined}
                aria-label={
                  latest ? "Coach Jack’s reply and status" : undefined
                }
              >
                {entry.reply !== undefined && (
                  <p className="message" data-author="assistant">
                    <strong>Coach Jack</strong>
                    {entry.reply}
                  </p>
                )}
                {receiptsByTurn.get(entry.id)?.map(({ activityId, status }) => (
                  <p className="chat-receipt" key={activityId}>
                    {status === "saved"
                      ? "Activity saved."
                      : "Activity removed."}
                  </p>
                ))}
                {latest && (
                  <>
                    {status && (
                      <p role="status" className="chat-status">
                        {status}
                      </p>
                    )}
                    {chat.recovered && (
                      <p role="status">
                        The original reply was lost. Check the saved results
                        here or in Week.
                      </p>
                    )}
                    {chat.interrupted && (
                      <p role="status">
                        Chat settings changed. Your previous message won’t be
                        sent again.
                      </p>
                    )}
                    {chat.retry && (
                      <div className="chat-recovery">
                        <p role="alert">
                          No reply received. Retry to check the same request.
                        </p>
                        <button type="button" onClick={chat.retry}>
                          Retry
                        </button>
                      </div>
                    )}
                    {(chat.stop || chat.resume) && (
                      <button type="button" onClick={chat.stop ?? chat.resume}>
                        {chat.stop ? "Stop waiting" : "Resume waiting"}
                      </button>
                    )}
                  </>
                )}
              </article>
              {latest && (entry.reply || chat.proposal) && (
                <div className="chat-jumps">
                  {chat.proposal && (
                    <button
                      type="button"
                      onClick={() => proposalPosition.current?.focus()}
                    >
                      {pendingProposal ? "Review proposal" : "See proposal"}
                    </button>
                  )}
                  {consentVersion !== null && (
                    <button
                      type="button"
                      onClick={() => composer.current?.focus()}
                    >
                      Write a reply
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {latestTurn &&
          consentVersion !== null &&
          latestTurn.consentVersion !== consentVersion && (
            <ConversationBoundary />
          )}
      </div>
      {chat.proposal && (
        <div ref={proposalPosition} tabIndex={-1} className="chat-proposal">
          <Suspense fallback={<p role="status">Loading proposal…</p>}>
            <ProposalCard
              recordId={recordId}
              proposal={chat.proposal}
              onDecision={setDecidedProposal}
            />
          </Suspense>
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
          {!latestTurn && (
            <div className="coach-starters">
              {starters.map(({ label, message }) => (
                <button
                  type="button"
                  key={label}
                  onClick={() => offerStarter(message)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          <label>
            Message
            <textarea
              ref={composer}
              name="message"
              required
              readOnly={chat.busy}
              aria-invalid={invalid || undefined}
              aria-describedby={
                [
                  invalid && "chat-error",
                  pendingProposal && "proposal-warning",
                  starterChoice && draftChoiceId,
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
          {starterChoice && (
            <div className="chat-starter-choice">
              <p id={draftChoiceId}>
                You already have a draft. Use the starter in its place?
              </p>
              <div className="chat-jumps">
                <button
                  ref={useStarterButton}
                  type="button"
                  aria-describedby={draftChoiceId}
                  onClick={() => {
                    if (!composer.current) return;
                    composer.current.value = starterChoice.message;
                    composer.current.focus();
                    setSuggestion(undefined);
                    setInvalidVersion(undefined);
                  }}
                >
                  Use starter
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
              Sending another message closes this pending proposal.
            </p>
          )}
          <button type="submit" disabled={chat.busy}>
            Send
          </button>
        </form>
      )}
    </section>
  );
}

function ConversationBoundary() {
  return (
    <p className="conversation-boundary">
      New conversation. Earlier messages stay visible here. Coach Jack starts
      with a fresh chat history.
    </p>
  );
}
