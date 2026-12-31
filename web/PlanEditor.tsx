import { pillarLabels } from "./formatSchedule";
import { useMutation, useQuery } from "convex/react";
import { useState, type FormEvent } from "react";
import { api } from "../convex/_generated/api";
import { pillars, type Criteria, type Pillar } from "../convex/domain/actions";
import { weekBounds, type IsoWeek } from "../convex/domain/isoCalendar";
import type { PlannedDraft } from "../convex/domain/outcomes";
import type { PlanChange } from "../convex/planChanges";
import type { RecordId } from "../convex/records";
import type { WeekOverview } from "../convex/weekly";

type Item = WeekOverview["planned"][number];
type Props = {
  recordId: RecordId;
  week: IsoWeek;
  summary?: WeekOverview;
  item?: Item;
};

export function PlanEditor({ recordId, week, summary, item }: Props) {
  if (!summary) return <StandaloneEditor recordId={recordId} week={week} />;
  return (
    <Editor recordId={recordId} week={week} summary={summary} item={item} />
  );
}

function StandaloneEditor({ recordId, week }: Props) {
  const summary = useQuery(api.weekly.overview, {
    recordId,
    week,
    asOf: weekBounds(week).start,
  });
  return summary ? (
    <Editor key={week} recordId={recordId} week={week} summary={summary} />
  ) : (
    <p>Loading plan…</p>
  );
}

function Editor({
  recordId,
  week,
  summary,
  item,
}: Props & { summary: WeekOverview }) {
  const [draft, setDraft] = useState<{ revision: number; item?: Item }>();
  const [saved, setSaved] = useState(false);
  return draft ? (
    <PlanForm
      recordId={recordId}
      week={week}
      summary={summary}
      item={draft.item}
      revision={draft.revision}
      close={(saved) => {
        setDraft(undefined);
        setSaved(saved);
      }}
    />
  ) : (
    <>
      <button
        type="button"
        aria-label={item ? `Edit plan for ${item.type}` : undefined}
        onClick={() => setDraft({ revision: summary.revision, item })}
      >
        {item ? "Edit plan" : "Plan an action"}
      </button>
      {saved && <p role="status">Plan saved</p>}
    </>
  );
}

function Measure({
  initial,
  movement,
  prefix = "",
}: {
  initial?: Criteria;
  movement: boolean;
  prefix?: string;
}) {
  const [kind, setKind] = useState<Criteria["kind"]>(initial?.kind ?? "done");
  return (
    <>
      <label>
        Completion
        <select
          name={`${prefix}kind`}
          value={kind}
          onChange={(e) => setKind(e.target.value as Criteria["kind"])}
        >
          <option value="done">Doing the action</option>
          <option value="minutes">Minutes</option>
          {movement && <option value="strength">Strength training</option>}
        </select>
      </label>
      {kind === "minutes" && (
        <>
          <label>
            Minutes
            <input
              name={`${prefix}minutes`}
              type="number"
              min="1"
              required
              defaultValue={
                initial?.kind === "minutes" ? initial.minutes : undefined
              }
            />
          </label>
          {movement && (
            <label>
              Intensity (optional)
              <input
                name={`${prefix}intensity`}
                defaultValue={
                  initial?.kind === "minutes" ? initial.intensity : undefined
                }
              />
            </label>
          )}
        </>
      )}
      {kind === "strength" && (
        <>
          <label>
            Sets
            <input
              name={`${prefix}sets`}
              type="number"
              min="1"
              required
              defaultValue={
                initial?.kind === "strength" ? initial.sets : undefined
              }
            />
          </label>
          <label>
            Reps per set
            <input
              name={`${prefix}reps`}
              type="number"
              min="1"
              required
              defaultValue={
                initial?.kind === "strength" ? initial.reps : undefined
              }
            />
          </label>
        </>
      )}
    </>
  );
}

