import { Temporal } from "@js-temporal/polyfill";
import { type LocalDate, validateLocalDate } from "./isoCalendar";

export type { IsoWeek, LocalDate } from "./isoCalendar";
export {
  splitProgressDates,
  validateLocalDate,
  weekBounds,
  weekOf,
} from "./isoCalendar";

export function localDateAt(epochMs: number, timeZone: string): LocalDate {
  return validateLocalDate(
    Temporal.Instant.fromEpochMilliseconds(epochMs)
      .toZonedDateTimeISO(timeZone)
      .toPlainDate()
      .toString(),
  );
}
