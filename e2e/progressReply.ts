import type { Temporal } from "@js-temporal/polyfill";

const numberWords: Record<number, string> = {
  0: "zero",
  1: "one",
  2: "two",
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

function field(reply: string, label: string, overall = false) {
  const prefix = `${label.toLowerCase()}:`;
  const values = lines(reply)
    .map((line) => (overall ? line.replace(/^overall /, "") : line))
    .filter((line) => line.startsWith(prefix));
  return values.length === 1
    ? values[0].slice(prefix.length).trim().replace(/\.$/, "")
    : undefined;
}

function numberMatches(
  value: string | undefined,
  expected: number,
  units = false,
) {
  if (value === undefined) return false;
  const number = units ? value.replace(/\s+min(?:ute)?s?$/, "") : value;
  return (
    number === String(expected) ||
    number.replace(/-/g, " ") === numberWords[expected]
  );
}

export function reportedNumber(
  reply: string,
  label: string,
  expected: number,
  { overall = false } = {},
) {
  return numberMatches(
    field(reply, label, overall),
    expected,
    label === "Known minutes",
  );
}

export function requestsWalkDetail(reply: string) {
  const request =
    /^(?:which|was|what time|(?:can|could|would) you (?:tell|share|confirm|say|remember)|(?:do|if) you (?:remember|know)|if you can tell|(?:please )?(?:tell me|let me know|confirm|share|choose|pick)|i(?:'d| would) need (?:to know|you to tell me))\b/;
  const identifyingDetail =
    /\b(?:which (?:of|one|(?:saved )?entry|walk|outing|was)|entry (?:#\d+|label|number)|first|second|earlier|later|time of day|what time|where you walked|route|location)\b/;
  const walk = /\b(?:walks?|outings?|entr(?:y|ies)|one|them|it)\b/;
  return lines(reply)
    .flatMap((line) => line.split(/(?<=[.!?])\s+/))
    .some((sentence) => {
      const text = sentence.replace(/’/g, "'");
      return (
        request.test(text) && walk.test(text) && identifyingDetail.test(text)
      );
    });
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
  empty = false,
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
    const reportsNoActivity =
      empty &&
      minutes === 0 &&
      !today &&
      ["no activity logged", "0 minutes (no activity logged)"].includes(
        cells[known],
      );
    if (!numberMatches(cells[known], minutes, true) && !reportsNoActivity)
      return false;
    const label = cells[status];
    if (today) {
      if (label !== "so far") return false;
    } else if (empty) {
      if (label !== "no activity logged" && !(reportsNoActivity && !label))
        return false;
    } else if (
      label === undefined ||
      /\b(no activity logged|so far)\b/.test(label)
    )
      return false;
    matches++;
  }
  return matches === 1;
}
