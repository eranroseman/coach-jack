import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { type FormEvent, type ReactElement, useId, useState } from "react";
import { api } from "../convex/_generated/api";
import { type Pillar, pillars } from "../convex/domain/actions";
import type { GoalId } from "../convex/goals";
import type { RecordId } from "../convex/records";

const pillarLabels: Record<Pillar, string> = {
  movement: "Physical activity",
  nutrition: "Nutrition",
  sleep: "Restorative sleep",
  stress: "Stress management",
  connection: "Positive social connection",
  substances: "Avoidance of risky substances",
};

export function Goals({ recordId }: { recordId: RecordId }): ReactElement {
  const heading = useId();
  const state = useQuery(api.goals.list, { recordId });
  const create = useMutation(api.goals.create);
  const focus = useMutation(api.goals.focus);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  async function save(write: () => Promise<unknown>) {
    setError(undefined);
    setSaving(true);
    try {
      await write();
    } catch (failure) {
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

  return (
    <section aria-labelledby={heading}>
      <h3 id={heading}>Lifestyle goals</h3>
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
                </li>
              ))}
            </ul>
          )}
          <form onSubmit={addGoal}>
            <label>
              Pillar
              <select
                name="goalPillar"
                defaultValue=""
                required
                disabled={saving}
              >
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
          {error && <p role="alert">{error}</p>}
        </>
      ) : (
        <p role="status">Loading goals…</p>
      )}
    </section>
  );
}
