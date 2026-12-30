import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from "react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import type { api } from "../convex/_generated/api";
import { ConvexError } from "convex/values";
import { useLocalToday } from "./useLocalToday";
import { formatDate } from "./formatSchedule";
import type { ActivityDraft } from "../convex/activities";
import { ACTIVITY_TEXT_MAX_LENGTH } from "../convex/domain/activityLimits";

type LogArgs = FunctionArgs<typeof api.activities.log>;
type LogActivity = (
  args: LogArgs,
) => Promise<FunctionReturnType<typeof api.activities.log>>;

type DateRange = { earliestDate: string; latestDate: string };
type Notice =
  | { kind: "saved"; date: string }
  | { kind: "removed" | "failed" | "stale" | "planUnavailable" };

type ActivityFormProps = {
  timeZone: string;
  typeInput?: RefObject<HTMLInputElement | null>;
  focusOnOpen?: boolean;
  disabled?: boolean;
  unavailable?: boolean;
} & (
  | {
      recordId: LogArgs["recordId"];
      save: LogActivity;
      planned?: DateRange & {
        id: NonNullable<LogArgs["plannedId"]>;
        type: string;
        date: string;
      };
      dateRange?: DateRange;
      cancel?: () => void;
      cancelLabel?: string;
      onInput?: () => void;
      onLogged?: () => void;
    }
  | {
      initial: ActivityDraft;
      correct: (activity: ActivityDraft) => Promise<void>;
      cancel: () => void;
    }
);

