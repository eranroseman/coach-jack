import type { Routine } from "./RoutineEditor";
import { topicLabels, formatWeek } from "./formatSchedule";
import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { api } from "../convex/_generated/api";
import { pillars, type Criteria, type Pillar } from "../convex/domain/actions";
import { weekBounds, type IsoWeek } from "../convex/domain/isoCalendar";
import type { PlannedDraft } from "../convex/domain/outcomes";
import type { PlanChange } from "../convex/planChanges";
import type { RecordId } from "../convex/records";
import type { WeekOverview } from "../convex/weekly";

type Item = WeekOverview["planned"][number];
type PlanDraftTarget = { week: IsoWeek } & (
  | { kind: "new" }
  | { kind: "occurrence"; id: WeekOverview["planned"][number]["id"] }
  | { kind: "routine"; id: Routine["id"] }
);
type Section = "timing" | "criteria" | "goalsAndFallback";
type PlanDraftFields = {
  openSections?: ReadonlySet<Section>;
  pillar: Pillar;
  values: Readonly<Record<string, string>>;
  checked: ReadonlySet<string>;
};
type PlanDraft = { revision: number; fields: PlanDraftFields };
type Version = PlanDraft & { expectedWeek: IsoWeek };
type Session = {
  target: PlanDraftTarget;
  draft?: Version;
  references: Version[];
  rejectedField?: string;
  status?: "saving" | "failed" | "waiting" | "saved";
};
function key(target: PlanDraftTarget) {
  return [
    target.week,
    target.kind,
    target.kind === "new" ? "" : target.id,
  ].join("-");
}

export function usePlanDrafts(
  week: IsoWeek,
  active: boolean,
  pin?: () => void,
) {
  const [sessions, setSessions] = useState(() => new Map<string, Session>());
  const focus = useRef<{ target: PlanDraftTarget; field: boolean } | null>(
    null,
  );
  useLayoutEffect(() => {
    const request = focus.current;
    focus.current = null;
    if (!request || !active || request.target.week !== week) return;
    const element = document.getElementById(
      `${request.field ? "pillar" : "open"}-${key(request.target)}`,
    );
    (element ?? document.getElementById("week-plan"))?.focus();
  });
  function put(session: Session, destination?: "field" | "opener") {
    if (destination)
      focus.current = {
        target: session.target,
        field: destination === "field",
      };
    if (destination === "field") pin?.();
    setSessions((previous) => {
      const next = new Map(previous);
      if (session.draft || session.references.length || session.status)
        next.set(key(session.target), session);
      else next.delete(key(session.target));
      return next;
    });
  }
  const entries = [...sessions.values()].filter((s) => s.target.week === week);
  useLayoutEffect(() => {
    if (!active) return;
    for (const session of entries) {
      if (session.status !== "failed" || !session.rejectedField) continue;
      const id = key(session.target);
      const form = document.getElementById(`pillar-${id}`)?.closest("form");
      const field = form?.elements.namedItem(session.rejectedField);
      if (!(field instanceof HTMLInputElement) || field.matches(":disabled"))
        continue;
      field.focus();
      if (document.activeElement !== field) continue;
      // A changed revision may have replaced this draft in the same layout pass.
      setSessions((previous) =>
        previous.get(id) === session
          ? new Map(previous).set(id, { ...session, rejectedField: undefined })
          : previous,
      );
    }
  });
  return {
    entries,
    put,
    get: (target: PlanDraftTarget) => sessions.get(key(target)),
  };
}
export type PlanDrafts = ReturnType<typeof usePlanDrafts>;

