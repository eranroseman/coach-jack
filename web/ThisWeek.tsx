import { Goals } from "./Goals";
import { RoutineEditor } from "./RoutineEditor";
import { ConvexError } from "convex/values";
import { EntryReview, confirmEntryRemoval } from "./EntryReview";
import { PlanEditor, usePlanDrafts } from "./PlanEditor";
import { describeCriteria } from "../convex/domain/actions";
import {
  useMutation,
  useConvex,
  usePaginatedQuery,
  useQuery,
  type UsePaginatedQueryResult,
} from "convex/react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../convex/_generated/api";
import { shiftWeek, weekBounds, weekOf } from "../convex/domain/isoCalendar";
import type { RecordId } from "../convex/records";
import type { CompletedActivity, WeekOverview } from "../convex/weekly";
import { ActivityForm } from "./ActivityForm";
import {
  formatDate,
  formatTime,
  formatWeek,
  topicLabels,
} from "./formatSchedule";
import { localCalendar } from "./localCalendar";
import { useLocalToday } from "./useLocalToday";
import { WeekReflections } from "./WeekReflections";
import "./ThisWeek.css";

type PlannedActivity = WeekOverview["planned"][number];
const activityPageSize = 20;
const loadingActivities = "Loading more activities…";

function upcoming(item: PlannedActivity, start: string, today: string) {
  return (
    !item.paused &&
    item.outcome.reason === "no_link" &&
    (item.date ?? start) > today
  );
}

function plannedActivityStatusLabel(
  item: PlannedActivity,
  start: string,
  today: string,
) {
  if (item.paused && item.outcome.status === "partial")
    return "Partly completed · remaining occasions paused";
  if (item.paused && item.outcome.status === "unknown") return "Paused";
  if (upcoming(item, start, today)) return "Upcoming";
  const { status, reason } = item.outcome;
  if (reason === "missing_reps") return "Repetition counts incomplete";
  if (reason === "untimed_attempt") return "Logged without a duration";
  if (reason === "incompatible_link") return "Linked entry no longer matches";
  if (reason === "no_link") return "No activity matched yet";
  if (status === "fulfilled") return "Matched the plan";
  if (status === "partial") return "Partly completed";
  if (status === "skipped") return "Skipped";
  return "Status unknown";
}

