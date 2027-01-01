import { useMutation, useQuery } from "convex/react";
import { useRef, useState, type FormEvent } from "react";
import { api } from "../convex/_generated/api";
import { pillars, pillarLabels, type Pillar } from "../convex/domain/actions";
import type { Rating, Sharing } from "../convex/lifestyleReviews";
import type { RecordId } from "../convex/records";
import { useLocalToday } from "./useLocalToday";

import { useDeletionReview } from "./SavedFacts";

type Conversation = { conversationId?: string; consentVersion?: number | null };

function RatingEditor({
  conversationId,
  consentVersion,
  rating,
  onDelete,
  recordId,
}: Conversation & {
  onDelete: (button: HTMLButtonElement) => void;
  rating: Rating;
  recordId: RecordId;
}) {
  const share = useMutation(api.lifestyleReviews.share);
  const { sharing } = rating;
  const here =
    sharing.kind === "now" &&
    sharing.consentVersion === consentVersion &&
    sharing.conversationId === conversationId;
  const [changed, setChanged] = useState(false);
  const edit = useMutation(api.lifestyleReviews.edit);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  async function save(value: number | Sharing) {
    setPending(true);
    setError(false);
    try {
      const args = { id: rating.id, recordId, version: rating.version };
      if (typeof value === "number") await edit({ ...args, value });
      else await share({ ...args, sharing: value });
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }
  return (
    <form
      aria-label={`${pillarLabels[rating.pillar]} rating`}
      onSubmit={(event) => {
        event.preventDefault();
        void save(Number(new FormData(event.currentTarget).get("rating")));
      }}
    >
      <label>
        {pillarLabels[rating.pillar]}{" "}
        <input
          required
          type="number"
          name="rating"
          min={1}
          max={10}
          onChange={(event) =>
            setChanged(event.currentTarget.valueAsNumber !== rating.value)
          }
          defaultValue={rating.value}
        />
      </label>
      <button type="submit" disabled={pending}>
        Save correction
      </button>
      <button
        type="button"
        disabled={pending}
        onClick={(event) => onDelete(event.currentTarget)}
      >
        Delete rating
      </button>
      <p>
        {sharing.kind === "private"
          ? "Private"
          : sharing.kind === "remember"
            ? "Shared with Jack until you withdraw permission."
            : here
              ? "Shared in this conversation only."
              : sharing.consentVersion === consentVersion
                ? "Shared in another conversation only."
                : consentVersion == null
                  ? "Temporary sharing is paused."
                  : "Temporary sharing has ended."}
      </p>
      {changed && <p>Save your correction before sharing the new rating.</p>}
      {conversationId && consentVersion != null && !here && (
        <button
          type="button"
          disabled={pending || changed}
          onClick={() =>
            void save({ kind: "now", conversationId, consentVersion })
          }
        >
          Discuss this now
        </button>
      )}
      {sharing.kind !== "remember" && (
        <button
          type="button"
          disabled={pending || changed}
          onClick={() => void save({ kind: "remember" })}
        >
          Remember this
        </button>
      )}
      {sharing.kind !== "private" && (
        <button
          type="button"
          disabled={pending}
          onClick={() => void save({ kind: "private" })}
        >
          Withdraw permission
        </button>
      )}
      {error && (
        <p role="alert">
          Couldn’t update this rating. Review the current value and try again.
        </p>
      )}
    </form>
  );
}

export function LifestyleReview({
  conversationId,
  consentVersion,
  recordId,
  timeZone = "UTC",
}: Conversation & {
  recordId: RecordId;
  timeZone?: string;
}) {
  const asOf = useLocalToday(timeZone);
  const history = useQuery(api.lifestyleReviews.history, { recordId, asOf });
  const headings = useRef(new Map<string, HTMLHeadingElement>());
  const historyHeading = useRef<HTMLHeadingElement>(null);
  const edit = useMutation(api.lifestyleReviews.edit);
  const review = useDeletionReview<{ date: string; rating: Rating }>({
    isCurrent: ({ date, rating }) =>
      !!history?.reviews
        .find((day) => day.date === date)
        ?.ratings.some(
          (entry) => entry.id === rating.id && entry.version === rating.version,
        ),
    remove: ({ rating }) =>
      edit({ recordId, id: rating.id, version: rating.version, value: null }),
    focusHeading: ({ date }) =>
      (headings.current.get(date) ?? historyHeading.current)?.focus(),
    staleCode: "STALE_RATING",
    deletedMessage: ({ date, rating }) =>
      `Deleted ${pillarLabels[rating.pillar]} rating for ${date}.`,
  });
  const submit = useMutation(api.lifestyleReviews.submit);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(false);
  const [pending, setPending] = useState(false);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!history || pending) return;
    const data = new FormData(event.currentTarget);
    const values: Partial<Record<Pillar, number>> = {};
    for (const pillar of pillars) {
      const value = data.get(pillar);
      if (typeof value === "string" && value !== "")
        values[pillar] = Number(value);
    }
    setPending(true);
    setError(false);
    try {
      await submit({ recordId, revision: history.reviews.length, values });
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }
  return (
    <section aria-label="Private lifestyle review">
      <button
        type="button"
        aria-expanded={open}
        onClick={(event) => {
          if (open) event.currentTarget.focus();
          setOpen(!open);
        }}
      >
        {open
          ? "Close private lifestyle review"
          : "Open private lifestyle review"}
      </button>
      {history?.due && (
        <p>Your optional four-week lifestyle review is available.</p>
      )}
      {open &&
        (!history ? (
          <p>Loading review…</p>
        ) : (
          <>
            {history.due && (
              <form onSubmit={save}>
                <fieldset disabled={pending}>
                  <legend>
                    How satisfied are you with each part of your lifestyle?
                  </legend>
                  <p>
                    Choose a number from 1 to 10 or leave any rating blank.
                    Saving all six blank skips this review.
                  </p>
                  {pillars.map((pillar) => (
                    <label key={pillar}>
                      {pillarLabels[pillar]}{" "}
                      <input type="number" min={1} max={10} name={pillar} />
                    </label>
                  ))}
                  <button type="submit">Save private review</button>
                </fieldset>
              </form>
            )}
            {error && (
              <p role="alert">
                Couldn’t save the review. Check your history and try again.
              </p>
            )}
            <h3 ref={historyHeading} tabIndex={-1}>
              Private review history
            </h3>
            <p>
              Discuss this now shares one saved rating in this tab’s current
              conversation. Remember this shares it in future chats too. You can
              withdraw permission and keep the rating. Corrections become
              private. Messages already sent cannot be recalled.
            </p>
            {!history.reviews.length && <p>No reviews saved yet.</p>}
            {history.reviews.map(({ date, ratings }) => (
              <section key={date}>
                <h4
                  tabIndex={-1}
                  ref={(node) => {
                    if (node) headings.current.set(date, node);
                    else headings.current.delete(date);
                  }}
                >
                  {date}
                </h4>
                {pillars.map((pillar) => {
                  const rating = ratings.find((r) => r.pillar === pillar);
                  return rating ? (
                    <RatingEditor
                      conversationId={conversationId}
                      consentVersion={consentVersion}
                      key={`${rating.id}-${rating.version}`}
                      recordId={recordId}
                      onDelete={(button) =>
                        review.open({ date, rating }, button)
                      }
                      rating={rating}
                    />
                  ) : (
                    <p key={pillar}>{pillarLabels[pillar]} — Unrated</p>
                  );
                })}
                {review.item?.date === date &&
                  review.panel(
                    "Review rating deletion",
                    `Delete ${pillarLabels[review.item.rating.pillar]} rating`,
                    <>
                      <p>
                        {pillarLabels[review.item.rating.pillar]}:{" "}
                        {review.item.rating.value} out of 10 on {date}.
                      </p>
                      <p>
                        Deleting this rating removes it from your record and
                        ends sharing with Jack. Even for a private rating,
                        deleting it starts fresh chat context. Messages already
                        sent can’t be recalled.
                      </p>
                    </>,
                  )}
              </section>
            ))}
          </>
        ))}
      <p role="status">
        {!open && review.failed
          ? "Couldn’t confirm deletion. Open the review to try again."
          : review.notice}
      </p>
    </section>
  );
}
