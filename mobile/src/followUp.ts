import { localDate } from "./dates";
import { logFor, type PlannedAction, type Store } from "./store";

export const DONE = "done";

/** The notification holds only IDs. The plan details stay in the encrypted database. */
export type FollowUp = { recordId: string; plannedId: string; date: string };

export function parseFollowUp(data: unknown): FollowUp | null {
  if (!data || typeof data !== "object") return null;
  const { recordId, plannedId, date } = data as Partial<FollowUp>;
  return typeof recordId === "string" &&
    typeof plannedId === "string" &&
    typeof date === "string"
    ? { recordId, plannedId, date }
    : null;
}

/** Queues what the person agreed to do. Repeated taps and earlier logs add nothing. */
export function saveDone(
  store: Store,
  followUp: FollowUp,
  now: Date,
): "queued" | "already-logged" | "open-week" {
  const record = store.record();
  const planned = (row: PlannedAction) => row.id === followUp.plannedId;
  const week = [store.week(), store.lastWeek()].find((saved) =>
    saved?.planned.some(planned),
  );
  const action = week?.planned.find(planned);
  if (!record || record.recordId !== followUp.recordId || !week || !action)
    return "open-week";
  const queued = store
    .logs(record.recordId)
    .some((log) => log.body.plan?.plannedId === action.id);
  if (queued || action.fulfilledCount >= action.times) return "already-logged";
  // A follow-up is about its own day, even if the tap comes the next morning.
  if (followUp.date > localDate(now, record.timeZone)) return "open-week";
  const added = store.add({
    id: `follow-up:${followUp.plannedId}:${followUp.date}`,
    recordId: record.recordId,
    writtenAt: now.toISOString(),
    body: { ...logFor(action, week.week, followUp.date), onlyIfUnlogged: true },
  });
  return added ? "queued" : "already-logged";
}
