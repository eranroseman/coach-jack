import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../convex/_generated/api";
import type { Fact } from "../convex/coachingFacts";
import type { RecordId } from "../convex/records";

// The list owns the review because a successful deletion unmounts its row.
export function useDeletionReview<T>(options: {
  isCurrent: (item: T) => boolean;
  remove: (item: T) => Promise<unknown>;
  focusHeading: (item: T) => void;
  staleCode: string;
  deletedMessage: (item: T) => string;
}) {
  const [item, setItem] = useState<T>();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState("");
  const opener = useRef<HTMLButtonElement | null>(null);
  const reviewFocus = useRef<Element | null>(null);
  function ownsFocus() {
    const from = reviewFocus.current;
    return (
      from !== null &&
      (document.activeElement === from ||
        (!from.isConnected && document.activeElement === document.body))
    );
  }
  const current = item === undefined || options.isCurrent(item);

  function close(reviewed: T, restoreFocus: boolean) {
    setItem(undefined);
    setFailed(false);
    if (!restoreFocus) return;
    if (opener.current?.isConnected) opener.current.focus();
    else options.focusHeading(reviewed);
  }
  function invalidate(reviewed: T) {
    close(reviewed, ownsFocus());
    setNotice(
      "This entry changed. Review the latest entry before deleting it.",
    );
  }
  useEffect(() => {
    if (item !== undefined && !current && !pending) invalidate(item);
  });

  async function confirm() {
    if (item === undefined || !current || pending) return;
    setPending(true);
    setFailed(false);
    try {
      await options.remove(item);
      setItem(undefined);
      setNotice(options.deletedMessage(item));
      if (ownsFocus()) options.focusHeading(item);
    } catch (failure) {
      if (failure instanceof ConvexError && failure.data === options.staleCode)
        invalidate(item);
      else setFailed(true);
    } finally {
      setPending(false);
    }
  }
  return {
    item,
    notice,
    failed,
    open(reviewed: T, button: HTMLButtonElement) {
      if (pending) return;
      opener.current = button;
      setFailed(false);
      setNotice("");
      setItem(reviewed);
    },
    panel(name: string, action: string, description: ReactNode) {
      return (
        item !== undefined &&
        (current || pending) && (
          <fieldset
            key={action}
            aria-label={name}
            onFocus={(event) => {
              reviewFocus.current = event.target;
            }}
          >
            <legend>{name}</legend>
            {description}
            <button
              type="button"
              ref={focusReviewCancel}
              aria-disabled={pending}
              onClick={() => {
                if (!pending) close(item, true);
              }}
            >
              Cancel
            </button>
            <button
              aria-disabled={pending}
              type="button"
              onClick={() => void confirm()}
            >
              {action}
            </button>
            {failed && (
              <p role="alert">
                Couldn’t confirm deletion. Check the entry and try again.
              </p>
            )}
          </fieldset>
        )
      );
    },
  };
}

function focusReviewCancel(button: HTMLButtonElement | null) {
  button?.focus();
}

export function SavedFacts({ recordId }: { recordId: RecordId }) {
  const facts = useQuery(api.coachingFacts.list, { recordId });
  const heading = useRef<HTMLHeadingElement>(null);
  const edit = useMutation(api.coachingFacts.edit);
  const review = useDeletionReview<Pick<Fact, "topic" | "words" | "version">>({
    isCurrent: (item) =>
      !!facts?.some(
        (fact) => fact.topic === item.topic && fact.version === item.version,
      ),
    remove: (item) =>
      edit({ recordId, topic: item.topic, version: item.version, words: null }),
    focusHeading: () => heading.current?.focus(),
    staleCode: "STALE_FACT",
    deletedMessage: (item) =>
      `Deleted saved answer about ${item.topic.replaceAll("_", " ")}.`,
  });
  const label = review.item?.topic.replaceAll("_", " ");
  return (
    <section aria-label="Saved answers">
      <h3 ref={heading} tabIndex={-1}>
        Saved answers
      </h3>
      <p>
        Jack can use these answers in future conversations. Changing an answer
        starts fresh chat context. Messages already sent can’t be recalled.
      </p>
      {!facts ? (
        <p>Loading saved answers…</p>
      ) : facts.length === 0 ? (
        <p>No saved answers.</p>
      ) : (
        facts.map((fact) => (
          <FactEditor
            key={fact.topic}
            recordId={recordId}
            fact={fact}
            onDelete={(button) => review.open(fact, button)}
          />
        ))
      )}
      {review.item &&
        review.panel(
          "Review saved answer deletion",
          `Delete saved answer about ${label}`,
          <>
            <p>
              {label}: {review.item.words}
            </p>
            <p>
              Deleting this answer removes it from your record and starts fresh
              chat context. Jack can no longer use the saved answer in future
              conversations. Messages already sent can’t be recalled.
            </p>
          </>,
        )}
      <p role="status">{review.notice}</p>
    </section>
  );
}

function FactEditor({
  recordId,
  fact,
  onDelete,
}: {
  recordId: RecordId;
  fact: Fact;
  onDelete: (button: HTMLButtonElement) => void;
}) {
  const edit = useMutation(api.coachingFacts.edit);
  const [draft, setDraft] = useState<Fact>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const label = fact.topic.replaceAll("_", " ");
  const stale = draft && draft.version !== fact.version;
  async function save(words: string) {
    if (pending || stale) return;
    setPending(true);
    setError(false);
    try {
      await edit({ recordId, topic: fact.topic, version: fact.version, words });
      setDraft(undefined);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }
  return (
    <fieldset disabled={pending}>
      <legend>{label}</legend>
      {draft ? (
        <>
          <textarea
            aria-label={label}
            value={draft.words}
            onChange={(event) =>
              setDraft({ ...draft, words: event.currentTarget.value })
            }
          />
          {stale && (
            <p role="alert">
              Saved answers changed. Cancel to see the latest answer.
            </p>
          )}
          <button
            type="button"
            disabled={!!stale || !draft.words.trim()}
            onClick={() => void save(draft.words)}
          >
            Save changes
          </button>
          <button type="button" onClick={() => setDraft(undefined)}>
            Cancel
          </button>
        </>
      ) : (
        <>
          <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
            {fact.words}
          </p>
          <button type="button" onClick={() => setDraft(fact)}>
            Edit {label}
          </button>
          <button
            type="button"
            onClick={(event) => onDelete(event.currentTarget)}
          >
            Delete {label}
          </button>
        </>
      )}
      {error && (
        <p role="alert">
          Couldn’t confirm the change. Check the saved answer and try again.
        </p>
      )}
    </fieldset>
  );
}
