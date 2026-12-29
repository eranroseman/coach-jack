import type { RecordId } from "../convex/records";
import { ProposalCard } from "./ProposalCard";
import { useConversation } from "./useConversation";

type Props = { recordId: RecordId; consentVersion: number | null };

export function Coach(props: Props) {
  return <Conversation key={props.recordId} {...props} />;
}

function Conversation({ recordId, consentVersion }: Props) {
  const chat = useConversation(recordId, consentVersion);
  if (chat.revoked)
    return <p role="alert">This coaching record is no longer available.</p>;

  return (
    <section id="coach" className="panel" aria-labelledby="coach-heading">
      <h2 id="coach-heading">Talk to Coach Jack</h2>
      <p className="muted">
        Chat stays in this tab. Saved activities and coaching facts carry over
        to other devices.
      </p>
      <div className="conversation" role="log">
        {chat.messages.map((message, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: Messages are append-only for this conversation and have no unique IDs.
          <p className="message" data-author={message.role} key={index}>
            <strong>{message.role === "user" ? "You" : "Coach Jack"}</strong>{" "}
            {message.content}
          </p>
        ))}
        {chat.receipts.map(({ activityId, status }) => (
          <p className="chat-receipt" key={activityId}>
            {status === "saved" ? "Activity saved." : "Activity removed."}
          </p>
        ))}
      </div>
      {chat.recovered && (
        <p role="status">
          The original reply was lost. Check the saved results here or in This
          week.
        </p>
      )}
      {chat.interrupted && (
        <p role="status">
          Chat settings changed. Your previous message won’t be sent again.
        </p>
      )}
      {chat.proposal && (
        <ProposalCard recordId={recordId} proposal={chat.proposal} />
      )}
      {chat.retry && (
        <>
          <p role="alert">
            No reply received. Retry to check the same request.
          </p>
          <button type="button" onClick={chat.retry}>
            Retry
          </button>
        </>
      )}
      {chat.stop && (
        <button type="button" onClick={chat.stop}>
          Stop waiting
        </button>
      )}
      {chat.resume && (
        <button type="button" onClick={chat.resume}>
          Resume waiting
        </button>
      )}
      {consentVersion !== null && (
        <form
          key={consentVersion}
          onSubmit={(event) => {
            event.preventDefault();
            if (chat.busy) return;
            const form = event.currentTarget;
            chat.send(String(new FormData(form).get("message") ?? ""));
            form.reset();
          }}
        >
          <label>
            Message
            <textarea name="message" required disabled={chat.busy} />
          </label>
          <button type="submit" disabled={chat.busy}>
            {chat.busy ? "Waiting for reply…" : "Send"}
          </button>
        </form>
      )}
    </section>
  );
}