function PlanForm({
  recordId,
  week,
  item,
  summary,
  revision,
  close,
}: Props & {
  summary: WeekOverview;
  revision: number;
  close: (saved: boolean) => void;
}) {
  const goals = useQuery(api.goals.list, { recordId });
  const apply = useMutation(api.planChanges.apply);
  const [pillar, setPillar] = useState<Pillar>(item?.pillar ?? "movement");
  const [times, setTimes] = useState(item?.times ?? 1);
  const [fallback, setFallback] = useState(!!item?.fallback);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const stale = revision !== summary.revision;
  const { start, end } = weekBounds(week);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || stale || !goals) return;
    const data = new FormData(event.currentTarget);
    const read = (name: string) => String(data.get(name) ?? "").trim();
    function measure(prefix = ""): Criteria {
      switch (read(`${prefix}kind`)) {
        case "strength":
          return {
            kind: "strength",
            sets: Number(read(`${prefix}sets`)),
            reps: Number(read(`${prefix}reps`)),
          };
        case "minutes":
          return {
            kind: "minutes",
            minutes: Number(read(`${prefix}minutes`)),
            intensity: read(`${prefix}intensity`) || undefined,
          };
        default:
          return { kind: "done" };
      }
    }
    const activity: PlannedDraft = {
      pillar,
      type: read("type"),
      times,
      criteria: measure(),
      date: read("date") || null,
      localTime: read("localTime") || undefined,
      schedule: read("schedule"),
      hopedFor: read("hopedFor") || undefined,
      goalIds: goals.goals
        .filter((goal) => data.has(goal.id))
        .map((goal) => goal.id),
      fallback: fallback
        ? {
            condition: read("condition"),
            type: read("alternate"),
            criteria: measure("alternate"),
          }
        : undefined,
    };
    const change: PlanChange = item
      ? {
          kind: "reviseActivity",
          plannedId: item.id,
          patch: {
            ...activity,
            localTime: activity.localTime ?? null,
            hopedFor: activity.hopedFor ?? null,
            fallback: activity.fallback ?? null,
          },
        }
      : summary.hasPlan
        ? { kind: "addActivity", week, activity }
        : { kind: "createWeek", week, activities: [activity] };
    setSaving(true);
    setFailed(false);
    try {
      await apply({ recordId, change, revision });
      close(true);
    } catch {
      setFailed(true);
      setSaving(false);
    }
  }
  return (
    <form aria-label="Plan an action" onSubmit={submit}>
      <fieldset disabled={saving}>
        <legend>{item ? "Edit action" : "New action"}</legend>
        <label>
          Pillar
          <select
            value={pillar}
            onChange={(event) => setPillar(event.target.value as Pillar)}
          >
            {pillars.map((value) => (
              <option key={value} value={value}>
                {pillarLabels[value]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Action
          <input required name="type" defaultValue={item?.type} />
        </label>
        <label>
          Times this week
          <input
            type="number"
            name="times"
            min="1"
            required
            defaultValue={item?.times ?? 1}
            onInput={(event) => setTimes(event.currentTarget.valueAsNumber)}
          />
        </label>
        {times > 1 ? (
          <p>Day flexible for multiple occasions</p>
        ) : (
          <label>
            Day (optional)
            <input
              name="date"
              type="date"
              min={item ? undefined : start}
              max={item ? undefined : end}
              defaultValue={item?.date ?? ""}
            />
          </label>
        )}
        <label>
          Time (optional)
          <input name="localTime" type="time" defaultValue={item?.localTime} />
        </label>
        <label>
          Schedule (optional)
          <input name="schedule" defaultValue={item?.schedule} />
        </label>
        <Measure
          key={pillar}
          initial={pillar === item?.pillar ? item.criteria : undefined}
          movement={pillar === "movement"}
        />
        <label>
          What do you hope for? (optional)
          <input name="hopedFor" defaultValue={item?.hopedFor} />
        </label>
        {goals?.goals
          .filter((goal) => goal.status === "active")
          .map((goal) => (
            <label key={goal.id}>
              <input
                type="checkbox"
                name={goal.id}
                defaultChecked={item?.goalIds.includes(goal.id)}
              />
              Supports {goal.words}
            </label>
          ))}
        <label>
          <input
            type="checkbox"
            checked={fallback}
            onChange={(e) => setFallback(e.target.checked)}
          />
          Include a fallback
        </label>
        {fallback && (
          <fieldset>
            <legend>Fallback</legend>
            <label>
              If
              <input
                name="condition"
                required
                defaultValue={item?.fallback?.condition}
              />
            </label>
            <label>
              Try
              <input
                name="alternate"
                required
                defaultValue={item?.fallback?.type}
              />
            </label>
            <Measure
              prefix="alternate"
              key={pillar}
              initial={
                pillar === item?.pillar ? item.fallback?.criteria : undefined
              }
              movement={pillar === "movement"}
            />
          </fieldset>
        )}
        {stale ? (
          <p role="alert">The plan changed. Cancel and reopen to review it.</p>
        ) : (
          failed && (
            <p role="alert">Couldn’t save. Check the action and try again.</p>
          )
        )}
        <div className="activity-actions">
          <button type="submit" disabled={stale || !goals}>
            Save plan
          </button>
          <button type="button" onClick={() => close(false)}>
            Cancel
          </button>
        </div>
      </fieldset>
    </form>
  );
}
