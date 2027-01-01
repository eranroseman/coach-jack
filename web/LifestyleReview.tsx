import { topicLabels } from "./formatSchedule";
import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { api } from "../convex/_generated/api";
import { pillars, type Pillar } from "../convex/domain/actions";
import type { Rating, Sharing } from "../convex/lifestyleReviews";
import type { RecordId } from "../convex/records";
import { useLocalToday } from "./useLocalToday";

import { useDeletionReview } from "./SavedFacts";

type ReviewDraft = {
  revision: number;
  values: Partial<Record<Pillar, string>>;
};
type Conversation = {
  active?: boolean;
  onOpenCoach?: () => void;
  conversationId?: string;
  consentVersion?: number | null;
};

function RatingEditor({
  active,
  onOpenCoach,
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
  const heading = useRef<HTMLHeadingElement>(null);
  const initiator = useRef<Element | null>(null);
  const [changedVersion, setChangedVersion] = useState<number>();
  const changed = changedVersion === rating.version;
  const [correctedVersion, setCorrectedVersion] = useState<number>();
  const edit = useMutation(api.lifestyleReviews.edit);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  // A reactive update can remove a sharing action before the mutation resolves.
  useLayoutEffect(() => {
    const button = initiator.current;
    if (!button) return;
    if (
      active &&
      !button.isConnected &&
      document.activeElement === document.body
    )
      heading.current?.focus();
    if (!active || !button.isConnected || document.activeElement !== button)
      initiator.current = null;
  });
  async function save(value: number | Sharing, button: HTMLElement | null) {
    if (pending) return;
    initiator.current = document.activeElement === button ? button : null;
    setPending(true);
    setError(false);
    try {
      const args = { id: rating.id, recordId, version: rating.version };
      if (typeof value === "number") {
        await edit({ ...args, value });
        if (value !== rating.value) setCorrectedVersion(rating.version + 1);
      } else await share({ ...args, sharing: value });
    } catch {
      initiator.current = null;
      setError(true);
    } finally {
      setPending(false);
    }
  }
  return (
    <form
      aria-label={`${topicLabels[rating.pillar]} rating`}
      onSubmit={(event) => {
        event.preventDefault();
        void save(
          Number(new FormData(event.currentTarget).get("rating")),
          event.currentTarget.querySelector(":focus"),
        );
      }}
    >
      <h5 ref={heading} tabIndex={-1}>
        {topicLabels[rating.pillar]} rating
      </h5>
      <label>
        {topicLabels[rating.pillar]}{" "}
        <input
          key={rating.version}
          readOnly={pending}
          required
          type="number"
          name="rating"
          min={1}
          max={10}
          onChange={(event) =>
            setChangedVersion(
              event.currentTarget.valueAsNumber !== rating.value
                ? rating.version
                : undefined,
            )
          }
          defaultValue={rating.value}
        />
      </label>
      <button type="submit" aria-disabled={pending}>
        Save correction
      </button>
      <button
        type="button"
        disabled={pending}
        onClick={(event) => onDelete(event.currentTarget)}
      >
        Delete rating
      </button>
      <p role="status">
        {sharing.kind === "private"
          ? correctedVersion === rating.version
            ? "Correction saved. Private"
            : "Private"
          : sharing.kind === "remember"
            ? "Shared with future chats."
            : here
              ? "Shared with this chat."
              : sharing.consentVersion === consentVersion
                ? "Shared in another chat only."
                : consentVersion == null
                  ? "Temporary sharing is paused."
                  : "Temporary sharing has ended."}
      </p>
      {here && onOpenCoach && (
        <button type="button" onClick={onOpenCoach}>
          Open Coach
        </button>
      )}
      {changed && <p>Save your correction before sharing the new rating.</p>}
      {conversationId && consentVersion != null && !here && (
        <button
          type="button"
          disabled={changed}
          aria-disabled={pending || changed}
          onClick={(event) =>
            void save(
              { kind: "now", conversationId, consentVersion },
              event.currentTarget,
            )
          }
        >
          Share with this chat
        </button>
      )}
      {sharing.kind !== "remember" && (
        <button
          type="button"
          disabled={changed}
          aria-disabled={pending || changed}
          onClick={(event) =>
            void save({ kind: "remember" }, event.currentTarget)
          }
        >
          Share with future chats
        </button>
      )}
      {sharing.kind !== "private" && (
        <button
          type="button"
          aria-disabled={pending}
          onClick={(event) =>
            void save({ kind: "private" }, event.currentTarget)
          }
        >
          Withdraw sharing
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
  active = true,
  openFromPrivacy = false,
  onOpenCoach,
  conversationId,
  consentVersion,
  recordId,
  timeZone = "UTC",
}: Conversation & {
  recordId: RecordId;
  timeZone?: string;
  openFromPrivacy?: boolean;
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
      `Deleted ${topicLabels[rating.pillar]} rating for ${date}.`,
  });
  const submit = useMutation(api.lifestyleReviews.submit);
  const [open, setOpen] = useState(openFromPrivacy);
  const [draft, setDraft] = useState<ReviewDraft>();
  const [settled, setSettled] = useState<{
    revision: number;
    notice: string;
  }>();
  const settledRevision = settled?.revision;
  const [error, setError] = useState<"failed" | "stale">();
  const [pending, setPending] = useState(false);
  const revision = history?.reviews.length;
  useLayoutEffect(() => {
    if (active && openFromPrivacy) setOpen(true);
  }, [active, openFromPrivacy]);
  useLayoutEffect(() => {
    if (
      active &&
      open &&
      history?.due &&
      revision !== undefined &&
      revision !== settledRevision &&
      !draft
    )
      setDraft({ revision, values: {} });
  }, [active, open, history?.due, revision, settledRevision, draft]);
  const stale = error === "stale" || draft?.revision !== revision;
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!history?.due || pending || !draft || stale) return;
    const values: Partial<Record<Pillar, number>> = {};
    for (const pillar of pillars) {
      const value = draft.values[pillar];
      if (value) values[pillar] = Number(value);
    }
    setPending(true);
    setError(undefined);
    try {
      await submit({ recordId, revision: draft.revision, values });
      setSettled({
        revision: draft.revision,
        notice: Object.keys(values).length
          ? "Private review saved."
          : "Review skipped.",
      });
      setDraft(undefined);
    } catch (failure) {
      setError(
        failure instanceof ConvexError && failure.data === "STALE_REVIEW"
          ? "stale"
          : "failed",
      );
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
      <p role="status">
        {!open && review.failed
          ? "Couldn’t confirm deletion. Open the review to try again."
          : review.notice}
      </p>
      {open &&
        (!history ? (
          <p>Loading review…</p>
        ) : (
          <>
            <p role="status">
              {pending ? "Saving review…" : !draft && settled?.notice}
            </p>
            {draft && stale && !pending && (
              <section aria-label="Unsaved review">
                <h4>Unsaved review</h4>
                <p role="status">
                  A review was saved elsewhere. Compare your draft with the
                  saved ratings below.
                </p>
                {pillars.map((pillar) => (
                  <p key={pillar}>
                    {topicLabels[pillar]} — {draft.values[pillar] || "Unrated"}
                  </p>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    setSettled({
                      revision: draft.revision,
                      notice: "Draft discarded.",
                    });
                    setError(undefined);
                    setDraft(undefined);
                    historyHeading.current?.focus();
                  }}
                >
                  Discard draft
                </button>
              </section>
            )}
            {draft && !stale && history.due && (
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
                      {topicLabels[pillar]}{" "}
                      <input
                        type="number"
                        min={1}
                        max={10}
                        name={pillar}
                        value={draft.values[pillar] ?? ""}
                        onChange={(event) =>
                          setDraft({
                            ...draft,
                            values: {
                              ...draft.values,
                              [pillar]: event.currentTarget.value,
                            },
                          })
                        }
                      />
                    </label>
                  ))}
                  <button type="submit">Save private review</button>
                </fieldset>
              </form>
            )}
            {error === "failed" && !stale && (
              <p role="alert">
                Couldn’t save the review. Check your history and try again.
              </p>
            )}
            <h3 ref={historyHeading} tabIndex={-1}>
              Private review history
            </h3>
            <p>
              Ratings start private. If you share with this chat, Coach can use
              the rating in a later message in this tab. Future sharing lasts
              until you withdraw it. Both require chat permission before use.
              Sharing sends no message. Corrections become private. Messages
              already sent cannot be recalled.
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
                      key={rating.id}
                      active={active}
                      onOpenCoach={onOpenCoach}
                      recordId={recordId}
                      onDelete={(button) =>
                        review.open({ date, rating }, button)
                      }
                      rating={rating}
                    />
                  ) : (
                    <p key={pillar}>{topicLabels[pillar]} — Unrated</p>
                  );
                })}
                {review.item?.date === date &&
                  review.panel(
                    "Review rating deletion",
                    `Delete ${topicLabels[review.item.rating.pillar]} rating`,
                    <>
                      <p>
                        {topicLabels[review.item.rating.pillar]}:{" "}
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
    </section>
  );
}
