import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { api } from "../convex/_generated/api";
import type { IsoWeek } from "../convex/domain/isoCalendar";
import type { RecordId } from "../convex/records";
import { PlanEditor, usePlanDrafts, type PlanDrafts } from "./PlanEditor";
import { formatWeek } from "./formatSchedule";

export type Routine = FunctionReturnType<typeof api.routines.list>[number];
type Props = {
  recordId: RecordId;
  week: IsoWeek;
  currentWeek?: IsoWeek;
  drafts?: PlanDrafts;
  panel?: { open: boolean; toggle: () => void };
};
export function RoutineEditor(props: Props) {
  return <RoutinePanel key={props.recordId} {...props} />;
}

function RoutinePanel({
  recordId,
  week,
  currentWeek = week,
  drafts,
  panel,
}: Props) {
  const [expanded, setExpanded] = useState(false);
  const local = usePlanDrafts(week, true);
  const open = panel?.open ?? expanded;
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={panel?.toggle ?? (() => setExpanded(!expanded))}
      >
        Manage routines and experiments
      </button>
      {open && (
        <Templates
          recordId={recordId}
          currentWeek={currentWeek}
          week={week}
          drafts={drafts ?? local}
        />
      )}
    </>
  );
}

function Templates({
  recordId,
  currentWeek,
  week,
  drafts,
}: Required<Omit<Props, "panel">>) {
  const routines = useQuery(api.routines.list, { recordId, currentWeek });
  const update = useMutation(api.routines.update);
  const sessions = drafts.entries.filter((s) => s.target.kind === "routine");
  const editing = sessions.find((s) => s.draft);
  const [failed, setFailed] = useState(false);
  async function pause({ id, revision }: Routine) {
    setFailed(false);
    try {
      await update({ recordId, id, revision, plan: null });
    } catch {
      setFailed(true);
    }
  }
  if (!routines) return <p>Loading routines…</p>;

  return (
    <>
      {routines.length ? (
        <p>Changes affect future weeks. Existing plans stay in place.</p>
      ) : (
        <p>No actions set to repeat in future weeks.</p>
      )}
      {sessions.map(
        ({ target }) =>
          target.kind === "routine" &&
          !routines.some((row) => row.id === target.id) && (
            <PlanEditor
              key={target.id}
              missing={target}
              drafts={drafts}
              week={week}
              recordId={recordId}
            />
          ),
      )}
      {failed && (
        <p role="alert">Couldn’t pause. Check the latest plan and try again.</p>
      )}
      {routines.map((row) => (
        <div key={row.id}>
          <h4>
            {row.plan.type} · {row.paused ? "Resume in" : "Next"}{" "}
            {formatWeek(row.nextWeek)}
          </h4>
          <PlanEditor
            recordId={recordId}
            week={week}
            drafts={drafts}
            routine={row}
            disabled={!!editing}
          />
          {!row.paused &&
            !(
              editing?.target.kind === "routine" && editing.target.id === row.id
            ) && (
              <button
                type="button"
                disabled={!!editing}
                onClick={() => pause(row)}
              >
                Pause future weeks
              </button>
            )}
        </div>
      ))}
    </>
  );
}
