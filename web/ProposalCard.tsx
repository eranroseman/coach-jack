import { useMutation } from "convex/react";
import { Fragment, useRef, useState } from "react";
import { api } from "../convex/_generated/api";
import type { PlannedDraft } from "../convex/domain/outcomes";
import type {
  PlanChange,
  ProposalReceipt,
  ProposalView,
} from "../convex/proposals";
import type { RecordId } from "../convex/records";
import { formatDate, formatTime, formatWeek } from "./formatSchedule";

type DetailFields = Omit<Partial<PlannedDraft>, "localTime" | "fallback"> & {
  localTime?: string | null;
  fallback?: PlannedDraft["fallback"] | null;
};
function details({
  type,
  minutes,
  intensity,
  date,
  schedule,
  localTime,
  fallback,
}: DetailFields) {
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
    duration: minutes && `${minutes} min`,
    intensity,
    schedule: schedule === "" ? "No schedule" : schedule,
    fallback:
      fallback === null
        ? "Remove fallback"
        : fallback &&
          `If ${fallback.condition}, ${fallback.type} for ${fallback.minutes} min`,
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

function Change({ change }: { change: PlanChange }) {
  switch (change.kind) {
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
              <li key={index}>{details(item)}</li>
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
          {details(change.activity)}
        </p>
      );
    case "reviseActivity":
      return <p>Update · {details(change.patch)}</p>;
    case "skipActivity":
      return (
        <p>
          Mark this planned activity as skipped and clear any link. Completed
          activities stay saved.
        </p>
      );
    case "removePlannedActivity":
      return (
        <p>
          Remove this planned activity and clear any link. Completed activities
          stay saved.
        </p>
      );
    case "linkActivity":
      return (
        <p>
          Link as{" "}
          {change.basis === "attempt" ? "an attempt" : `a ${change.basis}`}
          {change.condition && ` for ${change.condition}`}. This replaces any
          previous link. Completed activities stay saved.
        </p>
      );
  }
}

const messages = {
  applied: "Plan updated.",
  declined: "Proposal declined.",
  stale: "The facts changed. Ask Coach Jack for a fresh review.",
  retired: "A newer message closed this proposal.",
};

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
  recordId: RecordId;
  proposal: ProposalView;
  onDecision?: (proposalId: string) => void;
};

export function ProposalCard(props: Props) {
  return <Card key={props.proposal.id} {...props} />;
}

function Card({ recordId, proposal, onDecision }: Props) {
  const respond = useMutation(api.proposals.respond);
  const [receipt, setReceipt] = useState<ProposalReceipt>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const state = receipt?.state ?? proposal.state;

  async function decide(decision: "accept" | "decline") {
    heading.current?.focus({ preventScroll: true });
    setBusy(true);
    setFailed(false);
    try {
      const receipt = await respond({
        recordId,
        proposalId: proposal.id,
        decision,
      });
      setReceipt(receipt);
      onDecision?.(proposal.id);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="proposal" aria-label="Proposed plan change">
      <h3 ref={heading} tabIndex={-1}>
        Proposed plan change
      </h3>
      {proposal.review
        ? proposal.review.map((line) => (
            <ReviewLine key={line.label} {...line} />
          ))
        : proposal.context?.map((line) => (
            <p className="proposal-context" key={line}>
              {line}
            </p>
          ))}
      <Change change={proposal.change} />
      <p>{proposal.reason}</p>
      {state === "pending" ? (
        <>
          <div className="proposal-actions">
            <button
              className="button-primary"
              type="button"
              disabled={busy}
              onClick={() => void decide("accept")}
            >
              Accept
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void decide("decline")}
            >
              Decline
            </button>
          </div>
          {failed && (
            <p role="alert">Couldn’t confirm the decision. Please try again.</p>
          )}
        </>
      ) : (
        <p role="status">{messages[state]}</p>
      )}
    </article>
  );
}
