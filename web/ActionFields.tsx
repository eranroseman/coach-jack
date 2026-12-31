import { useRef, type ReactElement, type RefObject } from "react";
import type { ActivityDraft } from "../convex/activities";
import { pillars, type Pillar } from "../convex/domain/actions";
import { weekOf } from "../convex/domain/isoCalendar";
import { pillarLabels } from "./formatSchedule";

export function ActionFields({
  value,
  onChange,
  earliestDate,
  latestDate,
  dateInput,
  invalidDate,
  dateError,
  locked,
}: {
  value: ActivityDraft;
  onChange: (next: ActivityDraft) => void;
  earliestDate?: string;
  latestDate?: string;
  dateInput?: RefObject<HTMLInputElement | null>;
  invalidDate?: boolean;
  dateError?: string;
  locked?: boolean;
}): ReactElement {
  const previousDate = useRef(value.date);
  return (
    <>
      <label>
        Pillar
        <select
          name="pillar"
          value={value.pillar ?? "movement"}
          onChange={(event) => {
            const pillar = event.currentTarget.value as Pillar;
            onChange({
              ...value,
              pillar,
              intensity: undefined,
              repsBySet: undefined,
            });
          }}
        >
          {pillars.map((pillar) => (
            <option key={pillar} value={pillar}>
              {pillarLabels[pillar]}
            </option>
          ))}
        </select>
      </label>
      <label>
        <input
          type="checkbox"
          name="undated"
          checked={value.date === null}
          onChange={(event) => {
            if (event.currentTarget.checked) {
              previousDate.current = value.date;
              onChange({
                ...value,
                date: null,
                week: value.date ? weekOf(value.date) : (value.week ?? ""),
              });
            } else
              onChange({
                ...value,
                date: previousDate.current ?? "",
                week: undefined,
              });
          }}
        />
        I only know the week
      </label>
      {value.date === null ? (
        <label>
          Week
          <input
            required
            type="week"
            name="week"
            value={value.week}
            min={earliestDate && weekOf(earliestDate)}
            max={latestDate && weekOf(latestDate)}
            pattern="[0-9]{4}-W[0-9]{2}"
            placeholder="2026-W51"
            onInput={(event) =>
              onChange({
                ...value,
                date: null,
                week: event.currentTarget.value,
              })
            }
          />
        </label>
      ) : (
        <label>
          Date
          <input
            ref={dateInput}
            required
            type="date"
            name="date"
            value={value.date}
            min={earliestDate}
            max={latestDate}
            disabled={locked}
            aria-invalid={invalidDate || undefined}
            aria-describedby={dateError}
            onInput={(event) => {
              event.currentTarget.setCustomValidity("");
              onChange({
                ...value,
                date: event.currentTarget.value,
                week: undefined,
              });
            }}
          />
        </label>
      )}
      {(value.pillar ?? "movement") === "movement" && (
        <label>
          Reps per set (optional, separated by commas, ? for unknown)
          <input
            name="repsBySet"
            placeholder="10, 10"
            pattern=" *(?:[0-9]+|[?]) *(?:, *(?:[0-9]+|[?]) *)*"
            defaultValue={value.repsBySet?.map((n) => n ?? "?").join(", ")}
            onInput={(event) => {
              const text = event.currentTarget.value.trim();
              onChange({
                ...value,
                repsBySet: text
                  ? text
                      .split(",")
                      .map((item) =>
                        item.trim() === "?" ? null : Number(item),
                      )
                  : undefined,
              });
            }}
          />
        </label>
      )}
    </>
  );
}
