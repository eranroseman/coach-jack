import { Fragment, useCallback, useLayoutEffect, useRef } from "react";
import { ProposalDecisionStatus } from "./ProposalDecisionStatus";
import type { DecisionView } from "./useConversation";
import { describeCriteria } from "../convex/domain/actions";
import type { PlanChange, ProposalView } from "../convex/proposals";
import {
  formatDate,
  formatTime,
  formatWeek,
  pillarLabels,
} from "./formatSchedule";

type DetailFields = Extract<PlanChange, { kind: "reviseActivity" }>["patch"];
function details(
  {
    type,
    pillar,
    criteria,
    times,
    repeat,
    hopedFor,
    goalIds,
    minutes,
    intensity,
    date,
    schedule,
    localTime,
    fallback,
  }: DetailFields,
  names?: ProposalView["goalNames"],
) {
  const parts = {
    date:
      date === null
        ? "Flexible day"
        : date && <time dateTime={date}>{formatDate(date)}</time>,
    time:
      localTime === null
        ? "Remove time"
        : localTime && (
            <time dateTime={localTime}>{formatTime(localTime)}</time>
          ),
    type,
    pillar: pillar && pillarLabels[pillar],
    criteria: criteria && describeCriteria(criteria),
    times: times === 1 ? "Once" : times && `${times} times`,
    hopedFor: hopedFor === null ? "Remove hoped-for result" : hopedFor,
    repeat:
      repeat &&
      (repeat.kind === "routine"
        ? [repeat.ongoing ? "Repeat weekly" : "One-week routine", repeat.cue]
            .filter(Boolean)
            .join(" · ")
        : `Experiment through ${formatDate(repeat.through)} · Notice ${repeat.notice}`),
    goals:
      goalIds &&
      (goalIds.length
        ? "Supports " +
          goalIds.map((id) => names?.[id] ?? "Unavailable goal").join(", ")
        : "No linked goals"),
    duration: minutes && `${minutes} min`,
    intensity,
    schedule: schedule === "" ? "No schedule" : schedule,
    fallback:
      fallback === null
        ? "Remove fallback"
        : fallback &&
          `If ${fallback.condition}, ${fallback.type} · ${fallback.criteria ? describeCriteria(fallback.criteria) : `${fallback.minutes} min`}`,
  };
  return Object.entries(parts)
    .filter(([, part]) => Boolean(part))
    .map(([field, part], index) => (
      <Fragment key={field}>
        {index > 0 && " · "}
        {part}
      </Fragment>
    ));
}

function Change({ change, goalNames }: ProposalView) {
  switch (change.kind) {
    case "createGoal":
      return (
        <p>
          Add goal · {pillarLabels[change.pillar]} · {change.words}
        </p>
      );
    case "createWeek":
      return (
        <>
          <p>
            Create a plan for{" "}
            <time dateTime={change.week}>{formatWeek(change.week)}</time>
          </p>
          <ul>
            {change.activities.map((item, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: Proposed activities have no IDs and this list is immutable.
              <li key={index}>{details(item, goalNames)}</li>
            ))}
          </ul>
        </>
      );
    case "addActivity":
      return (
        <p>
          {change.activity.date ? (
            "Add"
          ) : (
            <>
              Add to{" "}
              <time dateTime={change.week}>{formatWeek(change.week)}</time>
            </>
          )}
          {" · "}
          {details(change.activity, goalNames)}
        </p>
      );
    case "reviseActivity":
      return <p>Update · {details(change.patch, goalNames)}</p>;
    case "skipActivity":
      return (
        <p>
          Mark this planned activity as skipped and clear any link. Completed
          activities stay saved.
        </p>
      );
    case "unskipActivity":
      return <p>Restore this planned activity. Its status will be unknown.</p>;
    case "unlinkActivity":
      return (
        <p>
          Remove this link. The completed activity and its minutes stay saved.
        </p>
      );
    case "removePlannedActivity":
      return (
        <p>
          Remove this planned activity and clear any link. Completed activities
          stay saved.
        </p>
      );
    case "reconsiderSubstitution":
      return (
        <p>
          Count this completed activity toward the plan and clear the previous
          refusal. Other matches stay in place. Completed activities stay saved.
        </p>
      );
    case "linkActivity":
      return (
        <p>
          Link as{" "}
          {change.basis === "shared"
            ? "a shared occurrence"
            : change.basis === "attempt"
              ? "an attempt"
              : `a ${change.basis}`}
          {change.condition && ` for ${change.condition}`}.{" "}
          {change.replaceActivityId && "This replaces the match shown above. "}
          Other matches stay in place. Completed activities stay saved.
        </p>
      );
  }
}

function ReviewLine({
  label,
  day,
  clockTime,
  startDescription,
  details,
}: NonNullable<ProposalView["review"]>[number]) {
  const dateTime = "date" in day ? day.date : day.week;
  return (
    <p className="proposal-context">
      <strong>{label}</strong>
      {" · "}
      <time dateTime={dateTime}>
        {"date" in day ? formatDate(day.date) : formatWeek(day.week)}
      </time>
      {clockTime && (
        <>
          {" · "}
          <time dateTime={clockTime}>{formatTime(clockTime)}</time>
        </>
      )}
      {startDescription && ` · ${startDescription}`}
      {details.length > 0 && ` · ${details.join(" · ")}`}
    </p>
  );
}

type Props = {
  decision?: DecisionView;
  proposal: ProposalView;
  onDecide(choice: "accept" | "decline"): void;
};

export function ProposalCard(props: Props) {
  return <Card key={props.proposal.id} {...props} />;
}

function Card({ proposal, decision, onDecide }: Props) {
  const confirmed =
    decision &&
    ["applied", "declined", "retired", "stale"].includes(decision.state);
  const displayed =
    confirmed || proposal.state === "pending"
      ? decision
      : { state: proposal.state };
  const state = displayed?.state;
  const busy = state === "saving";
  const actions = useRef<HTMLDivElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const focusResult = useRef(false);
  const trackActions = useCallback((element: HTMLDivElement | null) => {
    if (!element) {
      focusResult.current =
        actions.current?.contains(document.activeElement) ?? false;
    }
    actions.current = element;
  }, []);

  useLayoutEffect(() => {
    if (!focusResult.current) return;
    focusResult.current = false;
    const result = status.current;
    if (
      result &&
      !result.closest("[hidden]") &&
      document.activeElement === document.body
    ) {
      result.focus();
    }
  });

  return (
    <article className="proposal" aria-label="Proposed plan change">
      <h3>Proposed plan change</h3>
      {proposal.review
        ? proposal.review.map((line) => (
            <ReviewLine key={line.label} {...line} />
          ))
        : proposal.context?.map((line) => (
            <p className="proposal-context" key={line}>
              {line}
            </p>
          ))}
      <Change {...proposal} />
      <p>{proposal.reason}</p>
      {(!state || busy) && (
        <div ref={trackActions} className="proposal-actions">
          <button
            className="button-primary"
            type="button"
            aria-disabled={busy || undefined}
            onClick={() => !busy && onDecide("accept")}
          >
            {proposal.change.kind === "reconsiderSubstitution"
              ? "Reconsider and count"
              : "Accept"}
          </button>
          <button
            type="button"
            aria-disabled={busy || undefined}
            onClick={() => !busy && onDecide("decline")}
          >
            Decline
          </button>
        </div>
      )}
      <ProposalDecisionStatus
        goal={proposal.change.kind === "createGoal"}
        decision={displayed}
        statusRef={status}
      />
    </article>
  );
}
