import { useMutation, useQuery } from "convex/react";
import { useState, type FormEvent } from "react";
import { api } from "../convex/_generated/api";
import { pillars, pillarLabels, type Pillar } from "../convex/domain/actions";
import type { Rating } from "../convex/lifestyleReviews";
import type { RecordId } from "../convex/records";
import { useLocalToday } from "./useLocalToday";

function RatingEditor({
  rating,
  recordId,
}: {
  rating: Rating;
  recordId: RecordId;
}) {
  const edit = useMutation(api.lifestyleReviews.edit);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  async function save(value: number | null) {
    setPending(true);
    setError(false);
    try {
      await edit({ id: rating.id, recordId, version: rating.version, value });
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }
  return (
    <form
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
          defaultValue={rating.value}
        />
      </label>
      <button type="submit" disabled={pending}>
        Save correction
      </button>
      <button type="button" disabled={pending} onClick={() => void save(null)}>
        Delete rating
      </button>
      {error && (
        <p role="alert">
          Couldn’t update this rating. Review the current value and try again.
        </p>
      )}
    </form>
  );
}

export function LifestyleReview({
  recordId,
  timeZone = "UTC",
}: {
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
            {!history.reviews.length && <p>No reviews saved yet.</p>}
            {history.reviews.map(({ date, ratings }) => (
              <section key={date}>
                <h4>{date}</h4>
                {pillars.map((pillar) => {
                  const rating = ratings.find((r) => r.pillar === pillar);
                  return rating ? (
                    <RatingEditor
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
