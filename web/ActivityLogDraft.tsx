import type { FunctionReturnType } from "convex/server";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { api } from "../convex/_generated/api";
import { ACTIVITY_TEXT_MAX_LENGTH } from "../convex/domain/activityLimits";

type Reply = FunctionReturnType<typeof api.coach.sendTurn>;
type Draft = NonNullable<Reply["draft"]>;
type Props = {
  draft: Draft;
  locked: boolean;
  conflict?: number;
  onChange(next: Draft): void;
  onSave(): void;
  onDiscard(): void;
};

export function ActivityLogDraft({
  draft,
  locked,
  conflict,
  onChange,
  onSave,
  onDiscard,
}: Props): React.JSX.Element {
  const { activities } = draft;
  const id = useId();
  const [keys, setKeys] = useState(() => activities.map((_, index) => index));
  const changed = useRef<HTMLFieldSetElement>(null);
  useLayoutEffect(() => {
    const target = changed.current;
    if (
      conflict !== undefined &&
      target &&
      !document.hidden &&
      !target.closest("[hidden]")
    )
      target.focus();
  }, [conflict]);
  const invalid =
    !activities.length ||
    activities.some(
      ({ type, date, minutes }) =>
        !type.trim() ||
        !date ||
        (minutes !== null && (!Number.isSafeInteger(minutes) || minutes <= 0)),
    );
  return (
    <section aria-label="Activity log draft" className="activity-log-draft">
      <h3>Activity log draft</h3>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (
            !invalid &&
            !locked &&
            conflict === undefined &&
            event.currentTarget.reportValidity()
          )
            onSave();
        }}
      >
        {activities.map((row, index) => {
          const edit = (patch: Partial<typeof row>) =>
            onChange({
              ...draft,
              activities: activities.map((item, i) =>
                i === index ? { ...item, ...patch } : item,
              ),
            });
          const { planned } = row;
          return (
            <fieldset
              key={keys[index]}
              ref={index === conflict ? changed : undefined}
              tabIndex={-1}
              disabled={locked}
            >
              <legend>Activity {index + 1}</legend>
              {index === conflict && (
                <p role="alert">
                  This match changed. Correct the activity type or date, or
                  remove the match.
                </p>
              )}
              <label>
                Activity type
                <input
                  name="type"
                  required
                  disabled={locked}
                  maxLength={ACTIVITY_TEXT_MAX_LENGTH}
                  value={row.type}
                  onInput={(e) => edit({ type: e.currentTarget.value })}
                />
              </label>
              <label>
                Date
                <input
                  name="date"
                  type="date"
                  required
                  disabled={locked}
                  value={row.date}
                  onInput={(e) => edit({ date: e.currentTarget.value })}
                />
              </label>
              <label>
                Minutes (optional)
                <input
                  name="minutes"
                  type="number"
                  min="1"
                  step="1"
                  disabled={locked}
                  value={row.minutes ?? ""}
                  onInput={(e) =>
                    edit({
                      minutes:
                        e.currentTarget.value === ""
                          ? null
                          : e.currentTarget.valueAsNumber,
                    })
                  }
                />
              </label>
              {(["start", "intensity", "notes"] as const).map((field) => {
                const fieldId = `${id}-${keys[index]}-${field}`;
                const Field = field === "notes" ? "textarea" : "input";
                return (
                  <label key={field} htmlFor={fieldId}>
                    {field === "start"
                      ? "Start"
                      : field === "intensity"
                        ? "Intensity"
                        : "Notes"}{" "}
                    (optional)
                    <Field
                      id={fieldId}
                      name={field}
                      disabled={locked}
                      maxLength={ACTIVITY_TEXT_MAX_LENGTH}
                      value={row[field] ?? ""}
                      onInput={(e) =>
                        edit({ [field]: e.currentTarget.value || undefined })
                      }
                    />
                  </label>
                );
              })}
              {row.match && (
                <>
                  <p>
                    Ordinary attempt
                    {planned && (
                      <>
                        {" "}
                        ·{" "}
                        {[
                          planned.type,
                          planned.date,
                          planned.localTime,
                          planned.schedule,
                          `${planned.minutes} minutes`,
                          planned.intensity,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </>
                    )}
                    . Fallback and substitution credit require separate
                    confirmation.
                  </p>
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() =>
                      edit({ match: undefined, planned: undefined })
                    }
                  >
                    Remove match
                  </button>
                </>
              )}
              <button
                type="button"
                disabled={locked}
                onClick={() => {
                  setKeys(keys.filter((_, i) => i !== index));
                  onChange({
                    ...draft,
                    activities: activities.filter((_, i) => i !== index),
                  });
                }}
              >
                Remove activity {index + 1}
              </button>
            </fieldset>
          );
        })}
        <div className="activity-actions">
          <button
            type="submit"
            disabled={locked || invalid || conflict !== undefined}
          >
            Save activity
          </button>
          <button type="button" disabled={locked} onClick={onDiscard}>
            Discard draft
          </button>
        </div>
      </form>
    </section>
  );
}