function initialFields(
  week: IsoWeek,
  item?: Item | Routine["plan"],
): PlanDraftFields {
  const checked = new Set<string>(item?.goalIds);
  if (item?.fallback) checked.add("fallback");
  const repeat = item?.repeat;
  if (repeat?.kind === "routine" && repeat.ongoing) checked.add("ongoing");
  const values: Record<string, string> = {
    type: item?.type ?? "",
    times: String(item?.times ?? 1),
    date: item?.date ?? "",
    localTime: item?.localTime ?? "",
    schedule: item?.schedule ?? "",
    hopedFor: item?.hopedFor ?? "",
    repeat: repeat?.kind ?? "once",
    cue: repeat?.kind === "routine" ? (repeat.cue ?? "") : "",
    through:
      repeat?.kind === "experiment" ? repeat.through : weekBounds(week).end,
    notice: repeat?.kind === "experiment" ? repeat.notice : "",
    condition: item?.fallback?.condition ?? "",
    alternate: item?.fallback?.type ?? "",
  };
  function measure(criteria?: Criteria, prefix = "") {
    values[`${prefix}kind`] = criteria?.kind ?? "done";
    if (criteria?.kind === "minutes") {
      values[`${prefix}minutes`] = String(criteria.minutes);
      values[`${prefix}intensity`] = criteria.intensity ?? "";
    }
    if (criteria?.kind === "strength") {
      values[`${prefix}sets`] = String(criteria.sets);
      values[`${prefix}reps`] = String(criteria.reps);
    }
  }
  measure(item?.criteria);
  measure(item?.fallback?.criteria, "alternate");
  const openSections = new Set<Section>();
  if (values.date || values.localTime || values.schedule || repeat)
    openSections.add("timing");
  if (values.kind !== "done") openSections.add("criteria");
  if (item?.goalIds.length || item?.fallback || values.hopedFor)
    openSections.add("goalsAndFallback");
  return { pillar: item?.pillar ?? "movement", checked, values, openSections };
}

type Props = {
  recordId: RecordId;
  week: IsoWeek;
  summary?: WeekOverview;
  item?: Item;
  routine?: Routine;
  drafts?: PlanDrafts;
  missing?: PlanDraftTarget;
  disabled?: boolean;
};

export function PlanEditor(props: Props) {
  if (props.drafts) return <Editor {...props} drafts={props.drafts} />;
  return (
    <StandaloneEditor key={`${props.recordId}-${props.week}`} {...props} />
  );
}
function StandaloneEditor(props: Props) {
  const { recordId, week } = props;
  const drafts = usePlanDrafts(week, true);
  const loaded = useQuery(
    api.weekly.overview,
    props.summary ? "skip" : { recordId, week, asOf: weekBounds(week).start },
  );
  const summary = props.summary ?? loaded;
  return summary ? (
    <Editor {...props} summary={summary} drafts={drafts} />
  ) : (
    <p>Loading plan…</p>
  );
}

function Editor({
  recordId,
  week,
  summary,
  item,
  routine,
  drafts,
  missing,
  disabled,
}: Props & { drafts: PlanDrafts }) {
  const target: PlanDraftTarget =
    missing ??
    (routine
      ? { kind: "routine", id: routine.id, week }
      : item
        ? { kind: "occurrence", id: item.id, week }
        : { kind: "new", week });
  const session = drafts.get(target) ?? { target, references: [] };
  const { draft, references, status } = session;
  const expectedWeek = routine?.nextWeek ?? week;
  const revision = routine?.revision ?? summary?.revision;
  const changed =
    draft &&
    (draft.revision !== revision || draft.expectedWeek !== expectedWeek);
  const waiting = status === "waiting";
  const fresh = () => ({
    revision: revision!,
    expectedWeek,
    fields: initialFields(expectedWeek, routine?.plan ?? item),
  });
  // A subscription can arrive before the mutation resolves. Let a successful save
  // clear its own draft, and wait for a new snapshot after a rejected revision.
  useLayoutEffect(() => {
    if (!draft || status === "saving" || (!changed && !missing)) return;
    drafts.put(
      {
        target,
        references: waiting ? references : [...references, draft],
        draft: missing ? undefined : fresh(),
      },
      missing && document.activeElement === document.body
        ? "opener"
        : undefined,
    );
  });
  function close(saved: boolean) {
    drafts.put(
      {
        target,
        references: saved ? [] : references,
        status: saved ? "saved" : undefined,
      },
      "opener",
    );
  }
  return (
    <>
      {references.length > 0 && (
        <>
          <p role="alert">
            {missing
              ? "This action is no longer available."
              : waiting
                ? "The plan changed. Waiting for the latest version."
                : "The plan changed. Compare your draft with the latest version."}
          </p>
          {references.map((reference) => (
            <Reference
              key={`${reference.revision}-${reference.expectedWeek}`}
              recordId={recordId}
              draft={reference}
            />
          ))}
          <button
            type="button"
            disabled={status === "saving"}
            onClick={() =>
              drafts.put(
                waiting
                  ? { target, references: [] }
                  : { ...session, references: [] },
                draft && !waiting ? "field" : "opener",
              )
            }
          >
            Discard draft
          </button>
        </>
      )}
      {!missing &&
        (draft ? (
          !waiting && (
            <PlanForm
              key={`${draft.revision}-${draft.expectedWeek}`}
              recordId={recordId}
              week={draft.expectedWeek}
              summary={summary}
              item={item}
              routine={routine}
              draft={draft}
              fieldId={`pillar-${key(target)}`}
              saving={status === "saving"}
              failed={status === "failed"}
              updateDraft={(fields) =>
                drafts.put({ ...session, draft: { ...draft, fields } })
              }
              pending={() => drafts.put({ ...session, status: "saving" })}
              fail={(stale, fields, rejectedField) =>
                drafts.put(
                  stale
                    ? {
                        ...session,
                        references: [...references, draft],
                        status: "waiting",
                      }
                    : {
                        ...session,
                        draft: { ...draft, fields },
                        status: "failed",
                        rejectedField,
                      },
                )
              }
              close={close}
            />
          )
        ) : (
          <>
            <button
              id={`open-${key(target)}`}
              type="button"
              disabled={disabled}
              aria-label={item ? `Edit plan for ${item.type}` : undefined}
              onClick={() =>
                drafts.put({ target, references, draft: fresh() }, "field")
              }
            >
              {routine
                ? routine.paused
                  ? "Edit and resume"
                  : "Change future weeks"
                : item
                  ? "Edit plan"
                  : "Plan an action"}
            </button>
            {status === "saved" && <p role="status">Plan saved</p>}
          </>
        ))}
    </>
  );
}

