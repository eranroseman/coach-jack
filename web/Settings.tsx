import { useConvex, useMutation, useQuery } from "convex/react";
import { useLayoutEffect, useRef, useState } from "react";
import { api } from "../convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import "./Settings.css";

type RecordInfo = { recordId: Id<"records">; timeZone: string };
type SettingsProps = {
  record: RecordInfo | null;
  active?: boolean;
  onDeletionRequested?: (recordId: RecordInfo["recordId"]) => void;
};

const countLabels: Record<string, string> = {
  coachingFacts: "Coaching profiles, reviews and reflections",
  records: "Coaching records",
  activities: "Completed activities",
  weeklyPlans: "Weekly plans",
  plannedActivities: "Planned activities",
  proposals: "Plan proposals",
};

export function Settings({
  record,
  active = true,
  onDeletionRequested,
}: SettingsProps) {
  if (!record) return null;

  return (
    <section
      className="panel settings-panel"
      aria-labelledby="settings-heading"
      hidden={!active}
    >
      <h2 id="settings-heading">Settings</h2>
      <RecordPreferences key={record.recordId} record={record} />
      <RecordDeletion
        key={`deletion-${record.recordId}`}
        record={record}
        active={active}
        onDeletionRequested={onDeletionRequested}
      />
    </section>
  );
}

function RecordDeletion({
  record,
  active,
  onDeletionRequested,
}: Omit<SettingsProps, "record"> & { record: RecordInfo }) {
  const convex = useConvex();
  const confirmDeletion = useMutation(api.records.confirmDeletion);
  const [preview, setPreview] =
    useState<FunctionReturnType<typeof api.records.previewDeletion>>();
  const [notice, setNotice] = useState<
    "stale" | "previewFailed" | "confirmFailed"
  >();
  const [pending, setPending] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const focusTarget = useRef<"heading" | "button">(undefined);

  useLayoutEffect(() => {
    const target = focusTarget.current;
    focusTarget.current = undefined;
    if (!active) return;
    if (target === "heading") reviewHeading.current?.focus();
    if (target === "button") reviewButton.current?.focus();
  });

  async function review() {
    if (pending) return;
    setPending(true);
    setNotice(undefined);
    try {
      const next = await convex.query(api.records.previewDeletion, {
        recordId: record.recordId,
      });
      focusTarget.current = "heading";
      setPreview(next);
    } catch {
      focusTarget.current = "button";
      setNotice("previewFailed");
    } finally {
      setPending(false);
    }
  }

  async function confirm() {
    if (!preview || pending) return;

    setPending(true);
    setNotice(undefined);
    try {
      const result = await confirmDeletion({
        recordId: preview.recordId,
        revision: preview.revision,
      });
      if (result === "deleting") {
        setDeleting(true);
        onDeletionRequested?.(preview.recordId);
      } else {
        try {
          const next = await convex.query(api.records.previewDeletion, {
            recordId: record.recordId,
          });
          focusTarget.current = "heading";
          setPreview(next);
          setNotice("stale");
        } catch {
          focusTarget.current = "button";
          setPreview(undefined);
          setNotice("previewFailed");
        }
      }
    } catch {
      setNotice("confirmFailed");
    } finally {
      setPending(false);
    }
  }

  return (
    <section
      className="record-deletion"
      aria-labelledby="record-deletion-title"
    >
      {notice === "previewFailed" && (
        <p role="alert">
          The deletion preview couldn’t be loaded. Please try again.
        </p>
      )}
      <h3 id="record-deletion-title" ref={reviewHeading} tabIndex={-1}>
        {preview && !deleting
          ? "Delete your coaching record?"
          : "Delete record"}
      </h3>
      {deleting ? (
        <p role="status">Coaching record deletion in progress…</p>
      ) : preview ? (
        <>
          <p>
            Deleting permanently removes your coaching record and the items
            below. It also stops reminders and clears their preferences,
            postponements and delivery history.
          </p>
          <dl>
            {Object.entries(preview.counts).map(([table, count]) => (
              <div key={table}>
                <dt>{countLabels[table] ?? table}</dt>
                <dd>{count}</dd>
              </div>
            ))}
          </dl>
          {notice === "stale" && (
            <p role="status">
              Your record changed. Review the updated counts before confirming.
            </p>
          )}
          {notice === "confirmFailed" && (
            <p role="alert">Deletion couldn’t be started. Please try again.</p>
          )}
          <p id="deletion-scope" className="muted">
            Kilo and the inference provider’s retention policies still apply to
            copies already sent.
          </p>
          <div className="record-deletion-actions">
            <button
              className="button-danger"
              type="button"
              aria-describedby="deletion-scope"
              onClick={confirm}
              disabled={pending}
            >
              Delete coaching record
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                focusTarget.current = "button";
                setPreview(undefined);
                setNotice(undefined);
              }}
            >
              Cancel
            </button>
          </div>
        </>
      ) : (
        <button
          ref={reviewButton}
          type="button"
          onClick={review}
          aria-disabled={pending}
        >
          Review record deletion
        </button>
      )}
    </section>
  );
}

type PreferencesDraft = {
  timeZone?: string;
  enabledWeekly?: boolean;
  weekday?: number;
  time?: string;
  enabledDaily?: boolean;
  fallbackTime?: string;
};

