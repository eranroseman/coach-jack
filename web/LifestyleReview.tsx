import { useMutation, useQuery } from "convex/react";
import { useState, type FormEvent } from "react";
import { api } from "../convex/_generated/api";
import { pillars, pillarLabels, type Pillar } from "../convex/domain/actions";
import type { Rating, Sharing } from "../convex/lifestyleReviews";
import type { RecordId } from "../convex/records";
import { useLocalToday } from "./useLocalToday";

type Conversation = { conversationId?: string; consentVersion?: number | null };

function RatingEditor({
  conversationId,
  consentVersion,
  rating,
  recordId,
}: Conversation & {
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
  async function save(value: number | null | Sharing) {
    setPending(true);
    setError(false);
    try {
      const args = { id: rating.id, recordId, version: rating.version };
      if (typeof value === "number" || value === null)
        await edit({ ...args, value });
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
      <button type="button" disabled={pending} onClick={() => void save(null)}>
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
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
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
            <h3>Private review history</h3>
            <p>
              Discuss this now shares one saved rating in this tab’s current
              conversation. Remember this shares it in future chats too. You can
              withdraw permission and keep the rating. Corrections become
              private. Messages already sent cannot be recalled.
            </p>
            {!history.reviews.length && <p>No reviews saved yet.</p>}
            {history.reviews.map(({ date, ratings }) => (
              <section key={date}>
                <h4>{date}</h4>
                {pillars.map((pillar) => {
                  const rating = ratings.find((r) => r.pillar === pillar);
                  return rating ? (
                    <RatingEditor
                      conversationId={conversationId}
                      consentVersion={consentVersion}
                      key={`${rating.id}-${rating.version}`}
                      recordId={recordId}
                      rating={rating}
                    />
                  ) : (
                    <p key={pillar}>{pillarLabels[pillar]} — Unrated</p>
                  );
                })}
              </section>
            ))}
          </>
        ))}
    </section>
  );
}