export function ActivityForm(props: ActivityFormProps) {
  const headingId = useId();
  const typeErrorId = useId();
  const ownInput = useRef<HTMLInputElement>(null);
  const typeInput = props.typeInput ?? ownInput;
  const dateInput = useRef<HTMLInputElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const saveStatus = useRef<HTMLParagraphElement>(null);
  const saving = useRef(false);
  const initial = "initial" in props ? props.initial : undefined;
  const planned = "planned" in props ? props.planned : undefined;
  const dateRange =
    planned ?? ("dateRange" in props ? props.dateRange : undefined);
  const disabled = props.disabled;
  const unavailable = props.unavailable;
  const today = useLocalToday(props.timeZone);
  const defaultDate =
    initial?.date ?? planned?.date ?? dateRange?.latestDate ?? today;
  const [chosenDate, setChosenDate] = useState<string>();
  const selectedDate = chosenDate ?? defaultDate;
  const latestDate =
    dateRange?.latestDate ??
    (selectedDate === initial?.date && selectedDate > today
      ? selectedDate
      : today);
  const [pending, setPending] = useState(false);
  const [invalidType, setInvalidType] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const retry = useRef<{ submissionId: string; payload: string } | undefined>(
    undefined,
  );

  useEffect(() => {
    if (props.focusOnOpen) typeInput.current?.focus();
  }, [props.focusOnOpen, typeInput]);

  useLayoutEffect(() => {
    const button = saveButton.current;
    if (pending || !button || document.activeElement !== button) return;
    if (invalidType) typeInput.current?.focus();
    // A new list entry can push the form and its result below the viewport.
    else if (notice?.kind === "saved" || notice?.kind === "removed") {
      saveStatus.current?.scrollIntoView({ block: "nearest" });
    } else if (notice) button.scrollIntoView({ block: "nearest" });
  }, [invalidType, notice, pending, typeInput]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving.current || disabled || unavailable) return;

    const form = event.currentTarget;
    if (!form.reportValidity()) return;
    const fields = new FormData(form);
    const value = (name: string) => String(fields.get(name) ?? "").trim();
    const type = value("type");
    if (!type) {
      setNotice(undefined);
      setInvalidType(true);
      typeInput.current?.focus();
      return;
    }
    setInvalidType(false);
    const date = value("date");
    if (
      dateRange &&
      (date < dateRange.earliestDate || date > dateRange.latestDate)
    ) {
      dateInput.current?.setCustomValidity(
        `Choose a date from ${formatDate(dateRange.earliestDate)} to ${formatDate(dateRange.latestDate)}.`,
      );
      dateInput.current?.reportValidity();
      return;
    }
    const minutes = value("minutes");
    const activity: ActivityDraft = {
      type,
      date,
      minutes: minutes === "" ? null : Number(minutes),
      start: value("start") || undefined,
      intensity: value("intensity") || undefined,
      notes: value("notes") || undefined,
    };

    if (form.contains(document.activeElement)) saveButton.current?.focus();
    saving.current = true;
    setNotice(undefined);
    setPending(true);
    try {
      if ("correct" in props) {
        await props.correct(activity);
        return;
      }

      // A retry after midnight must still refer to the original submission.
      setChosenDate(activity.date);
      const payload = JSON.stringify(activity);
      if (retry.current?.payload !== payload) {
        retry.current = { payload, submissionId: crypto.randomUUID() };
      }
      const receipt = await props.save({
        recordId: props.recordId,
        submissionId: retry.current.submissionId,
        activity,
        ...(planned && { plannedId: planned.id, requirePlannedMatch: true }),
      });
      retry.current = undefined;
      form.reset();
      setChosenDate(undefined);
      setNotice(
        receipt.status === "saved"
          ? { kind: "saved", date: activity.date }
          : { kind: "removed" },
      );
      if (receipt.status === "saved") props.onLogged?.();
    } catch (error) {
      const code = error instanceof ConvexError ? error.data : undefined;
      if (code === "INVALID_ACTIVITY_TYPE") {
        setInvalidType(true);
      } else {
        setNotice({
          kind:
            code === "STALE_ACTIVITY"
              ? "stale"
              : code === "PLAN_MATCH_UNAVAILABLE"
                ? "planUnavailable"
                : "failed",
        });
      }
    } finally {
      saving.current = false;
      setPending(false);
    }
  }

  return (
    <section
      className={initial || planned ? "edit-activity" : "panel"}
      aria-labelledby={headingId}
    >
      {initial || planned ? (
        <h4 id={headingId}>
          {initial ? "Edit completed activity" : "Log a new attempt"}
        </h4>
      ) : (
        <h2 id={headingId}>Log completed activity</h2>
      )}
      {planned && (
        <p className="muted">
          Save a new entry for this planned activity. If you already logged it,
          use Match an entry with Coach.
        </p>
      )}
      {unavailable && (
        <p role="alert">
          {planned
            ? "This planned activity has changed. Close this draft to review your plan."
            : "This activity has moved or been removed. Close this draft to review the current week."}
        </p>
      )}
      <form
        onSubmit={submit}
        onInput={
          "onInput" in props && props.onInput
            ? () => {
                setChosenDate((date) => date ?? defaultDate);
                props.onInput?.();
              }
            : undefined
        }
      >
        <fieldset disabled={pending || disabled}>
          <label>
            Activity type{" "}
            <input
              ref={typeInput}
              name="type"
              maxLength={ACTIVITY_TEXT_MAX_LENGTH}
              defaultValue={initial?.type ?? planned?.type}
              aria-invalid={invalidType || undefined}
              aria-describedby={invalidType ? typeErrorId : undefined}
              onInput={() => setInvalidType(false)}
              required
            />
          </label>
          {invalidType && (
            <p id={typeErrorId} className="activity-field-error" role="alert">
              Enter an activity type, such as Walk.
            </p>
          )}
          <label>
            Date{" "}
            <input
              ref={dateInput}
              name="date"
              type="date"
              value={selectedDate}
              min={dateRange?.earliestDate}
              max={latestDate}
              required
              onInput={(event) => {
                event.currentTarget.setCustomValidity("");
                setChosenDate(event.currentTarget.value);
              }}
            />
          </label>
          <label>
            Minutes (optional){" "}
            <input
              name="minutes"
              type="number"
              min="1"
              step="1"
              defaultValue={initial?.minutes ?? undefined}
            />
          </label>
          {initial && (
            <>
              <label>
                Start (optional){" "}
                <input
                  name="start"
                  maxLength={ACTIVITY_TEXT_MAX_LENGTH}
                  defaultValue={initial.start}
                />
              </label>
              <label>
                Intensity (optional){" "}
                <input
                  name="intensity"
                  maxLength={ACTIVITY_TEXT_MAX_LENGTH}
                  defaultValue={initial.intensity}
                />
              </label>
              <label>
                Notes (optional){" "}
                <textarea
                  name="notes"
                  maxLength={ACTIVITY_TEXT_MAX_LENGTH}
                  defaultValue={initial.notes}
                />
              </label>
            </>
          )}
        </fieldset>
        <div className="activity-actions">
          <button
            ref={saveButton}
            type="submit"
            aria-disabled={pending || disabled || unavailable || undefined}
          >
            {initial ? "Save changes" : "Save activity"}
          </button>
          {props.cancel && (
            <button
              className="activity-cancel"
              type="button"
              disabled={pending || disabled}
              onClick={props.cancel}
            >
              {"cancelLabel" in props
                ? (props.cancelLabel ?? "Cancel")
                : "Cancel"}
            </button>
          )}
        </div>
      </form>
      <p ref={saveStatus} className="action-status" role="status">
        {pending && "Saving activity…"}
        {notice?.kind === "saved" && (
          <>
            Activity saved for{" "}
            <time dateTime={notice.date}>{formatDate(notice.date)}</time>.
          </>
        )}
        {notice?.kind === "removed" && "This activity was already removed."}
      </p>
      {notice?.kind === "stale" && (
        <p role="alert">
          This activity changed or was removed. Reopen the latest version from
          the list to review it before saving.
        </p>
      )}
      {notice?.kind === "planUnavailable" && (
        <p role="alert">
          This entry could not be matched to the plan. Check that the activity
          type and date match an open item. Your draft is still here.
        </p>
      )}
      {notice?.kind === "failed" && (
        <p role="alert">
          The activity save couldn’t be confirmed. Please try again.
        </p>
      )}
    </section>
  );
}
