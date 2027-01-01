import { useMutation, usePaginatedQuery } from "convex/react";
import { ConvexError } from "convex/values";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { api } from "../convex/_generated/api";
import { weekBounds, type IsoWeek } from "../convex/domain/isoCalendar";
import type { RecordId } from "../convex/records";
import type { ReflectionView } from "../convex/reflections";
import { formatDate } from "./formatSchedule";

type Selection = {
  kind: "edit" | "remove";
  item: ReflectionView;
  position: number;
};

type Draft = { week: IsoWeek; item: ReflectionView; text: string };
type Drafts = Map<ReflectionView["id"], Draft>;
type Props = {
  recordId: RecordId;
  week: IsoWeek;
  active: boolean;
  onCoachDraft?: (message: string) => void;
};

const staleMessage =
  "This self-reflection changed. Open it again to review the latest text.";
const loadingPage = "Loading more self-reflections…";

export function WeekReflections(props: Props) {
  // The list resets when its week changes. Edits stay in this record's tab.
  const [drafts, setDrafts] = useState<Drafts>(() => new Map());
  return (
    <ReflectionList
      key={props.week}
      {...props}
      drafts={drafts}
      setDrafts={setDrafts}
    />
  );
}

function ReflectionList({
  recordId,
  week,
  active,
  onCoachDraft,
  drafts,
  setDrafts,
}: Props & {
  drafts: Drafts;
  setDrafts: Dispatch<SetStateAction<Drafts>>;
}) {
  const { results, status, loadMore } = usePaginatedQuery(
    api.reflections.listWeek,
    active ? { recordId, week } : "skip",
    { initialNumItems: 20 },
  );
  const correct = useMutation(api.reflections.correct);
  const remove = useMutation(api.reflections.remove);
  const headingId = useId();
  const formId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const cancelRemoval = useRef<HTMLButtonElement>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  const writePending = useRef(false);
  const openFocus = useRef(false);
  const returnFocus = useRef<HTMLElement>(null);
  const [pending, setPending] = useState(false);
  const [selection, setSelection] = useState<Selection>();
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const [pageNotice, setPageNotice] = useState("");
  const pageRequest = useRef<{
    button: HTMLButtonElement;
    before: Set<ReflectionView["id"]>;
    loading: boolean;
  }>(null);
  const current = results.find(({ id }) => id === selection?.item.id);
  const missing = !current && status === "Exhausted";
  const changed =
    !!current &&
    (!current.editable || current.version !== selection?.item.version);

  // Keep the focused action mounted until its write finishes or the stale
  // editor closes, even if a subscription reports a removal first.
  let rows = results;
  if (selection && !current && (pending || missing)) {
    rows = [...results];
    rows.splice(selection.position, 0, selection.item);
    rows.sort((a, b) => b.date.localeCompare(a.date));
  }

  useLayoutEffect(() => {
    if (openFocus.current) {
      openFocus.current = false;
      if (active && selection?.kind === "edit") editor.current?.focus();
      if (active && selection?.kind === "remove")
        cancelRemoval.current?.focus();
    }
    if (!selection && returnFocus.current) {
      const target = returnFocus.current;
      returnFocus.current = null;
      if (active) (target.isConnected ? target : heading.current)?.focus();
    }
  }, [active, selection]);

  useLayoutEffect(() => {
    if (!active || pending || !selection || (!changed && !missing)) return;
    const row = document.getElementById(`${headingId}-${selection.item.id}`);
    const closing = missing ? row : row?.querySelector(".week-reflection-form");
    if (row && closing?.contains(document.activeElement)) {
      returnFocus.current = missing
        ? heading.current
        : (document.getElementById(`${row.id}-${selection.kind}`) ??
          heading.current);
    }
    setSelection(undefined);
    setNotice({
      text: missing
        ? "This self-reflection is no longer available."
        : staleMessage,
      error: true,
    });
  }, [active, changed, headingId, missing, pending, selection]);

  useLayoutEffect(() => {
    const request = pageRequest.current;
    if (!request) return;
    if (!active) {
      pageRequest.current = null;
      setPageNotice("");
      return;
    }
    if (status === "LoadingMore") {
      request.loading = true;
      return;
    }
    if (status === "LoadingFirstPage") return;
    const firstAdded = results.find(({ id }) => !request.before.has(id));
    if (!request.loading && !firstAdded && status !== "Exhausted") return;
    if (status === "Exhausted" && document.activeElement === request.button) {
      const row = firstAdded
        ? document.getElementById(`${headingId}-${firstAdded.id}`)
        : heading.current;
      row?.focus();
    }
    pageRequest.current = null;
    setPageNotice(
      firstAdded
        ? "More self-reflections loaded."
        : "All self-reflections shown.",
    );
  }, [active, headingId, results, status]);

  function remember(item: ReflectionView, text?: string) {
    setDrafts((previous) => {
      const next = new Map(previous);
      if (text === undefined || text === item.text) next.delete(item.id);
      else next.set(item.id, { week, item, text });
      return next;
    });
  }

  function close(next: Selection, focus?: HTMLElement | null) {
    const row = document.getElementById(`${headingId}-${next.item.id}`);
    const closing = focus ? row : row?.querySelector(".week-reflection-form");
    if (row && closing?.contains(document.activeElement)) {
      returnFocus.current =
        focus ?? document.getElementById(`${row.id}-${next.kind}`);
    }
    setSelection(undefined);
  }

  function cancel(next: Selection) {
    if (writePending.current) return;
    if (next.kind === "edit") remember(next.item);
    setNotice(undefined);
    close(next);
  }

  function open(kind: Selection["kind"], item: ReflectionView) {
    if (writePending.current) return;
    const position = results.findIndex(({ id }) => id === item.id);
    if (position < 0) return;
    openFocus.current = true;
    setSelection({ kind, item, position });
    setNotice(undefined);
  }

  async function submit(next: Selection) {
    const submittedDraft = drafts.get(next.item.id);
    const text = submittedDraft?.text ?? next.item.text;
    if (
      writePending.current ||
      next !== selection ||
      !current ||
      changed ||
      (next.kind === "edit" && !text.trim())
    )
      return;
    writePending.current = true;
    setPending(true);
    setNotice(undefined);
    const args = {
      recordId,
      reflectionId: next.item.id,
      expectedVersion: next.item.version,
    };
    try {
      if (next.kind === "edit") await correct({ ...args, text });
      else await remove(args);
      setDrafts((previous) => {
        if (!submittedDraft || previous.get(next.item.id) !== submittedDraft)
          return previous;
        const remaining = new Map(previous);
        remaining.delete(next.item.id);
        return remaining;
      });
      setNotice({
        text:
          next.kind === "edit"
            ? "Self-reflection updated"
            : "Self-reflection removed",
        error: false,
      });
      close(next, next.kind === "remove" ? feedback.current : undefined);
    } catch (error) {
      const stale =
        error instanceof ConvexError &&
        (error.data === "STALE_REFLECTION" || error.data === "STALE_RECORD");
      setNotice({
        text: stale
          ? staleMessage
          : "Couldn’t save this change. Please try again.",
        error: true,
      });
      if (stale) close(next);
    } finally {
      writePending.current = false;
      setPending(false);
    }
  }

  function requestPage(button: HTMLButtonElement) {
    if (status !== "CanLoadMore" || pageRequest.current) return;
    pageRequest.current = {
      button,
      before: new Set(results.map(({ id }) => id)),
      loading: false,
    };
    setPageNotice(loadingPage);
    loadMore(20);
  }

  const groups = new Map<string, ReflectionView[]>();
  for (const row of rows) {
    const group = groups.get(row.date);
    if (group) group.push(row);
    else groups.set(row.date, [row]);
  }
  const visibleRows = new Set(rows.map(({ id }) => id));
  const unseenDrafts = [...drafts.values()].filter(
    ({ item, week: draftWeek }) =>
      draftWeek === week && !visibleRows.has(item.id),
  );

  return (
    <section className="week-section" aria-labelledby={headingId}>
      <h3 id={headingId} ref={heading} tabIndex={-1}>
        Self-reflections
      </h3>
      <p className="action-status" role="status" ref={feedback} tabIndex={-1}>
        {pending && "Saving self-reflection…"}
        {!pending && !notice?.error && notice?.text}
      </p>
      {notice?.error && !selection && <p role="alert">{notice.text}</p>}
      {status === "LoadingFirstPage" && (
        <p role="status">Loading self-reflections…</p>
      )}
      {status === "Exhausted" && rows.length === 0 && (
        <>
          <p className="muted">No self-reflections saved</p>
          {onCoachDraft && (
            <button
              type="button"
              onClick={() => {
                const { start, end } = weekBounds(week);
                onCoachDraft(
                  `Help me reflect on my week from ${start} through ${end}.`,
                );
              }}
            >
              Reflect with Coach
            </button>
          )}
        </>
      )}
      {[...groups].map(([date, group]) => {
        const dateLabel = formatDate(date);
        return (
          <div key={date} className="week-reflection-date">
            <h4>
              <time dateTime={date}>{dateLabel}</time>
            </h4>
            <ul className="record-list">
              {group.map((row, index) => {
                const selected =
                  selection?.item.id === row.id ? selection : undefined;
                const draft = drafts.get(row.id);
                const id = `${headingId}-${row.id}`;
                const actionContext = `self-reflection ${index + 1}, ${dateLabel}${row.activityLabel ? `, ${row.activityLabel}` : ""}`;
                const text = draft?.text ?? selected?.item.text ?? row.text;
                return (
                  <li key={row.id} id={id} tabIndex={-1}>
                    {row.activityLabel && (
                      <p className="muted">{row.activityLabel}</p>
                    )}
                    {selected?.kind !== "remove" && (
                      <p className="week-reflection-text">{row.text}</p>
                    )}
                    {draft && selected?.kind !== "edit" && (
                      <p className="muted">Unsaved edit</p>
                    )}
                    {row.editable && (
                      <div className="activity-actions">
                        <button
                          type="button"
                          id={`${id}-edit`}
                          aria-label={`Edit ${actionContext}`}
                          aria-expanded={selected?.kind === "edit"}
                          aria-disabled={pending || undefined}
                          onClick={() => open("edit", row)}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          id={`${id}-remove`}
                          aria-label={`Remove ${actionContext}`}
                          aria-expanded={selected?.kind === "remove"}
                          aria-disabled={pending || undefined}
                          onClick={() => open("remove", row)}
                        >
                          Remove
                        </button>
                      </div>
                    )}
                    {!row.editable && !selected && (
                      <p className="muted" role="status">
                        Saving self-reflection…
                      </p>
                    )}
                    {selected?.kind === "edit" && (
                      <form
                        className="week-reflection-form"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void submit(selected);
                        }}
                      >
                        {draft && draft.item.version !== row.version && (
                          <p id={`${formId}-conflict`}>
                            Your draft is below. Review the latest saved text
                            above before saving.
                          </p>
                        )}
                        <label htmlFor={formId}>Self-reflection</label>
                        <textarea
                          id={formId}
                          ref={editor}
                          value={text}
                          readOnly={pending}
                          aria-describedby={
                            draft && draft.item.version !== row.version
                              ? `${formId}-conflict`
                              : undefined
                          }
                          onChange={(event) =>
                            remember(selected.item, event.target.value)
                          }
                          required
                        />
                        {notice?.error && <p role="alert">{notice.text}</p>}
                        <div className="activity-actions">
                          <button
                            type="submit"
                            className="button-primary"
                            aria-disabled={pending || !text.trim() || undefined}
                          >
                            Save changes
                          </button>
                          <button
                            type="button"
                            aria-disabled={pending || undefined}
                            onClick={() => cancel(selected)}
                          >
                            {draft ? "Discard draft" : "Cancel"}
                          </button>
                        </div>
                      </form>
                    )}
                    {selected?.kind === "remove" && (
                      <fieldset className="week-reflection-form">
                        <legend>Remove this self-reflection?</legend>
                        <blockquote className="week-reflection-text">
                          {selected.item.text}
                        </blockquote>
                        {draft && (
                          <p>
                            Removing this self-reflection also discards its
                            unsaved edit.
                          </p>
                        )}
                        {notice?.error && <p role="alert">{notice.text}</p>}
                        <div className="activity-actions">
                          <button
                            type="button"
                            aria-disabled={pending || undefined}
                            onClick={() => void submit(selected)}
                          >
                            Remove self-reflection
                          </button>
                          <button
                            type="button"
                            ref={cancelRemoval}
                            aria-disabled={pending || undefined}
                            onClick={() => cancel(selected)}
                          >
                            Cancel
                          </button>
                        </div>
                      </fieldset>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
      {status === "Exhausted" &&
        unseenDrafts.map(({ item, text }) => (
          <div className="week-reflection-form" key={item.id}>
            <p>
              Unsaved edit for {formatDate(item.date)}. The saved
              self-reflection is no longer available.
            </p>
            <p className="week-reflection-text">{text}</p>
            <button
              type="button"
              onClick={() => {
                heading.current?.focus();
                remember(item);
              }}
            >
              Discard draft
            </button>
          </div>
        ))}
      {status === "CanLoadMore" && unseenDrafts.length > 0 && (
        <p className="muted">
          Show more self-reflections to find your unsaved edits.
        </p>
      )}
      <p className="action-status" role="status">
        {pageNotice}
      </p>
      {(status === "CanLoadMore" ||
        status === "LoadingMore" ||
        pageNotice === loadingPage) && (
        <button
          type="button"
          aria-disabled={status !== "CanLoadMore" || undefined}
          onClick={(event) => requestPage(event.currentTarget)}
        >
          Show more self-reflections
        </button>
      )}
    </section>
  );
}
