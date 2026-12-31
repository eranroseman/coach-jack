import { useState } from "react";
import { ActivityForm } from "./ActivityForm";
import { formatDate } from "./formatSchedule";
import type { CompletedActivity } from "../convex/weekly";
import { useConvex, useMutation, useQuery } from "convex/react";
import { api } from "../convex/_generated/api";
import type { ActivityId, ActivityDraft } from "../convex/activities";
import type { RecordId } from "../convex/records";

export function EntryReview({
  recordId,
  activityId,
}: {
  recordId: RecordId;
  activityId: ActivityId;
}) {
  const matches = useQuery(api.activities.matches, { recordId, activityId });
  return (
    <>
      {!!matches?.length && (
        <div>
          <p>Saving changes will reassess these commitments.</p>
          <ul>
            {matches.map(({ id, label }) => (
              <li key={id}>{label}</li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

export function confirmEntryRemoval(
  activity: CompletedActivity,
  affected: { label: string }[],
) {
  const impact = affected.length
    ? `\n\nThis affects these commitments\n${affected.map((plan) => `• ${plan.label}`).join("\n")}`
    : "";
  return window.confirm(
    `Remove ${activity.entryLabel} · ${activity.type} ${activity.date ? `on ${formatDate(activity.date)}` : `in ${activity.week}`}?${impact}`,
  );
}
type Corrected = (id: ActivityId, updated: ActivityDraft) => void;
export function ReceiptEditor({
  recordId,
  activityId,
  close,
  corrected,
}: {
  recordId: RecordId;
  activityId: ActivityId;
  close: () => void;
  corrected: Corrected;
}) {
  const target = { recordId, activityId };
  const entry = useQuery(api.weekly.entry, target);
  if (!entry)
    return (
      <div>
        {entry === undefined ? "Loading entry…" : "Entry unavailable."}
        <button type="button" onClick={close}>
          Close
        </button>
      </div>
    );
  return (
    <EditReceipt
      target={target}
      current={entry.activity}
      timeZone={entry.timeZone}
      close={close}
      corrected={corrected}
    />
  );
}
function EditReceipt({
  target,
  current,
  timeZone,
  close,
  corrected,
}: {
  target: { recordId: RecordId; activityId: ActivityId };
  current: CompletedActivity;
  timeZone: string;
  close: () => void;
  corrected: Corrected;
}) {
  const [activity] = useState(current);
  const correct = useMutation(api.activities.correct);
  const remove = useMutation(api.activities.remove);
  const convex = useConvex();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function confirm() {
    setBusy(true);
    setFailed(false);
    try {
      const { revision, expectedVersion, affected } = await convex.query(
        api.activities.previewRemoval,
        target,
      );
      if (expectedVersion !== activity.version) {
        setFailed(true);
        return;
      }
      if (!confirmEntryRemoval(activity, affected)) return;
      await remove({ ...target, revision, expectedVersion });
      close();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="Review saved entry">
      <h3>
        {activity.entryLabel} · {activity.type}
      </h3>
      <EntryReview {...target} />
      <ActivityForm
        initial={activity}
        timeZone={timeZone}
        focusOnOpen
        disabled={busy}
        cancel={close}
        correct={async (updated) => {
          setBusy(true);
          try {
            await correct({
              ...target,
              expectedVersion: activity.version,
              activity: updated,
            });
            corrected(target.activityId, updated);
            close();
          } finally {
            setBusy(false);
          }
        }}
      />
      <button type="button" disabled={busy} onClick={() => void confirm()}>
        Remove entry
      </button>
      {failed && (
        <p role="alert">
          Couldn’t remove this entry. Close and reopen it to check the latest
          details.
        </p>
      )}
    </section>
  );
}
