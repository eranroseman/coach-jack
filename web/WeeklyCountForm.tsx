import { useState, useRef } from "react";
import { ConvexError } from "convex/values";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import type { api } from "../convex/_generated/api";
import { pillars, type Pillar } from "../convex/domain/actions";
import {
  ACTIVITY_TEXT_MAX_LENGTH,
  ACTIVITY_RECEIPT_BATCH_SIZE,
} from "../convex/domain/activityLimits";
import type { WeeklyReport } from "../convex/domain/weeklyCounts";
import { pillarLabels, formatWeek } from "./formatSchedule";
import { ActivityLogDraft } from "./ActivityLogDraft";

type Review = FunctionReturnType<typeof api.activities.reviewCount>;
type Save = FunctionArgs<typeof api.activities.logBatch>;
type Draft = NonNullable<
  FunctionReturnType<typeof api.coach.sendTurn>["draft"]
>;
export type WeeklyLogging = {
  week: string;
  onDraftChange?: (dirty: boolean) => void;
  review: (report: WeeklyReport) => Promise<Review>;
  saveBatch: (
    input: Save,
  ) => Promise<FunctionReturnType<typeof api.activities.logBatch>>;
};

export function WeeklyCountForm({
  weekly,
  recordId,
  close,
  disabled,
}: {
  weekly: WeeklyLogging;
  recordId: Save["recordId"];
  close: () => void;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState<Draft>();
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [results, setResults] = useState<{ id: string; label: string }[]>([]);
  const countForm = useRef<HTMLFormElement>(null);
  const submission = useRef<Save | undefined>(undefined);
  const busy = useRef(false);
  const { week } = weekly;
  async function review(report: WeeklyReport, changed = false) {
    setDraft(undefined);
    setResults([]);
    setNotice("");
    setPending(true);
    try {
      const { items, basis, known, clarify, choices } =
        await weekly.review(report);
      const message = clarify
        ? report.mode === "total"
          ? "Check the total or correct existing entries in Week."
          : "Does your count include the existing entries? Choose total or additional."
        : !items.length
          ? "Already counted. No entries to add."
          : "Review each new entry before saving.";
      setNotice(
        `${changed ? "The week changed. " : ""}${known} already logged for ${report.type}. ${message}`,
      );
      if (items.length)
        setDraft({ report, basis, choices, activities: items, reads: [] });
    } catch (error) {
      setNotice(
        error instanceof ConvexError && error.data === "REPORT_TOO_LARGE"
          ? `Review up to ${ACTIVITY_RECEIPT_BATCH_SIZE} new entries at a time.`
          : "Check the action and try reviewing again.",
      );
    } finally {
      setPending(false);
    }
  }
  async function save() {
    if (!draft?.report || busy.current || disabled) return;
    busy.current = true;
    setPending(true);
    submission.current ??= {
      recordId,
      key: crypto.randomUUID(),
      basis: draft.basis,
      items: draft.activities.map(({ match, planned, matches, ...item }) => ({
        ...item,
        matches: matches ?? [],
      })),
    };
    const input = submission.current;
    try {
      const saved = await weekly.saveBatch(input);
      setResults(
        saved.map(({ activityId, status }, index) => ({
          id: activityId,
          label: `${input.items[index].type} ${status} · ${formatWeek(week)}`,
        })),
      );
      setDraft(undefined);
      setNotice("");
      setUncertain(false);
      submission.current = undefined;
      countForm.current?.reset();
      weekly.onDraftChange?.(false);
    } catch (error) {
      if (!(error instanceof ConvexError)) {
        setUncertain(true);
        setNotice("The save could not be confirmed. Retry the same entries.");
        return;
      }
      submission.current = undefined;
      setUncertain(false);
      if (
        error.data === "COUNT_CHANGED" ||
        error.data?.code === "MATCH_CHANGED"
      )
        await review(draft.report, true);
      else setNotice("Check each activity and date before saving.");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  return (
    <section className="panel">
      <h2>Weekly count · {formatWeek(week)}</h2>
      <p role="status">{notice}</p>
      {results.length > 0 && (
        <ol>
          {results.map(({ id, label }) => (
            <li key={id}>{label}</li>
          ))}
        </ol>
      )}
      <form
        ref={countForm}
        hidden={!!draft}
        onInput={() => weekly.onDraftChange?.(true)}
        onSubmit={(event) => {
          event.preventDefault();
          weekly.onDraftChange?.(true);
          const data = new FormData(event.currentTarget);
          void review({
            week,
            type: String(data.get("countType")).trim(),
            pillar: data.get("pillar") as Pillar,
            count: Number(data.get("count")),
            mode: data.get("mode") as WeeklyReport["mode"],
          });
        }}
      >
        <fieldset disabled={disabled || pending || !!draft}>
          <label>
            Activity type
            <input
              name="countType"
              required
              maxLength={ACTIVITY_TEXT_MAX_LENGTH}
            />
          </label>
          <label>
            Pillar
            <select name="pillar">
              {pillars.map((p) => (
                <option value={p} key={p}>
                  {pillarLabels[p]}
                </option>
              ))}
            </select>
          </label>
          <label>
            How many times?
            <input type="number" name="count" min="1" required />
          </label>
          <label>
            Count includes
            <select name="mode">
              <option value="ambiguous">Check for existing entries</option>
              <option value="total">Total for the week</option>
              <option value="additional">Additional occasions only</option>
            </select>
          </label>
          <button type="submit">Review count</button>
          <button
            type="button"
            onClick={() => {
              weekly.onDraftChange?.(false);
              close();
            }}
          >
            Back to single entry
          </button>
        </fieldset>
      </form>
      {draft && (
        <ActivityLogDraft
          key={draft.basis?.version}
          draft={draft}
          locked={!!disabled || pending || uncertain}
          onChange={setDraft}
          onSave={save}
          onDiscard={() => {
            setDraft(undefined);
            setNotice("");
          }}
        />
      )}
      {uncertain && (
        <button type="button" disabled={pending || disabled} onClick={save}>
          Retry save
        </button>
      )}
    </section>
  );
}
