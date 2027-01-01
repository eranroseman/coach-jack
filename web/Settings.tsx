import { SavedFacts } from "./SavedFacts";
import { LifestyleReview } from "./LifestyleReview";
import { useConvex, useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api } from "../convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import type { ChatPermission } from "../convex/records";
import { TimeZoneOptions } from "./TimeZoneOptions";
import "./Settings.css";

type RecordInfo = { recordId: Id<"records">; timeZone: string };
type SettingsProps = {
  record: RecordInfo | null;
  active?: boolean;
  openFromPrivacy?: boolean;
  conversationId?: string;
  consentVersion?: number | null;
  chatPermission?: ChatPermission;
  onOpenCoach?: () => void;
  onDeletionRequested?: (recordId: RecordInfo["recordId"]) => void;
};

const countLabels: Record<string, string> = {
  coachingFacts: "Coaching profiles, weekly check-ins and self-reflections",
  records: "Coaching records",
  lifestyleReviews: "Private lifestyle reviews",
  ratings: "Private satisfaction ratings",
  activities: "Completed activities",
  goals: "Lifestyle goals",
  weeklyPlans: "Weekly plans",
  routines: "Routines and repeating experiments",
  plannedActivities: "Planned activities",
  proposals: "Plan proposals",
};

const chatPermissionLabels: Record<ChatPermission, string> = {
  off: "Off",
  on: "On",
  "review-required": "Review required",
};