function Reference({
  recordId,
  draft,
}: {
  recordId: RecordId;
  draft: Version;
}) {
  const goals = useQuery(api.goals.list, { recordId });
  const { values, checked, pillar } = draft.fields;
  function completion(prefix = "") {
    switch (values[`${prefix}kind`]) {
      case "minutes":
        return [
          `${values[`${prefix}minutes`] ?? ""} minutes`,
          pillar === "movement" && values[`${prefix}intensity`],
        ]
          .filter(Boolean)
          .join(" · ");
      case "strength":
        return `${values[`${prefix}sets`] ?? ""} sets · ${values[`${prefix}reps`] ?? ""} reps per set`;
      default:
        return "Doing the action";
    }
  }
  return (
    <section aria-label="Unsaved draft">
      <h4>Unsaved draft · {formatWeek(draft.expectedWeek)}</h4>
      <p>
        {topicLabels[pillar]} · {values.type} · {values.times} times
      </p>
      <p>
        {[
          Number(values.times) > 1 ? "Day flexible" : values.date,
          values.localTime,
          values.schedule,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {values.hopedFor && <p>Hoped for · {values.hopedFor}</p>}
      {values.repeat === "routine" && (
        <p>
          Routine · {values.cue} {checked.has("ongoing") && "· Every week"}
        </p>
      )}
      {values.repeat === "experiment" && (
        <p>
          Experiment through {values.through} · {values.notice}
        </p>
      )}
      <p>{completion()}</p>
      {goals?.goals
        .filter((g) => checked.has(g.id))
        .map((g) => (
          <p key={g.id}>Supports {g.words}</p>
        ))}
      {checked.has("fallback") && (
        <p>
          Fallback · If {values.condition}, try {values.alternate} ·{" "}
          {completion("alternate")}
        </p>
      )}
    </section>
  );
}
// Native number inputs expose incomplete edits such as "1e" as an empty
// string. Keep the text until submit and request a numeric keyboard on phones.
const positiveIntegerInput = {
  type: "text",
  inputMode: "numeric",
  pattern: "0*[1-9][0-9]*",
  title: "Enter a whole number greater than zero.",
  required: true,
} as const;

function Measure({
  values,
  movement,
  prefix = "",
}: {
  values: PlanDraftFields["values"];
  movement: boolean;
  prefix?: string;
}) {
  const kind = values[`${prefix}kind`];
  return (
    <>
      <label>
        Completion
        <select name={`${prefix}kind`} defaultValue={kind}>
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
              {...positiveIntegerInput}
              defaultValue={values[`${prefix}minutes`]}
            />
          </label>
          {movement && (
            <label>
              Intensity (optional)
              <input
                name={`${prefix}intensity`}
                defaultValue={values[`${prefix}intensity`]}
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
              {...positiveIntegerInput}
              defaultValue={values[`${prefix}sets`]}
            />
          </label>
          <label>
            Reps per set
            <input
              name={`${prefix}reps`}
              {...positiveIntegerInput}
              defaultValue={values[`${prefix}reps`]}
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
  item: occurrence,
  routine,
  summary,
  draft,
  fieldId,
  saving,
  failed,
  updateDraft,
  pending,
  fail,
  close,
}: Props & {
  draft: Version;
  fieldId: string;
  saving: boolean;
  failed: boolean;
  updateDraft: (fields: PlanDraftFields) => void;
  pending: () => void;
  fail: (
    stale: boolean,
    fields: PlanDraftFields,
    rejectedField?: string,
  ) => void;
  close: (saved: boolean) => void;
}) {
  const { revision, fields } = draft;
  const { values, checked, pillar } = fields;
  const repeat = values.repeat;
  const times = Number(values.times);
  const fallback = checked.has("fallback");
  const item = routine?.plan ?? occurrence;
  const update = useMutation(api.routines.update);
  const goals = useQuery(api.goals.list, { recordId });
  const apply = useMutation(api.planChanges.apply);
  function withSection(section: Section, open: boolean) {
    const openSections = new Set(fields.openSections);
    if (open) openSections.add(section);
    else openSections.delete(section);
    return { ...fields, openSections };
  }
  function disclosure(section: Section) {
    const open = fields.openSections?.has(section) ?? false;
    return {
      open,
      "data-section": section,
      onToggle: (event: React.SyntheticEvent<HTMLDetailsElement>) => {
        const next = event.currentTarget.open;
        if (next !== open) updateDraft(withSection(section, next));
      },
    };
  }
  function change(field: HTMLInputElement | HTMLSelectElement) {
    const { name, value } = field;
    if (name === "pillar") {
      const next = { ...values };
      if (value !== "movement") {
        if (next.kind === "strength") next.kind = "done";
        if (next.alternatekind === "strength") next.alternatekind = "done";
      }
      updateDraft({ ...fields, pillar: value as Pillar, values: next });
    } else if (field.type === "checkbox" && "checked" in field) {
      const next = new Set(checked);
      if (field.checked) next.add(name);
      else next.delete(name);
      updateDraft({ ...fields, checked: next });
    } else updateDraft({ ...fields, values: { ...values, [name]: value } });
  }
  const { start, end } = weekBounds(week);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !goals) return;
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
    if (!occurrence && repeat === "routine")
      activity.repeat = {
        kind: "routine",
        cue: read("cue") || undefined,
        ongoing: !!routine || data.has("ongoing"),
      };
    if (!occurrence && repeat === "experiment")
      activity.repeat = {
        kind: "experiment",
        through: read("through"),
        notice: read("notice"),
      };
    const change: PlanChange = occurrence
      ? {
          kind: "reviseActivity",
          plannedId: occurrence.id,
          patch: {
            ...activity,
            localTime: activity.localTime ?? null,
            hopedFor: activity.hopedFor ?? null,
            fallback: activity.fallback ?? null,
          },
        }
      : summary?.hasPlan
        ? { kind: "addActivity", week, activity }
        : { kind: "createWeek", week, activities: [activity] };
    pending();
    try {
      if (routine)
        await update({
          recordId,
          id: routine.id,
          revision,
          expectedWeek: week,
          plan: activity,
        });
      else await apply({ recordId, change, revision });
      close(true);
    } catch (error) {
      const code = error instanceof ConvexError ? error.data : undefined;
      let name: string | undefined;
      switch (code) {
        case "ROUTINE_CUE_OR_TIME_REQUIRED":
          name = "cue";
          break;
        case "INVALID_LOCAL_TIME":
          name = "localTime";
          break;
        case "INVALID_EXPERIMENT":
          name =
            read("through") < (activity.date ?? start) || read("notice")
              ? "through"
              : "notice";
          break;
        case "INVALID_FALLBACK": {
          const criteria = activity.fallback?.criteria;
          if (!read("condition")) name = "condition";
          else if (!read("alternate")) name = "alternate";
          else if (criteria?.kind === "minutes") name = "alternateminutes";
          else if (criteria?.kind === "strength")
            name =
              Number.isSafeInteger(criteria.sets) && criteria.sets > 0
                ? "alternatereps"
                : "alternatesets";
          else name = "alternate";
          break;
        }
      }
      const section =
        code === "INVALID_FALLBACK" ? "goalsAndFallback" : "timing";
      fail(
        code === "STALE_PLAN" || code === "STALE_ROUTINE",
        name ? withSection(section, true) : fields,
        name,
      );
    }
  }
  return (
    <form
      aria-label="Plan an action"
      onSubmit={submit}
      onInvalidCapture={(event) => {
        const field = event.target;
        if (!(field instanceof HTMLInputElement)) return;
        const first = Array.from(event.currentTarget.elements).find(
          (element) =>
            element instanceof HTMLInputElement &&
            element.willValidate &&
            !element.validity.valid,
        );
        if (field !== first) return;
        const details = field.closest("details");
        if (details && !details.open) {
          details.open = true;
          updateDraft(withSection(details.dataset.section as Section, true));
        }
        field.focus();
      }}
      onInput={(event) => {
        const field = event.target;
        if (field instanceof HTMLInputElement && field.type !== "checkbox")
          change(field);
      }}
      onChange={(event) => {
        const field = event.target;
        if (
          field instanceof HTMLSelectElement ||
          (field instanceof HTMLInputElement && field.type === "checkbox")
        )
          change(field);
      }}
    >
      <fieldset disabled={saving}>
        <legend>
          {routine
            ? "Change future weeks"
            : item
              ? "Edit action"
              : "New action"}
        </legend>
        {occurrence?.repeat && (
          <p>This edit applies to this occurrence only.</p>
        )}
        <label>
          Topic
          <select name="pillar" id={fieldId} defaultValue={pillar}>
            {pillars.map((value) => (
              <option key={value} value={value}>
                {topicLabels[value]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Action
          <input required name="type" defaultValue={values.type} />
        </label>
        <label>
          Times this week
          <input
            {...positiveIntegerInput}
            name="times"
            defaultValue={values.times}
          />
        </label>
        <details {...disclosure("timing")}>
          <summary>Timing and repeats</summary>
          {times > 1 ? (
            <p>Day flexible for multiple occasions</p>
          ) : (
            <label>
              Day (optional)
              <input
                name="date"
                type="date"
                min={occurrence ? undefined : start}
                max={occurrence ? undefined : end}
                defaultValue={values.date}
              />
            </label>
          )}
          <label>
            Time (optional)
            <input
              name="localTime"
              type="time"
              defaultValue={values.localTime}
            />
          </label>
          <label>
            Schedule (optional)
            <input name="schedule" defaultValue={values.schedule} />
          </label>
          {!occurrence && (
            <>
              {!routine && (
                <label>
                  Repeat
                  <select name="repeat" defaultValue={repeat}>
                    <option value="once">One week</option>
                    <option value="routine">Routine</option>
                    <option value="experiment">Personal experiment</option>
                  </select>
                </label>
              )}
              {repeat === "routine" && (
                <>
                  <label>
                    Cue (required without a time)
                    <input name="cue" defaultValue={values.cue} />
                  </label>
                  {!routine && (
                    <label>
                      <input
                        type="checkbox"
                        name="ongoing"
                        defaultChecked={checked.has("ongoing")}
                      />
                      Continue every week until I pause or change it
                    </label>
                  )}
                </>
              )}
              {repeat === "experiment" && (
                <>
                  <label>
                    Try through
                    <input
                      name="through"
                      required
                      type="date"
                      min={start}
                      defaultValue={values.through}
                    />
                  </label>
                  <label>
                    What to notice
                    <input
                      name="notice"
                      required
                      defaultValue={values.notice}
                    />
                  </label>
                </>
              )}
            </>
          )}
        </details>
        <details {...disclosure("criteria")}>
          <summary>Completion criteria</summary>
          <Measure
            key={pillar}
            values={values}
            movement={pillar === "movement"}
          />
        </details>
        <details {...disclosure("goalsAndFallback")}>
          <summary>Goals and fallback</summary>
          <label>
            What do you hope for? (optional)
            <input name="hopedFor" defaultValue={values.hopedFor} />
          </label>
          {goals?.goals
            .filter(
              (goal) =>
                goal.status === "active" ||
                checked.has(goal.id) ||
                item?.goalIds.includes(goal.id),
            )
            .map((goal) => (
              <label key={goal.id}>
                <input
                  type="checkbox"
                  name={goal.id}
                  defaultChecked={checked.has(goal.id)}
                />
                Supports {goal.words}
                {goal.status !== "active" && ` (${goal.status})`}
              </label>
            ))}
          <label>
            <input type="checkbox" name="fallback" defaultChecked={fallback} />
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
                  defaultValue={values.condition}
                />
              </label>
              <label>
                Try
                <input
                  name="alternate"
                  required
                  defaultValue={values.alternate}
                />
              </label>
              <Measure
                prefix="alternate"
                key={pillar}
                values={values}
                movement={pillar === "movement"}
              />
            </fieldset>
          )}
        </details>
        {failed && (
          <p role="alert">Couldn’t save. Check the action and try again.</p>
        )}
        <div className="activity-actions">
          <button type="submit" disabled={!goals}>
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
