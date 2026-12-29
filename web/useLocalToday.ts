import { useEffect, useMemo, useState } from "react";
import { localCalendar } from "./localCalendar";

export function useLocalToday(timeZone: string): string;
export function useLocalToday(timeZone: string | undefined): string | undefined;
export function useLocalToday(timeZone: string | undefined) {
  const calendar = useMemo(
    () => (timeZone ? localCalendar(timeZone) : undefined),
    [timeZone],
  );
  const [today, setToday] = useState(() => calendar?.dateAt(Date.now()));
  useEffect(() => {
    if (!calendar) return;
    const { dateAt, nextDayAt } = calendar;
    let timer: ReturnType<typeof setTimeout>;
    function refresh() {
      clearTimeout(timer);
      const now = Date.now();
      setToday(dateAt(now));
      timer = setTimeout(refresh, nextDayAt(now) - now);
    }
    refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [calendar]);
  return today;
}
