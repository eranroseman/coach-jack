import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { api } from "../convex/_generated/api";
import type { IsoWeek } from "../convex/domain/isoCalendar";
import type { RecordId } from "../convex/records";
import { PlanForm } from "./PlanEditor";
import { formatWeek } from "./formatSchedule";

export type Routine = FunctionReturnType<typeof api.routines.list>[number];
export function RoutineEditor({
  recordId,
  week,
}: {
  recordId: RecordId;
  week: IsoWeek;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        Manage routines and experiments
      </button>
      {open && <Templates key={week} recordId={recordId} currentWeek={week} />}
    </>
  );
}

function Templates({
  recordId,
  currentWeek,
}: {
  recordId: RecordId;
  currentWeek: IsoWeek;
}) {
  const routines = useQuery(api.routines.list, { recordId, currentWeek });
  const update = useMutation(api.routines.update);
  const [editing, setEditing] = useState<Routine>();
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
  if (!routines.length) return <p>No actions set to repeat in future weeks.</p>;
  return (
    <>
      <p>Changes affect future weeks. Existing plans stay in place.</p>
      {failed && (
        <p role="alert">Couldn’t pause. Check the latest plan and try again.</p>
      )}
      {routines.map((row) => (
        <div key={row.id}>
          <h4>
            {row.plan.type} · {row.paused ? "Resume in" : "Next"}{" "}
            {formatWeek(row.nextWeek)}
          </h4>
          {editing?.id === row.id ? (
            <PlanForm
              recordId={recordId}
              week={editing.nextWeek}
              routine={row}
              revision={editing.revision}
              close={() => setEditing(undefined)}
            />
          ) : (
            <>
              <button
                type="button"
                disabled={!!editing}
                onClick={() => setEditing(row)}
              >
                {row.paused ? "Edit and resume" : "Change future weeks"}
              </button>
              {!row.paused && (
                <button
                  type="button"
                  disabled={!!editing}
                  onClick={() => pause(row)}
                >
                  Pause future weeks
                </button>
              )}
            </>
          )}
        </div>
      ))}
    </>
  );
}
