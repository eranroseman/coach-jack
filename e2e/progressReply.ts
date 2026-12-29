import type { Temporal } from "@js-temporal/polyfill";

export function hasMinutes(reply: string, minutes: number) {
  const spoken: Record<number, string> = {
    0: "zero",
    10: "ten",
    50: "fifty",
    20: "twenty",
    45: "forty[- ]five",
    65: "sixty[- ]five",
    75: "seventy[- ]five",
  };
  return new RegExp(
    `\\b(?:${minutes}|${spoken[minutes]})(?:[ -]+(?:known|logged|reported|recorded|total|active))*[ -]*min(?:ute)?s?\\b`,
    "i",
  ).test(reply);
}

export function hasRange(
  reply: string,
  start: Temporal.PlainDate,
  end: Temporal.PlainDate,
) {
  const clean = reply.toLowerCase().replace(/[.*]/g, "");
  const month = (d: Temporal.PlainDate) =>
    d.toLocaleString("en-US", { month: "short" }).toLowerCase();
  const mentions = (d: Temporal.PlainDate) =>
    clean.includes(d.toString()) ||
    new RegExp(
      `\\b(?:${month(d)}[a-z]*\\s+${d.day}(?:st|nd|rd|th)?|${d.day}\\s+${month(d)}[a-z]*|${d.month}/${d.day})(?![0-9])`,
      "i",
    ).test(clean);
  return (
    mentions(start) &&
    (mentions(end) ||
      (start.month === end.month &&
        new RegExp(
          `${month(start)}[a-z]*\\s+${start.day}(?:st|nd|rd|th)?\\s*(?:[-–—]|to|through)\\s*${end.day}(?:st|nd|rd|th)?\\b`,
          "i",
        ).test(clean)))
  );
}

export function missingOne(reply: string) {
  // Match the count and its noun together. A nearby count of activities or days
  // is independent of the number of unreported durations.
  const description =
    /\b(?:one|1|an?)\s+(?:durations?\s+(?:(?:was|is)\s+)?(?:missing|unknown|unreported)|(?:untimed|unreported|unknown|missing)\s+(?:activit(?:y|ies)|entr(?:y|ies)|walks?|durations?)|(?:activit(?:y|ies)|entr(?:y|ies)|walks?|sessions?|outings?)\s+(?:(?:has|had|with)\s+no\s+(?:reported\s+)?duration|without\s+(?:a\s+)?(?:reported\s+)?duration|(?:is|was)\s+(?:untimed|not timed|missing (?:a |its )?duration)))\b/i;
  const count =
    /\b(?:(?:missing|unreported|unknown)\s+durations?|durations?\s+(?:missing|unreported|unknown)|untimed\s+(?:activities|entries|walks))\s*[:=–—-]?\s*(?:one|1)\b/i;
  return reply
    .split(/[\n.!?;]/)
    .some((part) => description.test(part) || count.test(part));
}

export function periodTotal(
  reply: string,
  start: Temporal.PlainDate,
  end: Temporal.PlainDate,
  minutes: number,
) {
  // The request asks for one dated total only. Reject mixed figures, even
  // when an individual outing happens to have the expected duration.
  const clean = reply.replace(/[*_]/g, "");
  const quantities =
    clean.match(
      /\b(?:\d+(?:\.\d+)?|[a-z]+(?:[- ](?:one|two|three|four|five|six|seven|eight|nine))?)(?:[ -]+(?:known|logged|reported|recorded|total|active))*[ -]+min(?:ute)?s?\b/gi,
    ) ?? [];
  return (
    hasRange(clean, start, end) &&
    quantities.length === 1 &&
    hasMinutes(quantities[0], minutes)
  );
}

export function weekMatches(
  reply: string,
  start: Temporal.PlainDate,
  end: Temporal.PlainDate,
  minutes: number,
  today?: Temporal.PlainDate,
) {
  let minuteColumn = -1;
  for (const row of reply.replace(/[*_]/g, "").split("\n")) {
    const cells = row
      .trim()
      .replace(/^\||\|$/g, "")
      .split("|")
      .map((cell) => cell.trim());
    if (cells.length > 1) {
      const header = cells.findIndex((cell) =>
        /^(?:(?:known|total|logged|reported|activity)\s+)*min(?:ute)?s?(?:\s+logged)?$/i.test(
          cell,
        ),
      );
      if (header >= 0) {
        minuteColumn = header;
        continue;
      }
    } else minuteColumn = -1;
    const clipped =
      today !== undefined &&
      !hasRange(row, start, end) &&
      hasRange(row, start, today);
    if (!hasRange(row, start, end) && !clipped) continue;
    if (
      today &&
      !clipped &&
      !/so far|to date|in progress|week.to.date|as of|through today/i.test(row)
    )
      continue;
    if (
      hasMinutes(row, minutes) ||
      cells[minuteColumn] === String(minutes) ||
      (minutes === 0 &&
        /no activit|nothing logged|no (?:known|timed|logged) minutes/i.test(
          row,
        ))
    )
      return true;
  }
  return false;
}
