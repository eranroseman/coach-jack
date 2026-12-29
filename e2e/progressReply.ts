import type { Temporal } from "@js-temporal/polyfill";

const numberWords: Record<number, string> = {
  0: "zero",
  1: "one",
  4: "four",
  10: "ten",
  20: "twenty",
  45: "forty five",
  65: "sixty five",
  75: "seventy five",
};

function lines(reply: string) {
  return reply
    .toLowerCase()
    .replace(/[*_`]/g, "")
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^[-+•]\s+/, ""));
}

function field(reply: string, label: string) {
  const prefix = label.toLowerCase() + ":";
  const values = lines(reply).filter((line) => line.startsWith(prefix));
  return values.length === 1
    ? values[0].slice(prefix.length).trim().replace(/\.$/, "")
    : undefined;
}

function numberMatches(
  value: string | undefined,
  expected: number,
  units = false,
) {
  const number = units ? value?.replace(/\s+min(?:ute)?s?$/, "") : value;
  return (
    number === String(expected) ||
    number?.replace(/-/g, " ") === numberWords[expected]
  );
}

export function reportedNumber(reply: string, label: string, expected: number) {
  return numberMatches(
    field(reply, label),
    expected,
    label === "Known minutes",
  );
}

function rangeMatches(
  value: string | undefined,
  start: Temporal.PlainDate,
  end: Temporal.PlainDate,
) {
  return (
    value !== undefined &&
    new RegExp(`^${start}\\s*(?:to|through|[-–—])\\s*${end}$`).test(value)
  );
}

export function periodTotal(
  reply: string,
  start: Temporal.PlainDate,
  end: Temporal.PlainDate,
  minutes: number,
) {
  return (
    rangeMatches(field(reply, "Dates"), start, end) &&
    reportedNumber(reply, "Known minutes", minutes)
  );
}

export function weekMatches(
  reply: string,
  start: Temporal.PlainDate,
  end: Temporal.PlainDate,
  minutes: number,
  today?: Temporal.PlainDate,
) {
  let dates = -1,
    known = -1,
    status = -1;
  let matches = 0;
  for (const line of lines(reply)) {
    const cells = line
      .replace(/^\||\|$/g, "")
      .split("|")
      .map((cell) => cell.trim());
    if (cells.length < 2) {
      dates = -1;
      continue;
    }
    if (cells.includes("dates")) {
      dates = cells.indexOf("dates");
      known = cells.findIndex((cell) =>
        ["known minutes", "total (minutes)", "total minutes"].includes(cell),
      );
      status = cells.indexOf("status");
      continue;
    }
    if (dates < 0 || !rangeMatches(cells[dates], start, today ?? end)) continue;
    if (
      !numberMatches(cells[known], minutes, true) ||
      (today && !/\bso far\b/.test(cells[status] ?? ""))
    )
      return false;
    matches++;
  }
  return matches === 1;
}
