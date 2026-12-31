import { matchFor } from "../convex/domain/weeklyCounts";
import { weekBounds, weekOf } from "../convex/domain/isoCalendar";
import { pillarLabels } from "./formatSchedule";
import { ActionFields } from "./ActionFields";
import { describeCriteria } from "../convex/domain/actions";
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
  const range = draft.basis && weekBounds(draft.basis.week);
  const id = useId();
  const [keys, setKeys] = useState(() => activities.map((_, index) => index));
  const changed = useRef<HTMLFieldSetElement>(null);
  const discard = useRef<HTMLButtonElement>(null);
  const conflictKey = conflict === undefined ? undefined : keys[conflict];
  useLayoutEffect(() => {
    const target = changed.current;
    if (
      conflictKey !== undefined &&
      target &&
      !document.hidden &&
      !target.closest("[hidden]")
    )
      target.focus();
  }, [conflictKey]);
  const invalidFields = activities.map(({ type, date, week, minutes }) => ({
    type: !type.trim(),
    date: date === null ? !week : !date,
    minutes:
      minutes != null && (!Number.isSafeInteger(minutes) || minutes <= 0),
  }));
  const invalid =
    !activities.length ||
    invalidFields.some(({ type, date, minutes }) => type || date || minutes);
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
          const replace = (next: typeof row) => {
            if (
              row.matches &&
              (next.type !== row.type ||
                next.pillar !== row.pillar ||
                next.week !== row.week ||
                next.date !== row.date)
            )
              next = { ...next, matches: [] };
            onChange({
              ...draft,
              activities: activities.map((item, i) =>
                i === index ? next : item,
              ),
            });
          };
          const edit = (patch: Partial<Omit<typeof row, "week" | "date">>) =>
            replace({ ...row, ...patch });
          const { planned } = row;
          const rowId = `${id}-${keys[index]}`;
          const invalidRow = invalidFields[index];
          const typeError = invalidRow.type ? `${rowId}-type-error` : undefined;
          const dateError = invalidRow.date ? `${rowId}-date-error` : undefined;
          const minutesError = invalidRow.minutes
            ? `${rowId}-minutes-error`
            : undefined;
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
                  This match changed. Correct the pillar, activity type or
                  timing, or remove the match.
                </p>
              )}
              <label>
                Activity type
                <input
                  name="type"
                  required
                  disabled={locked}
                  maxLength={ACTIVITY_TEXT_MAX_LENGTH}
                  aria-invalid={invalidRow.type || undefined}
                  aria-describedby={typeError}
                  value={row.type}
                  onInput={(e) => edit({ type: e.currentTarget.value })}
                />
              </label>
              {typeError && (
                <p id={typeError} role="alert">
                  Enter an activity type, such as Walk.
                </p>
              )}
              <ActionFields
                value={row}
                onChange={(next) =>
                  replace({
                    ...next,
                    match: row.match,
                    planned,
                    matches: row.matches,
                  })
                }
                locked={locked}
                earliestDate={range?.start}
                latestDate={range?.end}
                invalidDate={invalidRow.date}
                dateError={dateError}
              />
              {dateError && (
                <p id={dateError} role="alert">
                  Enter the date you completed this activity.
                </p>
              )}
              <label>
                Minutes (optional)
                <input
                  name="minutes"
                  type="number"
                  min="1"
                  step="1"
                  disabled={locked}
                  aria-invalid={invalidRow.minutes || undefined}
                  aria-describedby={minutesError}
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
              {minutesError && (
                <p id={minutesError} role="alert">
                  Enter a positive whole number of minutes, or leave it blank.
                </p>
              )}
              {(["start", "intensity", "notes"] as const).map((field) => {
                if (
                  field === "intensity" &&
                  (row.pillar ?? "movement") !== "movement"
                )
                  return null;
                const fieldId = `${rowId}-${field}`;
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
              {draft.choices?.map((choice) => {
                if (row.match) return null;
                const week = row.date ? weekOf(row.date) : row.week;
                if (choice.week && choice.week !== week) return null;
                const match =
                  week &&
                  matchFor(
                    { pillar: row.pillar, type: row.type, week },
                    choice,
                  );
                const selected = row.matches ?? [];
                const checked = selected.some(
                  (m) => m.plannedId === choice.plannedId,
                );
                if (!match && !checked) return null;
                const plan = choice.planned;
                return (
                  <label key={choice.plannedId}>
                    <input
                      type="checkbox"
                      name="match"
                      checked={checked}
                      onChange={() =>
                        edit({
                          matches:
                            checked || !match
                              ? selected.filter(
                                  (m) => m.plannedId !== choice.plannedId,
                                )
                              : [...selected, match],
                        })
                      }
                    />
                    {match && match.decision.basis === "shared"
                      ? "Also count toward"
                      : "Match"}{" "}
                    {[
                      plan.type,
                      pillarLabels[plan.pillar],
                      plan.times === 1 ? "Once" : `${plan.times} times`,
                      plan.date,
                      plan.localTime,
                      plan.schedule,
                      describeCriteria(plan.criteria),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </label>
                );
              })}
              {row.matches?.length ? (
                <p>
                  Fallback and substitution credit require separate
                  confirmation.
                </p>
              ) : null}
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
                          describeCriteria(planned.criteria),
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
                    onClick={({ currentTarget }) => {
                      if (document.activeElement === currentTarget)
                        currentTarget.closest("fieldset")?.focus();
                      edit({ match: undefined, planned: undefined });
                    }}
                  >
                    Remove match
                  </button>
                </>
              )}
              <button
                type="button"
                disabled={locked}
                onClick={({ currentTarget }) => {
                  const row = currentTarget.closest("fieldset");
                  if (row?.contains(document.activeElement)) {
                    const next = row.nextElementSibling;
                    const previous = row.previousElementSibling;
                    if (next instanceof HTMLFieldSetElement) next.focus();
                    else if (previous instanceof HTMLFieldSetElement)
                      previous.focus();
                    else discard.current?.focus();
                  }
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
        <p className="action-status" role="status">
          {!activities.length &&
            "No activities remain. Discard this draft to return to the message box."}
        </p>
        <div className="activity-actions">
          <button
            type="submit"
            disabled={locked || invalid || conflict !== undefined}
          >
            Save activity
          </button>
          <button
            ref={discard}
            type="button"
            disabled={locked}
            onClick={onDiscard}
          >
            Discard draft
          </button>
        </div>
      </form>
    </section>
  );
}