function countLabel(count: number, singular: string, plural: string) {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function WeekDetails({
  summary,
  activityPage,
  active = true,
  today = summary.end,
  actions,
  plannedActions,
  planEditor,
  editing,
  logging,
  onMove,
  onPlan,
}: {
  summary: WeekOverview;
  activityPage: UsePaginatedQueryResult<CompletedActivity>;
  active?: boolean;
  today?: string;
  actions?: (activity: CompletedActivity, available: boolean) => ReactNode;
  planEditor?: ReactNode;
  plannedActions?: (activity: PlannedActivity, available: boolean) => ReactNode;
  editing?: CompletedActivity;
  logging?: PlannedActivity;
  onMove?: (week: string) => void;
  onPlan?: (intent: "start" | "review") => void;
}) {
  const {
    start,
    open,
    planned,
    rescheduled,
    rescheduledDetails,
    counts,
    completedCount,
    undatedCount,
    totalActivities,
    activeDays,
    knownMinutes,
    missingDurations,
  } = summary;
  const { results: activities, status, loadMore } = activityPage;
  const completedHeading = useRef<HTMLHeadingElement>(null);
  const completedList = useRef<HTMLUListElement>(null);
  const pageRequest = useRef<{
    button: HTMLButtonElement;
    before: Set<CompletedActivity["id"]>;
    loading: boolean;
  }>(null);
  const [pageNotice, setPageNotice] = useState("");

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
    const firstAdded = activities.findIndex(
      ({ id }) => !request.before.has(id),
    );
    if (firstAdded < 0 && !request.loading && status !== "Exhausted") return;
    if (status === "Exhausted" && document.activeElement === request.button) {
      const row = completedList.current?.children.item(firstAdded);
      (row instanceof HTMLElement ? row : completedHeading.current)?.focus();
    }
    pageRequest.current = null;
    setPageNotice(
      firstAdded >= 0
        ? "More activities loaded."
        : status === "Exhausted"
          ? "All activities shown."
          : "",
    );
  }, [active, activities, status]);

  function requestPage(button: HTMLButtonElement) {
    if (status !== "CanLoadMore" || pageRequest.current) return;
    pageRequest.current = {
      button,
      before: new Set(activities.map(({ id }) => id)),
      loading: false,
    };
    setPageNotice(loadingActivities);
    loadMore(activityPageSize);
  }
  const pendingPlan = planned.filter((item) =>
    upcoming(item, start, today),
  ).length;
  const planRows = planned.map((activity) => ({ activity, available: true }));
  if (logging && !planned.some(({ id }) => id === logging.id))
    planRows.push({ activity: logging, available: false });
  const activityRows = activities.map((activity) => ({
    activity,
    available: true,
  }));
  if (editing && !activities.some(({ id }) => id === editing.id))
    activityRows.push({ activity: editing, available: false });
  const awaiting = counts.unknown - pendingPlan;

  return (
    <>
      {open && (
        <p className="muted week-range" aria-live="polite">
          {formatWeek(summary.week)} · So far
        </p>
      )}
      <section className="week-section" aria-labelledby="week-plan">
        <div className="week-plan-heading">
          <h3 id="week-plan" tabIndex={-1}>
            Plan
          </h3>
          {planEditor}
          {planned.length > 0 && onPlan && (
            <button type="button" onClick={() => onPlan("review")}>
              Review plan with Coach
            </button>
          )}
        </div>
        {planned.length > 0 && (
          <ul
            className="week-plan-totals"
            aria-label="Planned activity statuses"
          >
            {counts.fulfilled > 0 && <li>{counts.fulfilled} matched</li>}
            {counts.partial > 0 && <li>{counts.partial} partial</li>}
            {counts.skipped > 0 && <li>{counts.skipped} skipped</li>}
            {awaiting > 0 && <li>{awaiting} unconfirmed</li>}
            {pendingPlan > 0 && <li>{pendingPlan} upcoming</li>}
          </ul>
        )}
        {planRows.length > 0 && (
          <ul className="record-list">
            {planRows.map(({ activity: item, available }) => (
              <li key={item.id}>
                <div className="week-item-heading">
                  <h4>{item.type}</h4>
                  {available && (
                    <p className="week-outcome">
                      {plannedActivityStatusLabel(item, start, today)}
                    </p>
                  )}
                </div>
                <p className="muted">
                  {item.date ? (
                    <time dateTime={item.date}>{formatDate(item.date)}</time>
                  ) : (
                    "Day flexible"
                  )}
                  {item.localTime && (
                    <>
                      {" "}
                      ·{" "}
                      <time dateTime={item.localTime}>
                        {formatTime(item.localTime)}
                      </time>
                    </>
                  )}
                  {item.schedule && ` · ${item.schedule}`}
                  {` · ${topicLabels[item.pillar]} · ${describeCriteria(item.criteria)} · ${item.fulfilledCount} of ${item.times}`}
                  {item.hopedFor && ` · ${item.hopedFor}`}
                </p>
                {item.repeat?.kind === "routine" && (
                  <p>
                    {item.repeat.ongoing
                      ? "Ongoing routine"
                      : "This week’s routine"}
                    {item.repeat.cue && ` · ${item.repeat.cue}`}
                  </p>
                )}
                {item.repeat?.kind === "experiment" && (
                  <p>
                    Experiment through {formatDate(item.repeat.through)} ·
                    Notice {item.repeat.notice}. What helped on the days it
                    worked?
                  </p>
                )}
                {item.fallback && (
                  <p className="muted">
                    If {item.fallback.condition}, try {item.fallback.type} ·{" "}
                    {describeCriteria(item.fallback.criteria)}.
                  </p>
                )}
                {plannedActions?.(item, available)}
              </li>
            ))}
          </ul>
        )}
        {planRows.length === 0 && rescheduled.length === 0 && (
          <>
            <p className="muted">No activities planned</p>
            {onPlan && (
              <button type="button" onClick={() => onPlan("start")}>
                Start a plan with Coach
              </button>
            )}
          </>
        )}
        {rescheduledDetails?.length ? (
          <ul className="record-list">
            {rescheduledDetails.map((item) => (
              <li key={item.id}>
                <h4>{item.type}</h4>
                <p className="muted">
                  Moved to{" "}
                  {item.date ? (
                    <time dateTime={item.date}>{formatDate(item.date)}</time>
                  ) : (
                    formatWeek(item.week)
                  )}
                </p>
                {onMove && (
                  <button type="button" onClick={() => onMove(item.week)}>
                    Go to {formatWeek(item.week)}
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          rescheduled.length > 0 && (
            <p>{rescheduled.length} rescheduled to another week</p>
          )
        )}
      </section>
      <section className="week-section" aria-labelledby="week-completed">
        <h3 id="week-completed" ref={completedHeading} tabIndex={-1}>
          Completed activities
        </h3>
        {completedCount === 0 && activityRows.length === 0 && (
          <p className="muted">No activity logged</p>
        )}
        {completedCount > 0 && (
          <p>
            {countLabel(
              completedCount,
              "completed action",
              "completed actions",
            )}
            {undatedCount > 0 && ` · ${undatedCount} without a date`}
          </p>
        )}
        {totalActivities > 0 && (
          <div className="week-completed-totals">
            <h4>Movement</h4>
            <p>
              <strong>
                {countLabel(knownMinutes, "minute", "minutes")} logged
              </strong>
            </p>
            <p className="muted">
              {countLabel(totalActivities, "activity", "activities")}
              {undatedCount > 0
                ? ` · ${countLabel(activeDays, "known active day", "known active days")}`
                : ` across ${countLabel(activeDays, "day", "days")}`}
              {missingDurations > 0 && (
                <>
                  {" "}
                  · {countLabel(missingDurations, "duration", "durations")}{" "}
                  unreported
                </>
              )}
            </p>
          </div>
        )}
        {status === "LoadingFirstPage" && completedCount > 0 && (
          <p role="status">Loading completed activities…</p>
        )}
        {activityRows.length > 0 && (
          <ul className="record-list" ref={completedList}>
            {activityRows.map(({ activity, available }) => (
              <li key={activity.id} tabIndex={-1}>
                <div className="week-item-heading">
                  <h4>{activity.type}</h4>
                  <p className="week-outcome">
                    {activity.minutes === null
                      ? activity.pillar === "movement"
                        ? "Duration unreported"
                        : "Completed"
                      : `${activity.minutes} min`}
                  </p>
                </div>
                <p className="muted">
                  {topicLabels[activity.pillar]} ·{" "}
                  <time dateTime={activity.date ?? activity.week}>
                    {activity.date
                      ? formatDate(activity.date)
                      : `${activity.week} · Date unknown`}
                  </time>
                  {activity.repsBySet &&
                    ` · Reps per set ${activity.repsBySet.map((n) => n ?? "?").join(", ")}`}
                  {activity.start && (
                    <>
                      {" "}
                      ·{" "}
                      {/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(activity.start) ? (
                        <time dateTime={activity.start}>
                          {formatTime(activity.start)}
                        </time>
                      ) : (
                        activity.start
                      )}
                    </>
                  )}
                  {activity.intensity && ` · ${activity.intensity}`}
                  {activity.entryLabel && (
                    <>
                      {" "}
                      · <span>{activity.entryLabel}</span>
                    </>
                  )}
                </p>
                {activity.notes && <p>{activity.notes}</p>}
                {actions?.(activity, available)}
              </li>
            ))}
          </ul>
        )}
        <p className="action-status" role="status">
          {pageNotice}
        </p>
        {(status === "CanLoadMore" ||
          status === "LoadingMore" ||
          pageNotice === loadingActivities) && (
          <button
            type="button"
            aria-disabled={status !== "CanLoadMore" || undefined}
            onClick={(event) => requestPage(event.currentTarget)}
          >
            Show more activities
          </button>
        )}
      </section>
    </>
  );
}

type DraftSelection =
  | { kind: "edit"; week: string; item: CompletedActivity }
  | { kind: "planned"; week: string; item: PlannedActivity };

type Draft = DraftSelection & { summary: WeekOverview };

type DirectDraft = {
  week: string;
  historical: boolean;
};

export function ThisWeek({
  recordId,
  timeZone,
  active = true,
  section,
  onCoachDraft,
  logRequest,
}: {
  recordId: RecordId;
  timeZone: string;
  active?: boolean;
  section?: "goals";
  onCoachDraft?: (message: string) => void;
  logRequest?: { returnToCoach: () => void };
}) {
  const today = useLocalToday(timeZone);
  const [selected, setSelected] = useState<string>();
  const [draft, setDraft] = useState<Draft>();
  const [directDraft, setDirectDraft] = useState<DirectDraft>();
  const [countWeek, setCountWeek] = useState<string>();
  // Explicit navigation resets activity drafts. Preserve receipts across rollover.
  const [logKey, setLogKey] = useState(0);
  const [logOpen, setLogOpen] = useState(false);
  const currentWeek = weekOf(today);
  const week =
    selected ?? directDraft?.week ?? countWeek ?? draft?.week ?? currentWeek;
  const plans = usePlanDrafts(week, active, () => setSelected(week));
  const [routinePanels, setRoutinePanels] = useState<Set<string>>(
    () => new Set(),
  );
  const hasEditor = plans.entries.some((session) => session.draft);
  if (selected === currentWeek && !hasEditor) setSelected(undefined);
  const { start, end } = weekBounds(week);
  // biome-ignore lint/complexity/useMathMinMax: ISO dates are ordered strings.
  const lastLogDate = today < end ? today : end;
  const canLog = start <= today;
  const historical = directDraft?.historical ?? week !== currentWeek;
  const [lastLogRequest, setLastLogRequest] = useState(logRequest);
  if (lastLogRequest !== logRequest) {
    setLastLogRequest(logRequest);
    if (logRequest && !draft && !directDraft && !countWeek)
      setSelected(undefined);
  }
  const summary = useQuery(
    api.weekly.overview,
    active ? { recordId, week, asOf: today } : "skip",
  );
  // Keep later pages live while their open editor is hidden on another tab.
  const activityPage = usePaginatedQuery(
    api.weekly.listActivities,
    active || draft?.kind === "edit" ? { recordId, week } : "skip",
    { initialNumItems: activityPageSize },
  );
  const visibleSummary =
    summary ?? (draft?.week === week ? draft.summary : undefined);
  const correct = useMutation(api.activities.correct);
  const convex = useConvex();
  const remove = useMutation(api.activities.remove);
  const save = useMutation(api.activities.log);
  const saveBatch = useMutation(api.activities.logBatch);
  const [mutationPending, setMutationPending] = useState(false);
  const [notice, setNotice] = useState<
    "updated" | "removed" | "failed" | "stale" | "matched"
  >();
  const logInput = useRef<{ focus: () => void }>(null);
  const logButton = useRef<HTMLButtonElement>(null);
  const rangeHeading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const noticeElement = useRef<HTMLParagraphElement>(null);
  const noticeFocus = useRef<HTMLElement | null>(null);

  const openingLog = useRef(false);
  useLayoutEffect(() => {
    if (
      active &&
      canLog &&
      (logOpen || logRequest) &&
      (!section || openingLog.current)
    )
      logInput.current?.focus();
    openingLog.current = false;
  }, [active, canLog, logOpen, logRequest, section]);

  useLayoutEffect(() => {
    const source = noticeFocus.current;
    noticeFocus.current = null;
    if (!source || !active || !notice) return;
    const focused = document.activeElement;
    if (focused !== source && focused !== document.body) return;
    if (notice === "failed" || notice === "stale") {
      (source.isConnected ? source : rangeHeading.current)?.focus();
    } else {
      noticeElement.current?.focus();
    }
  }, [active, notice]);

  function beginLog() {
    if (logOpen || logRequest) logInput.current?.focus();
    else {
      openingLog.current = true;
      setLogOpen(true);
    }
  }

  function closeLog() {
    setLogOpen(false);
    logButton.current?.focus();
  }

  function keepLogContext() {
    setDirectDraft((current) => current ?? { week, historical });
  }

  function closeDraft() {
    setDraft(undefined);
    const button = opener.current;
    if (button?.isConnected) button.focus();
    else rangeHeading.current?.focus();
  }

  function closeSavedDraft(result: "updated" | "matched") {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused.closest(".edit-activity")) {
      noticeFocus.current = focused;
    }
    setDraft(undefined);
    setNotice(result);
  }

  function browseWeek(target: string) {
    if (mutationPending || target === week) return;
    if (
      (draft || directDraft || countWeek) &&
      !window.confirm("Close this activity draft and browse another week?")
    )
      return;
    setDraft(undefined);
    setDirectDraft(undefined);
    setCountWeek(undefined);
    setLogKey((previous) => previous + 1);
    setSelected(target);
    setNotice(undefined);
    rangeHeading.current?.focus();
  }

  function moveWeek(offset: -1 | 1) {
    browseWeek(shiftWeek(start, offset));
  }

  function openDraft(next: DraftSelection, button: HTMLButtonElement) {
    if (!visibleSummary) return;
    if (draft && draft.item.id !== next.item.id) {
      if (!window.confirm("Close the current activity draft?")) return;
    }
    setNotice(undefined);
    setDraft({ ...next, summary: visibleSummary });
    opener.current = button;
  }

  async function confirmRemoval(
    activity: CompletedActivity,
    button: HTMLButtonElement,
  ) {
    const hadFocus = document.activeElement === button;
    if (mutationPending) return;
    setMutationPending(true);
    setNotice(undefined);
    try {
      const target = { recordId, activityId: activity.id };
      const { affected, expectedVersion, revision } = await convex.query(
        api.activities.previewRemoval,
        target,
      );
      if (activity.version !== expectedVersion) {
        setNotice("stale");
        return;
      }
      if (!confirmEntryRemoval(activity, affected)) return;
      await remove({ ...target, expectedVersion, revision });
      setDraft((value) => (value?.item.id === activity.id ? undefined : value));
      setNotice("removed");
    } catch (error) {
      setNotice(
        error instanceof ConvexError &&
          (error.data === "STALE_PREVIEW" || error.data === "STALE_ACTIVITY")
          ? "stale"
          : "failed",
      );
    } finally {
      // Native disabling or a subscription update can clear the button's focus.
      const focused = document.activeElement;
      if (
        hadFocus &&
        (focused === button ||
          (focused === document.body &&
            (!button.isConnected || button.disabled)))
      ) {
        noticeFocus.current = button;
      }
      setMutationPending(false);
    }
  }

  const editing = draft?.kind === "edit" ? draft.item : undefined;
  const logging = draft?.kind === "planned" ? draft.item : undefined;

  return (
    <section className="week-layout" aria-labelledby="this-week-heading">
      <div className="panel week-controls">
        <div className="week-header">
          <h2 ref={rangeHeading} id="this-week-heading" tabIndex={-1}>
            {week === currentWeek ? "This week" : formatWeek(week)}
          </h2>
          {canLog && (
            <button
              ref={logButton}
              type="button"
              className="button-primary"
              aria-controls="week-activity-log"
              onClick={beginLog}
            >
              Log activity
            </button>
          )}
        </div>
        <nav aria-label="Browse weeks">
          <button
            type="button"
            aria-label="Previous week"
            disabled={mutationPending || start === "0000-01-03"}
            onClick={() => moveWeek(-1)}
          >
            Previous
          </button>
          <button
            type="button"
            disabled={mutationPending || week === currentWeek}
            onClick={() => browseWeek(currentWeek)}
          >
            Current week
          </button>
          <button
            type="button"
            aria-label="Next week"
            disabled={mutationPending || end === "9999-12-31"}
            onClick={() => moveWeek(1)}
          >
            Next
          </button>
        </nav>
      </div>
      {canLog && (
        <div
          id="week-activity-log"
          className="week-log"
          data-open={logOpen || !!logRequest}
          data-from-coach={!!logRequest}
        >
          <ActivityForm
            key={logKey}
            weekly={{
              week,
              onDraftChange: (dirty) => setCountWeek(dirty ? week : undefined),
              review: (report) =>
                convex.query(api.activities.reviewCount, { recordId, report }),
              saveBatch: async (input) => {
                setMutationPending(true);
                try {
                  return await saveBatch(input);
                } finally {
                  setMutationPending(false);
                }
              },
            }}
            recordId={recordId}
            timeZone={timeZone}
            save={async (input) => {
              keepLogContext();
              setMutationPending(true);
              try {
                const receipt = await save(input);
                // Keep the receipt beside the form if its week rolled over.
                const savedOn = localCalendar(timeZone).dateAt(Date.now());
                if (week !== weekOf(savedOn)) setSelected(week);
                setDirectDraft(undefined);
                return receipt;
              } finally {
                setMutationPending(false);
              }
            }}
            dateRange={
              historical
                ? { earliestDate: start, latestDate: lastLogDate }
                : undefined
            }
            typeInput={logInput}
            disabled={mutationPending}
            cancel={logRequest?.returnToCoach ?? closeLog}
            cancelLabel={logRequest ? "Back to Coach" : "Close form"}
            onInput={keepLogContext}
          />
        </div>
      )}
      <div className="panel week-records">
        <p
          ref={noticeElement}
          className="action-status"
          role="status"
          tabIndex={-1}
        >
          {notice === "updated" && "Activity updated"}
          {notice === "removed" && "Activity removed"}
          {notice === "matched" && "Activity saved and matched to the plan"}
        </p>
        {notice === "stale" && (
          <p role="alert">
            The record changed. Review the affected commitments again before
            removing this entry.
          </p>
        )}
        {notice === "failed" && (
          <p role="alert">
            The activity removal couldn’t be confirmed. Please try again.
          </p>
        )}
        {visibleSummary === undefined ? (
          <p role="status">Loading week…</p>
        ) : (
          <WeekDetails
            key={week}
            summary={visibleSummary}
            activityPage={activityPage}
            active={active}
            today={today}
            editing={editing}
            logging={logging}
            onMove={browseWeek}
            onPlan={
              onCoachDraft &&
              ((intent) => {
                const period =
                  week === currentWeek
                    ? "this week"
                    : `the week starting ${start}`;
                const request =
                  intent === "review"
                    ? "Help me review my activity plan"
                    : "Help me plan my activities";
                onCoachDraft(`${request} for ${period}.`);
              })
            }
            planEditor={
              summary && (
                <>
                  {plans.entries.map(
                    ({ target }) =>
                      target.kind === "occurrence" &&
                      !summary.planned.some(
                        (item) => item.id === target.id && !item.paused,
                      ) && (
                        <PlanEditor
                          key={target.id}
                          missing={target}
                          drafts={plans}
                          recordId={recordId}
                          week={week}
                        />
                      ),
                  )}
                  <PlanEditor
                    drafts={plans}
                    recordId={recordId}
                    week={week}
                    summary={summary}
                  />
                  <RoutineEditor
                    recordId={recordId}
                    week={week}
                    currentWeek={currentWeek}
                    drafts={plans}
                    panel={{
                      open: routinePanels.has(week),
                      toggle: () => {
                        const next = new Set(routinePanels);
                        if (next.has(week)) next.delete(week);
                        else next.add(week);
                        setRoutinePanels(next);
                      },
                    }}
                  />
                </>
              )
            }
            plannedActions={(item, available) => {
              const canLog =
                available &&
                !item.paused &&
                item.outcome.status !== "skipped" &&
                item.outcome.status !== "fulfilled" &&
                !upcoming(item, start, today);

              const logLabel =
                item.id === logging?.id ? "Close log" : "Log this activity";
              const labelDetails = item.date
                ? `${item.type}, ${formatDate(item.date)}`
                : `${item.type}, flexible day`;
              return (
                <>
                  {summary && available && !item.paused && (
                    <PlanEditor
                      drafts={plans}
                      recordId={recordId}
                      week={week}
                      summary={summary}
                      item={item}
                    />
                  )}
                  {canLog && (
                    <div className="activity-actions">
                      <button
                        type="button"
                        disabled={mutationPending}
                        aria-expanded={item.id === logging?.id}
                        aria-label={`${logLabel}, ${labelDetails}`}
                        onClick={(event) => {
                          if (item.id === logging?.id) closeDraft();
                          else
                            openDraft(
                              { kind: "planned", week, item },
                              event.currentTarget,
                            );
                        }}
                      >
                        {logLabel}
                      </button>
                      {onCoachDraft && (
                        <button
                          type="button"
                          aria-label={`Match an entry with Coach, ${labelDetails}`}
                          onClick={() =>
                            onCoachDraft(
                              `Help me match an entry already in my record to my planned ${item.type} ${item.date ? `on ${item.date}` : `in the week starting ${start}`}.`,
                            )
                          }
                        >
                          Match an entry with Coach
                        </button>
                      )}
                    </div>
                  )}
                  {logging?.id === item.id && (
                    <ActivityForm
                      key={logging.id}
                      recordId={recordId}
                      timeZone={timeZone}
                      save={async (input) => {
                        setMutationPending(true);
                        try {
                          return await save(input);
                        } finally {
                          setMutationPending(false);
                        }
                      }}
                      focusOnOpen
                      disabled={mutationPending}
                      unavailable={!canLog}
                      planned={{
                        id: logging.id,
                        type: logging.type,
                        pillar: logging.pillar,
                        date: logging.date ?? lastLogDate,
                        earliestDate: start,
                        latestDate: lastLogDate,
                      }}
                      cancel={closeDraft}
                      onLogged={() => closeSavedDraft("matched")}
                    />
                  )}
                </>
              );
            }}
            actions={(activity, available) => {
              const editLabel =
                editing?.id === activity.id &&
                editing.version !== activity.version
                  ? "Reopen latest version"
                  : "Edit";
              const labelDetails = `${activity.type}, ${activity.date ? formatDate(activity.date) : activity.week}, ${activity.entryLabel}`;
              return (
                <>
                  {available && (
                    <div className="activity-actions">
                      <button
                        type="button"
                        disabled={mutationPending}
                        aria-label={`${editLabel}, ${labelDetails}`}
                        onClick={(event) =>
                          openDraft(
                            { kind: "edit", week, item: activity },
                            event.currentTarget,
                          )
                        }
                      >
                        {editLabel}
                      </button>
                      <button
                        type="button"
                        disabled={mutationPending}
                        aria-label={`Remove, ${labelDetails}`}
                        onClick={(event) =>
                          void confirmRemoval(activity, event.currentTarget)
                        }
                      >
                        Remove
                      </button>
                    </div>
                  )}
                  {available && editing?.id === activity.id && (
                    <EntryReview recordId={recordId} activityId={activity.id} />
                  )}
                  {editing?.id === activity.id && (
                    <ActivityForm
                      key={`${editing.id}:${editing.version}`}
                      initial={editing}
                      timeZone={timeZone}
                      focusOnOpen
                      disabled={mutationPending}
                      unavailable={!available}
                      cancel={closeDraft}
                      correct={async (updated) => {
                        setMutationPending(true);
                        setNotice(undefined);
                        try {
                          await correct({
                            recordId,
                            activityId: editing.id,
                            expectedVersion: editing.version,
                            activity: updated,
                          });
                          closeSavedDraft("updated");
                        } finally {
                          setMutationPending(false);
                        }
                      }}
                    />
                  )}
                </>
              );
            }}
          />
        )}
        <Goals
          recordId={recordId}
          active={active}
          focusHeading={section === "goals"}
        />
        <WeekReflections
          onCoachDraft={onCoachDraft}
          key={recordId}
          recordId={recordId}
          week={week}
          active={active}
        />
      </div>
    </section>
  );
}