export function Settings({
  record,
  conversationId,
  consentVersion,
  chatPermission,
  onOpenCoach,
  active = true,
  openFromPrivacy = false,
  onDeletionRequested,
}: SettingsProps) {
  const privacyHeading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (record?.recordId && active && openFromPrivacy)
      privacyHeading.current?.focus();
  }, [active, openFromPrivacy, record?.recordId]);
  if (!record) return null;

  return (
    <section
      className="panel settings-panel"
      aria-labelledby="settings-heading"
      hidden={!active}
    >
      <h2 id="settings-heading">Settings</h2>
      <RecordPreferences
        key={record.recordId}
        record={record}
        active={active}
      />
      {chatPermission && (
        <section id="chat-permission" aria-labelledby="chat-permission-heading">
          <h3 id="chat-permission-heading">Chat permission</h3>
          <p>{chatPermissionLabels[chatPermission]}</p>
          {chatPermission !== "on" && onOpenCoach && (
            <button type="button" onClick={onOpenCoach}>
              {chatPermission === "off"
                ? "Enable chat"
                : "Review chat permission"}
            </button>
          )}
        </section>
      )}
      <section aria-labelledby="privacy-heading">
        <h3 id="privacy-heading" ref={privacyHeading} tabIndex={-1}>
          Privacy &amp; sharing
        </h3>
        <LifestyleReview
          active={active}
          openFromPrivacy={openFromPrivacy}
          onOpenCoach={onOpenCoach}
          conversationId={chatPermission === "on" ? conversationId : undefined}
          consentVersion={consentVersion}
          key={`${record.recordId}-review`}
          {...record}
        />
        {active && (
          <SavedFacts
            key={`${record.recordId}-facts`}
            recordId={record.recordId}
          />
        )}
      </section>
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
  const [pending, setPending] = useState<"review" | "confirm">();
  const requesting = useRef(false);
  const [deleting, setDeleting] = useState(false);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const focusTarget = useRef<{
    target: "heading" | "button";
    from: Element | null;
  } | null>(null);

  useLayoutEffect(() => {
    const move = focusTarget.current;
    focusTarget.current = null;
    if (!active || !move) return;
    const focused = document.activeElement;
    if (
      focused !== move.from &&
      (move.from?.isConnected || focused !== document.body)
    )
      return;
    if (move.target === "heading") reviewHeading.current?.focus();
    else reviewButton.current?.focus();
  });

  function moveFocus(target: "heading" | "button", from: Element | null) {
    if (document.activeElement === from) focusTarget.current = { target, from };
  }

  async function review() {
    if (requesting.current) return;
    const from = document.activeElement;
    requesting.current = true;
    setPending("review");
    setNotice(undefined);
    try {
      const next = await convex.query(api.records.previewDeletion, {
        recordId: record.recordId,
      });
      moveFocus("heading", from);
      setPreview(next);
    } catch {
      moveFocus("button", from);
      setNotice("previewFailed");
    } finally {
      requesting.current = false;
      setPending(undefined);
    }
  }

  async function confirm() {
    if (!preview || requesting.current || deleting) return;

    const from = document.activeElement;
    requesting.current = true;
    setPending("confirm");
    setNotice(undefined);
    try {
      const result = await confirmDeletion({
        recordId: preview.recordId,
        revision: preview.revision,
      });
      if (result === "deleting") {
        moveFocus("heading", from);
        setDeleting(true);
        onDeletionRequested?.(preview.recordId);
      } else {
        try {
          const next = await convex.query(api.records.previewDeletion, {
            recordId: record.recordId,
          });
          moveFocus("heading", from);
          setPreview(next);
          setNotice("stale");
        } catch {
          moveFocus("button", from);
          setPreview(undefined);
          setNotice("previewFailed");
        }
      }
    } catch {
      setNotice("confirmFailed");
    } finally {
      requesting.current = false;
      setPending(undefined);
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
        {preview && !deleting ? "What will be deleted" : "Delete record"}
      </h3>
      {!deleting &&
        (preview ? (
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
            {notice === "confirmFailed" && (
              <p role="alert">
                Deletion couldn’t be started. Please try again.
              </p>
            )}
            <p id="deletion-scope" className="muted">
              Kilo and the inference provider’s retention policies still apply
              to copies already sent.
            </p>
            <div className="record-deletion-actions">
              <button
                className="button-danger"
                type="button"
                aria-describedby="deletion-scope"
                onClick={confirm}
                aria-disabled={Boolean(pending) || undefined}
              >
                Delete coaching record
              </button>
              <button
                type="button"
                disabled={Boolean(pending)}
                onClick={() => {
                  moveFocus("button", document.activeElement);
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
            aria-disabled={Boolean(pending) || undefined}
          >
            Review record deletion
          </button>
        ))}
      <p className="action-status" role="status">
        {deleting && "Coaching record deletion in progress…"}
        {pending === "review" && "Loading deletion preview…"}
        {pending === "confirm" && !deleting && "Starting record deletion…"}
        {notice === "stale" &&
          "Your record changed. Review the updated counts before confirming."}
      </p>
    </section>
  );
}

type PreferencesFields = {
  timeZone: string;
  enabledWeekly: boolean;
  weekday: number;
  time: string;
  enabledDaily: boolean;
  fallbackTime: string;
};

function RecordPreferences({
  record,
  active,
}: {
  record: RecordInfo;
  active: boolean;
}) {
  const preferences = useQuery(api.reminders.preferences, active ? {} : "skip");
  const update = useMutation(api.reminders.update);
  const [lastSaved, setLastSaved] = useState<typeof preferences>();
  const [status, setStatus] = useState<
    "saving" | "saved" | "failed" | "invalidTimeZone"
  >();
  const [draft, setDraft] = useState<Partial<PreferencesFields>>({});
  const saveButton = useRef<HTMLButtonElement>(null);
  const zoneInput = useRef<HTMLInputElement>(null);
  const saving = useRef(false);
  const invalidTimeZone = status === "invalidTimeZone";

  useEffect(() => {
    if (preferences?.recordId === record.recordId) setLastSaved(preferences);
  }, [preferences, record.recordId]);

  useLayoutEffect(() => {
    if (
      active &&
      invalidTimeZone &&
      document.activeElement === saveButton.current
    ) {
      zoneInput.current?.focus();
    }
  }, [active, invalidTimeZone]);

  // Keep the editor mounted while its subscription pauses and reconnects.
  const saved = preferences ?? lastSaved;
  if (!saved || saved.recordId !== record.recordId)
    return <p role="status">Loading settings…</p>;

  const savedFields: PreferencesFields = {
    timeZone: saved.timeZone,
    enabledWeekly: saved.weekly.enabled,
    weekday: saved.weekly.weekday,
    time: saved.weekly.time,
    enabledDaily: saved.daily.enabled,
    fallbackTime: saved.daily.fallbackTime ?? "",
  };
  const { timeZone, enabledWeekly, weekday, time, enabledDaily, fallbackTime } =
    { ...savedFields, ...draft };
  const weekly = {
    ...(enabledWeekly !== savedFields.enabledWeekly && {
      enabled: enabledWeekly,
    }),
    ...(enabledWeekly && weekday !== savedFields.weekday && { weekday }),
    ...(enabledWeekly && time !== savedFields.time && { time }),
  };
  const daily = {
    ...(enabledDaily !== savedFields.enabledDaily && { enabled: enabledDaily }),
    ...(enabledDaily &&
      fallbackTime !== savedFields.fallbackTime && {
        fallbackTime: fallbackTime || null,
      }),
  };
  const weeklyChanged = Object.keys(weekly).length > 0;
  const dailyChanged = Object.keys(daily).length > 0;
  const timeZoneChanged = timeZone !== savedFields.timeZone;
  const hasChanges = timeZoneChanged || weeklyChanged || dailyChanged;

  function changeDraft<Field extends keyof PreferencesFields>(
    field: Field,
    value: PreferencesFields[Field],
  ) {
    setDraft((previous) => {
      const next = { ...previous };
      if (value === savedFields[field]) delete next[field];
      else next[field] = value;
      return next;
    });
    setStatus(undefined);
  }

  return (
    <form
      onSubmit={async (event) => {
        event.preventDefault();
        if (saving.current || !hasChanges) return;
        if (event.currentTarget.contains(document.activeElement)) {
          saveButton.current?.focus();
        }
        saving.current = true;
        setStatus("saving");
        try {
          const updated = await update({
            recordId: record.recordId,
            ...(timeZoneChanged && { timeZone }),
            weekly,
            daily,
          });
          setLastSaved(updated);
          setDraft({});
          setStatus("saved");
        } catch (error) {
          setStatus(
            error instanceof ConvexError && error.data === "INVALID_TIME_ZONE"
              ? "invalidTimeZone"
              : "failed",
          );
        } finally {
          saving.current = false;
        }
      }}
    >
      <fieldset className="record-time-zone" disabled={status === "saving"}>
        <legend>Coaching record</legend>
        <label>
          Time zone
          <input
            ref={zoneInput}
            name="zone"
            value={timeZone}
            aria-invalid={invalidTimeZone || undefined}
            aria-describedby={
              invalidTimeZone
                ? "record-time-zone-error record-time-zone-help"
                : "record-time-zone-help"
            }
            onChange={(event) =>
              changeDraft("timeZone", event.currentTarget.value)
            }
            required
            list="zones"
          />
          <TimeZoneOptions id="zones" selected={savedFields.timeZone} />
        </label>
        <p id="record-time-zone-help" className="muted">
          Used for action dates, week boundaries and reminder times.
        </p>
        {invalidTimeZone && (
          <p id="record-time-zone-error" role="alert">
            Enter a time zone such as America/Chicago.
          </p>
        )}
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
              aria-describedby={
                weeklyChanged ? "weekly-reminder-draft" : undefined
              }
              onChange={(event) =>
                changeDraft("enabledWeekly", event.currentTarget.checked)
              }
            />{" "}
            Weekly check-in
          </label>
          {weeklyChanged && (
            <p id="weekly-reminder-draft" className="muted reminder-draft">
              Saved setting is {savedFields.enabledWeekly ? "on." : "off."}
            </p>
          )}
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
              aria-describedby={
                dailyChanged ? "daily-reminder-draft" : undefined
              }
              onChange={(event) =>
                changeDraft("enabledDaily", event.currentTarget.checked)
              }
            />{" "}
            Planned activities
          </label>
          {dailyChanged && (
            <p id="daily-reminder-draft" className="muted reminder-draft">
              Saved setting is {savedFields.enabledDaily ? "on." : "off."}
            </p>
          )}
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
      <div className="settings-save">
        <button
          ref={saveButton}
          type="submit"
          aria-disabled={!hasChanges || status === "saving" || undefined}
        >
          Save settings
        </button>
        <p className="action-status" role="status">
          {status === "saving" && "Saving settings…"}
          {status === "saved" && "Settings saved."}
          {hasChanges && status !== "saving" && "Unsaved changes."}
        </p>
        {status === "failed" && (
          <p role="alert">Couldn’t save settings. Try again.</p>
        )}
      </div>
    </form>
  );
}