function RecordPreferences({ record }: { record: RecordInfo }) {
  const saved = useQuery(api.reminders.preferences, {});
  const update = useMutation(api.reminders.update);
  const [status, setStatus] = useState<"saving" | "saved" | "failed">();
  const [draft, setDraft] = useState<PreferencesDraft>({});
  if (!saved || saved.recordId !== record.recordId)
    return <p role="status">Loading settings…</p>;

  const timeZone = draft.timeZone ?? saved.timeZone;
  const enabledWeekly = draft.enabledWeekly ?? saved.weekly.enabled;
  const weekday = draft.weekday ?? saved.weekly.weekday;
  const time = draft.time ?? saved.weekly.time;
  const enabledDaily = draft.enabledDaily ?? saved.daily.enabled;
  const fallbackTime = draft.fallbackTime ?? saved.daily.fallbackTime ?? "";

  function changeDraft<Field extends keyof PreferencesDraft>(
    field: Field,
    value: PreferencesDraft[Field],
  ) {
    setDraft((previous) => ({ ...previous, [field]: value }));
    setStatus(undefined);
  }

  return (
    <form
      onSubmit={async (event) => {
        event.preventDefault();
        if (status === "saving") return;
        setStatus("saving");
        try {
          await update({
            recordId: record.recordId,
            ...(timeZone !== saved.timeZone && { timeZone }),
            weekly: {
              ...(enabledWeekly !== saved.weekly.enabled && {
                enabled: enabledWeekly,
              }),
              ...(enabledWeekly &&
                weekday !== saved.weekly.weekday && { weekday }),
              ...(enabledWeekly && time !== saved.weekly.time && { time }),
            },
            daily: {
              ...(enabledDaily !== saved.daily.enabled && {
                enabled: enabledDaily,
              }),
              ...(enabledDaily &&
                fallbackTime !== (saved.daily.fallbackTime ?? "") && {
                  fallbackTime: fallbackTime || null,
                }),
            },
          });
          setDraft({});
          setStatus("saved");
        } catch {
          setStatus("failed");
        }
      }}
    >
      <fieldset className="record-time-zone" disabled={status === "saving"}>
        <legend>Coaching record</legend>
        <label>
          Time zone
          <input
            name="zone"
            value={timeZone}
            aria-describedby="record-time-zone-help"
            onChange={(event) =>
              changeDraft("timeZone", event.currentTarget.value)
            }
            required
            list="zones"
          />
          <datalist id="zones">
            {Intl.supportedValuesOf("timeZone").map((zone) => (
              <option key={zone} value={zone} />
            ))}
          </datalist>
        </label>
        <p id="record-time-zone-help" className="muted">
          Used for activity dates, week boundaries and reminder times.
        </p>
      </fieldset>
      <fieldset disabled={status === "saving"}>
        <legend>Email reminders</legend>
        <p>
          Resend emails a link to Coach Jack at your verified address. Activity
          details stay out of the email.
        </p>
        <div className="reminder-option">
          <label>
            <input
              type="checkbox"
              name="weekly"
              checked={enabledWeekly}
              onChange={(event) =>
                changeDraft("enabledWeekly", event.currentTarget.checked)
              }
            />{" "}
            Weekly check-in
          </label>
          {enabledWeekly && (
            <div className="reminder-schedule">
              <label>
                Day
                <select
                  name="weekday"
                  value={weekday}
                  onChange={(event) =>
                    changeDraft("weekday", Number(event.currentTarget.value))
                  }
                >
                  {[
                    "Monday",
                    "Tuesday",
                    "Wednesday",
                    "Thursday",
                    "Friday",
                    "Saturday",
                    "Sunday",
                  ].map((day, i) => (
                    <option key={day} value={i + 1}>
                      {day}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Check-in time{" "}
                <input
                  type="time"
                  name="time"
                  value={time}
                  onChange={(event) =>
                    changeDraft("time", event.currentTarget.value)
                  }
                  required
                />
              </label>
            </div>
          )}
        </div>
        <div className="reminder-option">
          <label>
            <input
              type="checkbox"
              name="daily"
              checked={enabledDaily}
              onChange={(event) =>
                changeDraft("enabledDaily", event.currentTarget.checked)
              }
            />{" "}
            Planned activities
          </label>
          {enabledDaily && (
            <div className="reminder-schedule">
              <label>
                Reminder time when no time is planned (optional)
                <input
                  type="time"
                  name="fallback"
                  value={fallbackTime}
                  aria-describedby="reminder-fallback-help"
                  onChange={(event) =>
                    changeDraft("fallbackTime", event.currentTarget.value)
                  }
                />
              </label>
              <p id="reminder-fallback-help" className="muted">
                Leave blank to get reminders only for activities with a planned
                date and time.
              </p>
            </div>
          )}
        </div>
      </fieldset>
      <button type="submit" disabled={status === "saving"}>
        {status === "saving" ? "Saving…" : "Save settings"}
      </button>
      {status === "saved" && <p role="status">Settings saved.</p>}
      {status === "failed" && (
        <p role="alert">
          Couldn’t save settings. Check your time zone and try again.
        </p>
      )}
    </form>
  );
}
