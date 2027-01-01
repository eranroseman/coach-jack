import { useConvex, useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import {
  type FormEvent,
  type ReactElement,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { api } from "../convex/_generated/api";
import { pillars } from "../convex/domain/actions";
import type { GoalId, Goal, PausePreview } from "../convex/goals";
import type { RecordId } from "../convex/records";

import { pillarLabels } from "./formatSchedule";

export function Goals({
  recordId,
  active = true,
  focusHeading = false,
}: {
  recordId: RecordId;
  active?: boolean;
  focusHeading?: boolean;
}): ReactElement {
  const heading = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (active && focusHeading) headingRef.current?.focus();
  }, [active, focusHeading]);
  const state = useQuery(api.goals.list, active ? { recordId } : "skip");
  const create = useMutation(api.goals.create);
  const client = useConvex();
  const change = useMutation(api.goals.change);
  const [review, setReview] = useState<{
    id: GoalId;
    preview: PausePreview;
    selected: Set<string>;
  }>();
  const focus = useMutation(api.goals.focus);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  async function save(write: () => Promise<unknown>) {
    setError(undefined);
    setSaving(true);
    try {
      await write();
    } catch (failure) {
      if (failure instanceof ConvexError && failure.data === "STALE_PREVIEW") {
        setReview(undefined);
        setError(
          "Your plan or reminder times changed. Review your choices again.",
        );
        return;
      }
      setError(
        failure instanceof ConvexError && failure.data === "STALE_GOALS"
          ? "Your goals changed in another tab. Review the current goals and try again."
          : "The change couldn’t be saved. Please try again.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function addGoal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!state || saving) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const words = fields.get("goalWords");
    const pillar = pillars.find((value) => value === fields.get("goalPillar"));
    if (typeof words !== "string" || !words.trim() || !pillar) {
      setError("Choose a pillar and describe what you’d like to change.");
      return;
    }
    await save(async () => {
      await create({ recordId, words, pillar, revision: state.revision });
      form.reset();
    });
  }

  function chooseFocus(id: GoalId | null) {
    if (!state || saving) return;
    void save(() => focus({ recordId, id, revision: state.revision }));
  }

  function update(id: GoalId, status: Goal["status"]) {
    if (!state || saving) return;
    setReview(undefined);
    void save(async () => {
      if (status === "paused") {
        const preview = await client.query(api.goals.previewPause, {
          recordId,
          id,
        });
        setReview({ id, preview, selected: new Set() });
      } else await change({ recordId, id, status, revision: state.revision });
    });
  }

  function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!review || saving) return;
    const {
      id,
      preview: { revision, actions, routines, reminders },
    } = review;
    const checked = (value: string) => review.selected.has(value);
    void save(async () => {
      await change({
        recordId,
        id,
        status: "paused",
        revision,
        selected: {
          revision,
          actions: actions.filter(checked),
          routines: routines.filter(checked),
          reminders: reminders.filter(checked),
        },
      });
      setReview(undefined);
    });
  }
  return (
    <section className="week-section" aria-labelledby={heading}>
      <h3 ref={headingRef} tabIndex={-1} id={heading}>
        Lifestyle goals
      </h3>
      {state ? (
        <>
          {state.goals.length > 0 && (
            <ul>
              {state.goals.map((goal) => (
                <li key={goal.id}>
                  <p>{goal.words}</p>
                  <p>{pillarLabels[goal.pillar]}</p>
                  {goal.id === state.focusId ? (
                    <>
                      <span>Current focus</span>{" "}
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => chooseFocus(null)}
                      >
                        Clear focus
                      </button>
                    </>
                  ) : goal.status === "active" ? (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => chooseFocus(goal.id)}
                      aria-label={`Choose as focus: ${goal.words}`}
                    >
                      Choose as focus
                    </button>
                  ) : (
                    <span>{goal.status}</span>
                  )}
                  {review?.id === goal.id ? (
                    <form onSubmit={confirm}>
                      <fieldset disabled={saving}>
                        <legend>Pause {goal.words}</legend>
                        <p>
                          Leave everything unchecked to pause only this goal.
                          Pausing an action stops its reminder. Shared actions
                          and weekly check-ins stay in place.
                        </p>
                        {(["actions", "routines", "reminders"] as const).map(
                          (group) =>
                            review.preview[group].length > 0 && (
                              <fieldset key={group}>
                                <legend>
                                  {
                                    {
                                      actions: "Upcoming actions",
                                      routines: "Future repeats",
                                      reminders: "Reminders",
                                    }[group]
                                  }
                                </legend>
                                {review.preview[group].map((key) => (
                                  <label key={key}>
                                    <input
                                      type="checkbox"
                                      name={key}
                                      checked={review.selected.has(key)}
                                      onChange={(event) => {
                                        const selected = new Set(
                                          review.selected,
                                        );
                                        if (event.currentTarget.checked)
                                          selected.add(key);
                                        else selected.delete(key);
                                        setReview({ ...review, selected });
                                      }}
                                    />
                                    {review.preview.labels[key]}
                                  </label>
                                ))}
                              </fieldset>
                            ),
                        )}
                        <button type="submit">Confirm pause</button>
                        <button
                          type="button"
                          onClick={() => setReview(undefined)}
                        >
                          Cancel pause
                        </button>
                      </fieldset>
                    </form>
                  ) : (
                    <>
                      {goal.status === "active" ? (
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => update(goal.id, "paused")}
                        >
                          Pause goal
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => update(goal.id, "active")}
                        >
                          Reactivate goal
                        </button>
                      )}
                      {goal.status !== "achieved" && (
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => update(goal.id, "achieved")}
                        >
                          Mark achieved
                        </button>
                      )}
                      {goal.status !== "retired" && (
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => update(goal.id, "retired")}
                        >
                          Retire goal
                        </button>
                      )}
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
          {error && <p role="alert">{error}</p>}
        </>
      ) : (
        <p role="status">Loading goals…</p>
      )}
      <form hidden={!state} onSubmit={addGoal}>
        <label>
          Pillar
          <select name="goalPillar" defaultValue="" required disabled={saving}>
            <option value="" disabled>
              Choose a pillar
            </option>
            {pillars.map((pillar) => (
              <option key={pillar} value={pillar}>
                {pillarLabels[pillar]}
              </option>
            ))}
          </select>
        </label>
        <label>
          What would you like to change?
          <input name="goalWords" type="text" required disabled={saving} />
        </label>
        <button type="submit" disabled={saving}>
          Add goal
        </button>
      </form>
    </section>
  );
}
