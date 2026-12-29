import { useMutation, usePaginatedQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { useEffect, useId, useRef, useState } from "react";
import { api } from "../convex/_generated/api";
import type { IsoWeek } from "../convex/domain/calendar";
import type { RecordId } from "../convex/records";
import type { ReflectionView } from "../convex/reflections";
import { formatDate } from "./formatSchedule";

type Selection = {
  kind: "edit" | "remove";
  item: ReflectionView;
  opener: HTMLButtonElement;
};

const staleMessage =
  "This self-reflection changed. Open it again to review the latest text.";

export function WeekReflections({
  recordId,
  week,
  active,
}: {
  recordId: RecordId;
  week: IsoWeek;
  active: boolean;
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
  const writePending = useRef(false);
  const returnFocus = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState(false);
  const [selection, setSelection] = useState<Selection>();
  const [text, setText] = useState("");
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const current = results.find(({ id }) => id === selection?.item.id);
  const visibleSelection =
    active && current?.editable && current.version === selection?.item.version
      ? selection
      : undefined;

  useEffect(() => {
    if (visibleSelection?.kind === "edit") editor.current?.focus();
    if (visibleSelection?.kind === "remove") cancelRemoval.current?.focus();
    if (!selection && returnFocus.current) {
      const opener = returnFocus.current;
      returnFocus.current = null;
      if (!active) return;
      if (opener.isConnected) opener.focus();
      else heading.current?.focus();
    }
  }, [active, selection, visibleSelection]);

  useEffect(() => {
    if (
      !selection ||
      visibleSelection ||
      pending ||
      !active ||
      status === "LoadingFirstPage"
    )
      return;
    if (document.activeElement === document.body)
      returnFocus.current = selection.opener;
    setSelection(undefined);
    setNotice({ text: staleMessage, error: true });
  }, [active, pending, selection, status, visibleSelection]);

  function close(next: Selection) {
    returnFocus.current = next.opener;
    setSelection(undefined);
  }

  function open(
    kind: Selection["kind"],
    item: ReflectionView,
    opener: HTMLButtonElement,
  ) {
    if (writePending.current) return;
    setNotice(undefined);
    setText(item.text);
    setSelection({ kind, item, opener });
  }

  async function submit(next: Selection) {
    if (writePending.current || next !== visibleSelection) return;
    writePending.current = true;
    setPending(true);
    setNotice(undefined);
    const args = {
      recordId,
      reflectionId: next.item.id,
      expectedVersion: next.item.version,
    };
    let finished = false;
    try {
      if (next.kind === "edit") await correct({ ...args, text });
      else await remove(args);
      finished = true;
      setNotice({
        text:
          next.kind === "edit"
            ? "Self-reflection updated"
            : "Self-reflection removed",
        error: false,
      });
    } catch (error) {
      const stale =
        error instanceof ConvexError &&
        (error.data === "STALE_REFLECTION" || error.data === "STALE_RECORD");
      finished = stale;
      setNotice({
        text: stale
          ? staleMessage
          : "Couldn’t save this change. Please try again.",
        error: true,
      });
    } finally {
      writePending.current = false;
      setPending(false);
      if (finished) close(next);
    }
  }

  const groups = new Map<string, ReflectionView[]>();
  for (const row of results) {
    const group = groups.get(row.date);
    if (group) group.push(row);
    else groups.set(row.date, [row]);
  }

  return (
    <section className="week-section" aria-labelledby={headingId}>
      <h3 id={headingId} ref={heading} tabIndex={-1}>
        Self-reflections
      </h3>
      {notice && <p role={notice.error ? "alert" : "status"}>{notice.text}</p>}
      {status === "LoadingFirstPage" && (
        <p role="status">Loading self-reflections…</p>
      )}
      {status === "Exhausted" && results.length === 0 && (
        <p className="muted">No self-reflections saved</p>
      )}
      {[...groups].map(([date, rows]) => (
        <div key={date} className="week-reflection-date">
          <h4>
            <time dateTime={date}>{formatDate(date)}</time>
          </h4>
          <ul className="record-list">
            {rows.map((row) => {
              const selected =
                visibleSelection?.item.id === row.id
                  ? visibleSelection
                  : undefined;
              return (
                <li key={row.id}>
                  {row.activityLabel && (
                    <p className="muted">{row.activityLabel}</p>
                  )}
                  {selected?.kind !== "remove" && (
                    <p
                      id={`${headingId}-${row.id}`}
                      className="week-reflection-text"
                    >
                      {row.text}
                    </p>
                  )}
                  {row.editable ? (
                    <div className="activity-actions">
                      <button
                        type="button"
                        aria-expanded={selected?.kind === "edit"}
                        aria-describedby={`${headingId}-${row.id}`}
                        disabled={pending}
                        onClick={(event) =>
                          open("edit", row, event.currentTarget)
                        }
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        aria-expanded={selected?.kind === "remove"}
                        aria-describedby={`${headingId}-${row.id}`}
                        disabled={pending}
                        onClick={(event) =>
                          open("remove", row, event.currentTarget)
                        }
                      >
                        Remove
                      </button>
                    </div>
                  ) : (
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
                      <label htmlFor={formId}>Self-reflection</label>
                      <textarea
                        id={formId}
                        ref={editor}
                        value={text}
                        readOnly={pending}
                        onChange={(event) => setText(event.target.value)}
                        required
                      />
                      <div className="activity-actions">
                        <button
                          type="submit"
                          className="button-primary"
                          disabled={pending || !text.trim()}
                        >
                          Save changes
                        </button>
                        <button
                          type="button"
                          disabled={pending}
                          onClick={() => close(selected)}
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  )}
                  {selected?.kind === "remove" && (
                    <fieldset className="week-reflection-form">
                      <legend>Remove this self-reflection?</legend>
                      <blockquote
                        id={`${headingId}-${row.id}`}
                        className="week-reflection-text"
                      >
                        {selected.item.text}
                      </blockquote>
                      <div className="activity-actions">
                        <button
                          type="button"
                          disabled={pending}
                          onClick={() => void submit(selected)}
                        >
                          Remove self-reflection
                        </button>
                        <button
                          type="button"
                          ref={cancelRemoval}
                          disabled={pending}
                          onClick={() => close(selected)}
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
      ))}
      {(status === "CanLoadMore" || status === "LoadingMore") && (
        <button
          type="button"
          disabled={status === "LoadingMore"}
          onClick={() => loadMore(20)}
        >
          {status === "LoadingMore"
            ? "Loading self-reflections…"
            : "Show more self-reflections"}
        </button>
      )}
    </section>
  );
}
