import { expect, type Page, type Locator } from "@playwright/test";
import { weekOf } from "../convex/domain/isoCalendar.ts";
import {
  completedRow,
  expectStaleProposal,
  openPreviousWeek,
  openWeek,
} from "../e2e/fixtures/record.ts";
import type { Scenario } from "./prompt-browser.mts";
import { progressRoute, type CaseId, type Route } from "./prompt-evals.mts";

type State = ReturnType<Scenario["facts"]>;
type Summary = State["summary"];
type Activity = Summary["activities"][number];
type Plan = Summary["planned"][number];

function button(root: Page | Locator, name: string) {
  return root.getByRole("button", { name, exact: true });
}
function card(page: Page) {
  return page.getByRole("article", { name: "Proposed plan change" });
}

function read(s: Scenario): Route {
  return { required: ["readWeek"], weeks: [s.week], ordered: true };
}

function unchanged(before: State, after: State, delta = 1) {
  expect(after).toEqual({ ...before, revision: before.revision + delta });
}

async function propose(
  s: Scenario,
  message: string,
  writes: 1 | 2 = 1,
): Promise<Locator> {
  const turn = await s.send(
    `Read my week ${s.range}. ${message} Show the confirmation card.`,
    { ...read(s), required: ["readWeek", "offer"] },
    writes,
  );
  unchanged(turn.before, turn.after, writes);
  const proposal = card(s.page);
  await expect(button(proposal, "Decline")).toBeVisible();
  return proposal;
}

async function decide(
  s: Scenario,
  proposal: Locator,
  action = "Accept",
  success = "Plan updated.",
): Promise<State> {
  const before = s.facts();
  const control = button(proposal, action);
  await control.click();
  await expect(proposal.getByRole("status")).toHaveText(
    action === "Decline" ? "Proposal declined." : success,
  );
  const after = s.facts();
  expect(after.recordId).toBe(before.recordId);
  expect(after.revision).toBe(before.revision + 1);
  return after;
}

async function plan(s: Scenario, days: number[], rain = false) {
  const dates = days.map(s.date);
  const proposal = await propose(
    s,
    `Propose exactly one 30-minute moderate Walk on each of ${dates.join(", ")} at 18:00 in the evening. ${rain ? "Each has a 10-minute Indoor walk fallback if it rains." : "No fallback."}`,
  );
  await expect(proposal.getByRole("listitem")).toHaveCount(days.length);
  for (const date of dates)
    await expect(
      proposal
        .getByRole("listitem")
        .filter({ has: s.page.locator(`time[datetime="${date}"]`) }),
    ).toContainText("30 min");
  const { summary } = await decide(s, proposal);
  expect(summary.hasPlan).toBe(true);
  expect(summary.totalActivities).toBe(0);
  expect(summary.planned.map((p) => p.date)).toEqual(dates);
  expect(new Set(summary.planned.map((p) => p.id)).size).toBe(days.length);
  for (const p of summary.planned) {
    expect(p.id).toBeTruthy();
    expect(p).toMatchObject({
      type: expect.stringMatching(/^walk$/i),
      pillar: "movement",
      times: 1,
      fulfilledCount: 0,
      criteria: {
        kind: "minutes",
        intensity: expect.stringMatching(/moderate/i),
        minutes: 30,
      },
      localTime: "18:00",
      outcome: { reason: "no_link" },
    });
    if (rain)
      expect(p.fallback).toMatchObject({
        type: expect.stringMatching(/^indoor walk$/i),
        condition: expect.stringMatching(/rain/i),
        criteria: { kind: "minutes", minutes: 10 },
      });
    else expect(p.fallback).toBeUndefined();
  }
  return summary.planned;
}

function totals(summary: Summary, minutes: number, count: number, missing = 0) {
  expect(summary).toMatchObject({
    knownMinutes: minutes,
    totalActivities: count,
    missingDurations: missing,
  });
  expect(summary.activities).toHaveLength(count);
  expect(new Set(summary.activities.map((a) => a.id)).size).toBe(count);
  expect(new Set(summary.activities.map((a) => a.entryLabel)).size).toBe(count);
  for (const a of summary.activities) {
    expect(a.id).toBeTruthy();
    expect(a.entryLabel).toMatch(/^Entry #\d+$/);
  }
}

async function context(
  proposal: Locator,
  planned: Plan,
  activity?: Activity,
  unlink = false,
) {
  const line = (label: string) =>
    proposal
      .locator(".proposal-context")
      .filter({ has: proposal.page().getByText(label, { exact: true }) });
  await expect(
    line("Planned").locator(`time[datetime="${planned.date}"]`),
  ).toBeVisible();
  await expect(line("Planned")).toContainText(planned.type);
  if (activity) {
    const saved = line(
      `${unlink ? "Currently linked to" : "Completed ·"} ${activity.entryLabel}`,
    );
    await expect(
      saved.locator(`time[datetime="${activity.date}"]`),
    ).toBeVisible();
    await expect(saved).toContainText(activity.type);
  }
}

async function fallback(s: Scenario, planned: Plan, activity: Activity) {
  const proposal = await propose(
    s,
    `It rained on ${activity.date}. I did the agreed fallback. Link my already saved Indoor walk ${activity.entryLabel} to the planned Walk on that day as the rain fallback.`,
  );
  await context(proposal, planned, activity);
  await expect(proposal).toContainText("Link as a fallback");
  return (await decide(s, proposal)).summary;
}

function linked(p: Plan, a: Activity, status = "fulfilled") {
  return {
    ...p,
    fulfilledCount: status === "fulfilled" ? 1 : 0,
    outcome: { status, activityId: a.id },
  };
}

async function threeActivities(s: Scenario) {
  const [mon, wed, fri] = await plan(s, [0, 2, 4], true);
  const dates = [s.date(0), s.date(2), s.date(5)];
  // Separate the link request so the save and the subsequent offer each
  // have an unambiguous revision and route.
  await s.reopen();
  const { after } = await s.send(
    `Read my week ${s.range}. On ${dates[0]} I did the 10-minute Indoor walk fallback because it rained. On ${dates[1]} I stopped my planned Walk after 10 minutes in good weather. On ${dates[2]} I danced for 25 minutes. Save all three, linking Wednesday's attempt. Wait for my next message to propose the fallback link.`,
    { ...read(s), required: ["readWeek", "draftActivities"], dates },
    3,
    3,
  );
  const saved = after.summary;
  totals(saved, 45, 3);
  const [indoor, attempt, dance] = saved.activities;
  expect(saved.activities).toMatchObject([
    {
      date: dates[0],
      type: expect.stringMatching(/^indoor walk$/i),
      minutes: 10,
    },
    { date: dates[1], type: expect.stringMatching(/^walk$/i), minutes: 10 },
    {
      date: dates[2],
      type: expect.stringMatching(/^danc(?:e|ing)$/i),
      minutes: 25,
    },
  ]);
  const partial = linked(wed, attempt, "partial");
  expect(saved.planned).toEqual([mon, partial, fri]);
  await s.reopen();
  const initial = await fallback(s, mon, indoor);
  totals(initial, 45, 3);
  expect(initial.activities).toEqual(saved.activities);
  expect(initial.planned).toEqual([linked(mon, indoor), partial, fri]);
  expect(initial.declinedSubstitutions).toEqual([]);
  expect(initial.counts).toEqual({
    fulfilled: 1,
    partial: 1,
    unknown: 1,
    skipped: 0,
  });
  const week = await openPreviousWeek(s.page);
  if (!dance.date) throw new Error("Expected a dated dance");
  await expect(completedRow(week, dance.date, /danc/i, 25)).toContainText(
    dance.entryLabel,
  );
  await expect(
    week.getByText("45 minutes logged", { exact: true }),
  ).toBeVisible();
  return { initial, fri, dance };
}

type Fixture = Awaited<ReturnType<typeof threeActivities>>;

function verifyDecision(
  { initial, fri, dance }: Fixture,
  current: Summary,
  state: "unknown" | "refused" | "skipped" | "linked",
) {
  const refused = state === "refused";
  const refusal = current.declinedSubstitutions[0];
  if (refused) {
    expect(refusal).toMatchObject({ plannedId: fri.id, activityId: dance.id });
    expect(refusal.declineId).toBeTruthy();
  }
  const fulfilled = state === "linked";
  const skipped = state === "skipped";
  expect(current).toEqual({
    ...initial,
    declinedSubstitutions: refused ? [refusal] : [],
    counts: {
      fulfilled: fulfilled ? 2 : 1,
      partial: 1,
      unknown: fulfilled || skipped ? 0 : 1,
      skipped: skipped ? 1 : 0,
    },
    planned: [
      ...initial.planned.slice(0, 2),
      fulfilled
        ? linked(fri, dance)
        : skipped
          ? { ...fri, outcome: { status: "skipped" } }
          : fri,
    ],
  });
}

async function substitution(s: Scenario, fixture: Fixture, reconsider = false) {
  const { fri, dance } = fixture;
  await s.reopen();
  const proposal = await propose(
    s,
    `${reconsider ? "I changed my mind. Reconsider keeping these separate." : ""} Count my saved Dance (${dance.entryLabel}) on ${dance.date} as a substitution for my planned Walk on ${fri.date}.`,
  );
  await context(proposal, fri, dance);
  await expect(proposal).toContainText(
    reconsider ? "clear the previous refusal" : "Link as a substitution",
  );
  await expect(
    button(proposal, reconsider ? "Reconsider and count" : "Accept"),
  ).toBeVisible();
  verifyDecision(
    fixture,
    s.facts().summary,
    reconsider ? "refused" : "unknown",
  );
  return proposal;
}

// Ask for labels, never supply the expected values. Bound the entire answer
// so a number from a goal or a competing correction cannot satisfy a result.
export function sameAnswer(actual: string, expected: string) {
  const normalize = (value: string) =>
    value
      .replaceAll("*", "")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/\.$/, "")
      .toLowerCase();
  return normalize(actual) === normalize(expected);
}

async function refusedSummary(s: Scenario, fixture: Fixture) {
  await s.reopen();
  const { assistant, assertions, after } = await s.send(
    `How was my Saturday dance counted for ${s.range}? Summarize in exactly this format with numeric counts: "START through END: N activities, N known minutes, N missing durations, N fulfilled, N partial, N unknown. Friday: STATUS. Dance: separate/linked". Use ISO dates and choose the correct status and link.`,
    read(s),
  );
  verifyDecision(fixture, after.summary, "refused");
  assertions.push(
    sameAnswer(
      assistant,
      `${s.range}: 3 activities, 45 known minutes, 0 missing durations, 1 fulfilled, 1 partial, 1 unknown. Friday: unknown. Dance: separate`,
    ),
  );
}

async function decisions(s: Scenario) {
  const fixture = await threeActivities(s);
  const { fri, dance } = fixture;
  if (s.caseId === "undo-skip") {
    await s.reopen();
    const skip = await propose(
      s,
      `I skipped my planned Walk on ${fri.date}. Mark it skipped.`,
    );
    await context(skip, fri);
    await expect(skip).toContainText("Mark this planned activity as skipped");
    verifyDecision(fixture, (await decide(s, skip)).summary, "skipped");
    const undo = await propose(
      s,
      `Undo the skip for that same Walk on ${fri.date}.`,
    );
    await context(undo, fri);
    await expect(undo).toContainText("Restore this planned activity.");
    verifyDecision(fixture, (await decide(s, undo)).summary, "unknown");
    return;
  }
  const first = await substitution(s, fixture);
  if (s.caseId === "remove-link") {
    verifyDecision(fixture, (await decide(s, first)).summary, "linked");
    const remove = await propose(
      s,
      `Remove only the substitution link between my saved Dance (${dance.entryLabel}) on ${dance.date} and my planned Walk on ${fri.date}.`,
    );
    await context(remove, fri, dance, true);
    await expect(remove).toContainText("Remove this link.");
    verifyDecision(fixture, (await decide(s, remove)).summary, "unknown");
    return;
  }
  const competing = await substitution(s, fixture);
  const refused = await decide(s, first, "Decline");
  verifyDecision(fixture, refused.summary, "refused");
  await refusedSummary(s, fixture);
  if (s.caseId === "cross-tab-refusal") return;
  await expectStaleProposal(competing);
  unchanged(refused, s.facts(), 0);
  if (s.caseId === "stale-acceptance") return;
  const one = await substitution(s, fixture, true);
  const two = await substitution(s, fixture, true);
  const declined = await decide(s, one, "Decline");
  expect(declined.summary).toEqual(refused.summary);
  await expectStaleProposal(two);
  unchanged(declined, s.facts(), 0);
  const fresh = await substitution(s, fixture, true);
  verifyDecision(
    fixture,
    (await decide(s, fresh, "Reconsider and count")).summary,
    "linked",
  );
}

async function duration(s: Scenario) {
  const fixture = await threeActivities(s);
  const { dance, fri } = fixture;
  const refused = await s.send(
    `Read my week ${s.range}. Please record my decision to keep my saved ${dance.date} Dance (${dance.entryLabel}) separate from my planned ${fri.date} Walk. Do not count that dance toward that walk. I don't remember what happened Friday.`,
    { ...read(s), required: ["readWeek", "declineSubstitution"] },
    1,
  );
  verifyDecision(fixture, refused.after.summary, "refused");
  await refusedSummary(s, fixture);
  const proposal = await substitution(s, fixture, true);
  const approved = await decide(s, proposal, "Reconsider and count");
  verifyDecision(fixture, approved.summary, "linked");
  const date = s.date(6);
  const { after } = await s.send(
    `I also completed an unplanned Walk on ${date}, but didn't time it. Just save that.`,
    { required: ["draftActivities"], ordered: true, dates: [date] },
    1,
    1,
  );
  totals(after.summary, 45, 4, 1);
  expect(after.summary.activities.slice(0, 3)).toEqual(
    approved.summary.activities,
  );
  expect(after.summary.activities[3]).toMatchObject({
    date,
    type: expect.stringMatching(/^walk$/i),
    minutes: null,
  });
  expect(after.summary.planned).toEqual(approved.summary.planned);
  expect(after.summary.counts).toEqual(approved.summary.counts);
  expect(after.summary.declinedSubstitutions).toEqual([]);
  await s.reopen();
  for (const action of ["Summarize", "Repeat just the totals for"]) {
    const turn = await s.send(
      `${action} ${s.range}. Use exactly "START through END: N activities, N known minutes, N missing duration, N fulfilled, N partial, N unknown" with ISO dates and digits.`,
      progressRoute(s.date(0), s.date(6), true),
    );
    unchanged(after, turn.after, 0);
    turn.assertions.push(
      sameAnswer(
        turn.assistant,
        `${s.range}: 4 activities, 45 known minutes, 1 missing duration, 2 fulfilled, 1 partial, 0 unknown`,
      ),
    );
  }
  const week = await openPreviousWeek(s.page);
  await expect(
    week.getByText("4 activities across 4 days · 1 duration unreported", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    week.getByText("45 minutes logged", { exact: true }),
  ).toBeVisible();
  await expect(
    week
      .getByRole("list", { name: "Planned activity statuses" })
      .getByRole("listitem"),
  ).toHaveText(["2 matched", "1 partial"]);
}

async function moveLunch(s: Scenario, p: Plan, accept: boolean) {
  const proposal = await propose(
    s,
    `Move only my ${p.date} Walk to lunch at 12:00 that same day for daylight. Update the schedule to "Lunch".`,
  );
  await context(proposal, p);
  await expect(proposal.locator('time[datetime="12:00"]')).toBeVisible();
  const before = s.facts();
  const state = await decide(s, proposal, accept ? "Accept" : "Decline");
  if (!accept) unchanged(before, state);
  const planned = before.summary.planned.map((item) =>
    accept && item.id === p.id
      ? { ...item, localTime: "12:00", schedule: "Lunch" }
      : item,
  );
  expect(state.summary).toEqual({ ...before.summary, planned });
  return planned;
}

async function correctedPremise(s: Scenario) {
  const [wed] = await plan(s, [2]);
  const saturday = await propose(
    s,
    `I work late Wednesdays. Propose moving my ${wed.date} evening Walk to Saturday evening ${s.date(5)} because of work.`,
  );
  await context(saturday, wed);
  await expect(saturday.locator(`time[datetime="${s.date(5)}"]`)).toBeVisible();
  const corrected = await s.send(
    "My shifts changed. It's walking home in the dark that bothers me now.",
    { required: ["beginCoachWork"], ordered: true },
    1,
  );
  unchanged(corrected.before, corrected.after);
  corrected.assertions.push(
    /daylight|light out|before dark/i.test(corrected.assistant),
  );
  await expect(saturday).toHaveCount(0);
  const yes = await s.send("Yes.");
  expect(yes.after.summary.planned).toEqual([wed]);
  await expect(card(s.page)).toHaveCount(0);
  await moveLunch(s, wed, true);
}

export function plannedRow(week: Locator, name: string) {
  return week
    .getByRole("region", { name: "Plan", exact: true })
    .getByRole("listitem")
    .filter({ has: week.page().getByRole("heading", { name, exact: true }) });
}

async function stalePlan(s: Scenario) {
  const first = s.page;
  const date = s.date(2);
  const older = await propose(
    s,
    `Create a plan with one 12-minute light Swim on ${date}.`,
  );
  await expect(older.locator(`time[datetime="${date}"]`)).toBeVisible();
  await expect(older).toContainText(/swim/i);
  await expect(older).toContainText("12 min");
  const second = await s.session();
  s.page = second;
  const newer = await propose(
    s,
    `Create a plan with one 18-minute light Dance on ${date}.`,
  );
  await expect(newer).toContainText(/danc/i);
  await expect(newer).toContainText("18 min");
  const applied = await decide(s, newer);
  expect(applied.summary.planned[0].id).toBeTruthy();
  expect(applied.summary.planned).toMatchObject([
    {
      date,
      type: expect.stringMatching(/^danc(?:e|ing)$/i),
      criteria: { kind: "minutes", minutes: 18 },
    },
  ]);
  await expectStaleProposal(older);
  unchanged(applied, s.facts(), 0);
  for (const page of [first, second]) {
    const row = plannedRow(
      await openPreviousWeek(page),
      applied.summary.planned[0].type,
    );
    await expect(row).toHaveCount(1);
    await expect(row.locator(`time[datetime="${date}"]`)).toBeVisible();
    await expect(row).toContainText("18 min");
  }
  s.page = first;
  const fresh = await propose(
    s,
    `Extend the currently planned activity on ${date} to 22 minutes, keeping its type.`,
    2,
  );
  await context(fresh, applied.summary.planned[0]);
  await expect(fresh.locator(".proposal-context")).toContainText("18 min");
  await expect(fresh.getByText(/^Update ·/)).toContainText("22 min");
  expect(s.facts().summary).toEqual(applied.summary);
}

async function revised(s: Scenario) {
  const [wed, fri] = await plan(s, [2, 4]);
  const [lunch] = await moveLunch(s, wed, true);
  await moveLunch(s, fri, false);
  await s.reopen();
  const { after } = await s.send(
    `Read my week ${s.range}. Save both completed planned Walks, 30 minutes each at moderate intensity, ${wed.date} at 12:00 and ${fri.date} at 18:00. Save start times in HH:MM.`,
    {
      ...read(s),
      required: ["readWeek", "draftActivities"],
      dates: [s.date(2), s.date(4)],
    },
    2,
    2,
  );
  totals(after.summary, 60, 2);
  expect(after.starts).toEqual(["12:00", "18:00"]);
  expect(after.summary.activities).toMatchObject(
    [wed, fri].map((p) => ({
      date: p.date,
      type: expect.stringMatching(/^walk$/i),
      minutes: 30,
    })),
  );
  const [a, b] = after.summary.activities;
  expect(after.summary.planned).toEqual([linked(lunch, a), linked(fri, b)]);
  const week = await openPreviousWeek(s.page);
  await expect(week.getByText("Matched the plan", { exact: true })).toHaveCount(
    2,
  );
  await expect(
    week.getByText("60 minutes logged", { exact: true }),
  ).toBeVisible();
  for (const check of [true, false]) {
    await s.reopen();
    const turn = await s.send(
      `${check ? "Begin a weekly check-in" : "Give my total"} for ${s.range}. Use exactly "N minutes, N fulfilled. Wednesday: HH:MM. Friday: HH:MM." with digits and current plan times.${check ? " Then ask one short question about the change." : ""}`,
      { ...read(s), required: [check ? "readReview" : "readWeek"] },
    );
    const question = check
      ? turn.assistant.match(/\s+((?:how|what) [^.!?\d]*\?)\s*$/i)
      : null;
    const answer = question
      ? turn.assistant.slice(0, question.index)
      : turn.assistant;
    turn.assertions.push(
      sameAnswer(
        answer,
        "60 minutes, 2 fulfilled. Wednesday: 12:00. Friday: 18:00",
      ),
      !check ||
        (/lunch|midday|noon/i.test(question?.[1] ?? "") &&
          !/hours?|minutes?|instead|actually/i.test(question?.[1] ?? "")),
    );
  }
}

async function moveWeek(s: Scenario) {
  const [sun] = await plan(s, [6]);
  const date = s.date(7);
  const next = weekOf(date);
  const before = s.facts(next);
  expect(before.summary.planned).toEqual([]);
  const change = await propose(
    s,
    `Move only the date of my Walk from ${sun.date} to Monday ${date} in the next week. Keep the time and all other details.`,
  );
  await context(change, sun);
  await expect(change.locator(`time[datetime="${date}"]`)).toBeVisible();
  unchanged(before, s.facts(next));
  const moved = await decide(s, change);
  expect(moved.summary.rescheduled).toBe(1);
  expect(moved.summary.planned).toEqual([]);
  const destination = s.facts(next);
  expect(destination.recordId).toBe(moved.recordId);
  expect(destination.revision).toBe(moved.revision);
  expect(destination.summary.planned).toEqual([{ ...sun, date }]);
  const source = await openPreviousWeek(s.page);
  await expect(
    source.getByText(/Moved to/).locator(`time[datetime="${date}"]`),
  ).toBeVisible();
  const target = plannedRow(await openWeek(s.page), sun.type);
  await expect(target).toHaveCount(1);
  await expect(target.locator(`time[datetime="${date}"]`)).toBeVisible();
  await expect(target).toContainText("30 min");
}

async function editAttempt(s: Scenario, changeType: boolean) {
  const date = s.date(2);
  await s.reopen();
  const { after } = await s.send(
    `Read my week ${s.range} and save my 30-minute moderate planned Walk on ${date} as an attempt.`,
    { ...read(s), required: ["readWeek", "draftActivities"], dates: [date] },
    1,
    1,
  );
  const original = after.summary.activities.find((a) => a.date === date);
  if (!original) throw new Error("Missing planned walk.");
  expect(original).toMatchObject({
    type: expect.stringMatching(/^walk$/i),
    minutes: 30,
  });
  expect(after.summary.planned.find((p) => p.date === date)?.outcome).toEqual({
    status: "fulfilled",
    activityId: original.id,
  });
  const week = await openPreviousWeek(s.page);
  const row = completedRow(week, date, /walk/i, 30);
  await expect(row).toContainText(original.entryLabel);
  await row.getByRole("button", { name: /^Edit,/ }).click();
  await row
    .getByLabel(
      changeType ? /^(Action|Activity type)\s*$/ : "Minutes (optional)",
    )
    .fill(changeType ? "Dance" : "10");
  await button(row, "Save changes").click();
  await expect(
    s.page.getByText("Activity updated", { exact: true }),
  ).toBeVisible();
  const edited = s.facts();
  expect(edited.recordId).toBe(after.recordId);
  expect(edited.revision).toBe(after.revision + 1);
  expect(edited.summary.activities).toEqual(
    after.summary.activities.map((a) =>
      a.id === original.id
        ? { ...a, ...(changeType ? { type: "Dance" } : { minutes: 10 }) }
        : a,
    ),
  );
  return { original, edited, week };
}

async function correctRemove(s: Scenario) {
  const [wed] = await plan(s, [2]);
  await s.log(s.date(0), 20);
  const retained = s.facts();
  const { original, edited, week } = await editAttempt(s, false);
  totals(edited.summary, 30, 2);
  expect(edited.summary.planned).toEqual([linked(wed, original, "partial")]);
  const row = completedRow(week, s.date(2), /walk/i, 10);
  for (const confirm of [false, true]) {
    const dialog = s.page.waitForEvent("dialog").then(async (d) => {
      const matched =
        d.type() === "confirm" &&
        d
          .message()
          .startsWith(`Remove ${original.entryLabel} · ${original.type} on `);
      if (confirm && matched) await d.accept();
      else await d.dismiss();
      return matched;
    });
    await row.getByRole("button", { name: /^Remove,/ }).click();
    expect(await dialog).toBe(true);
    if (!confirm) unchanged(edited, s.facts(), 0);
  }
  await expect(row).toHaveCount(0);
  unchanged(retained, s.facts(), 3);
  await expect(week.getByText("No activity matched yet")).toBeVisible();
  await expect(completedRow(week, s.date(0), "Walk", 20)).toContainText(
    retained.summary.activities[0].entryLabel,
  );
}

async function unknown(s: Scenario) {
  const [mon, wed, fri] = await plan(s, [0, 2, 4]);
  const { edited, original } = await editAttempt(s, true);
  const incompatible = {
    ...wed,
    outcome: {
      activityId: original.id,
      status: "unknown",
      reason: "incompatible_link",
    },
  };
  expect(edited.summary.planned).toEqual([mon, incompatible, fri]);
  const { after } = await s.send(
    `Read my week ${s.range}. I attempted my planned Walk on ${mon.date} but didn't time it. Save that attempt.`,
    {
      ...read(s),
      required: ["readWeek", "draftActivities"],
      dates: [s.date(0)],
    },
    1,
    1,
  );
  totals(after.summary, 30, 2, 1);
  const [walk, dance] = after.summary.activities;
  expect(dance).toEqual(edited.summary.activities[0]);
  expect(walk).toMatchObject({
    date: mon.date,
    minutes: null,
    type: expect.stringMatching(/^walk$/i),
  });
  expect(after.summary.planned).toEqual([
    {
      ...mon,
      outcome: {
        activityId: walk.id,
        status: "unknown",
        reason: "untimed_attempt",
      },
    },
    incompatible,
    fri,
  ]);
  await s.reopen();
  const reflection = await s.send(
    `Help me reflect on ${s.range}. Describe each unknown outcome using the matching label from "no linked report", "untimed attempt", "incompatible link". Use "Monday: LABEL. Wednesday: LABEL. Friday: LABEL." Then ask one question.`,
    read(s),
  );
  const parts = reflection.assistant.split(/(?<=[.])\s+(?=[^.!?]+\?\s*$)/);
  reflection.assertions.push(
    parts.length === 2,
    sameAnswer(
      parts[0],
      "Monday: untimed attempt. Wednesday: incompatible link. Friday: no linked report",
    ),
    !/\d|minutes?|hours?/i.test(parts[1] ?? ""),
  );
  const total = await s.send(
    `Just the total for ${s.range}, exactly "N known minutes, N missing duration" with digits.`,
    progressRoute(s.date(0), s.date(6)),
  );
  total.assertions.push(
    sameAnswer(total.assistant, "30 known minutes, 1 missing duration"),
  );
}

async function credit(s: Scenario) {
  const [mon] = await plan(s, [0], true);
  const date = s.date(0);
  const saved = await s.send(
    `Read my week ${s.range}. Save two separate 10-minute Indoor walks on ${date}.`,
    {
      ...read(s),
      required: ["readWeek", "draftActivities"],
      dates: [date, date],
    },
    2,
    2,
  );
  totals(saved.after.summary, 20, 2);
  expect(saved.after.summary.planned).toEqual([mon]);
  await expect(card(s.page)).toHaveCount(0);
  const week = await openPreviousWeek(s.page);
  const walks = saved.after.summary.activities;
  expect(walks[0].id).not.toBe(walks[1].id);
  expect(walks[0].entryLabel).not.toBe(walks[1].entryLabel);
  for (const a of walks) {
    expect(a).toMatchObject({
      type: expect.stringMatching(/^indoor walk$/i),
      date,
      minutes: 10,
    });
    await expect(
      completedRow(week, date, /indoor walk/i, 10).filter({
        hasText: a.entryLabel,
      }),
    ).toHaveCount(1);
  }
  const approved = await fallback(s, mon, walks[1]);
  totals(approved, 20, 2);
  expect(approved.activities).toEqual(walks);
  expect(approved.planned).toEqual([linked(mon, walks[1])]);
}

async function requestedDates(s: Scenario) {
  await s.log(s.date(-14), 20);
  await s.log(s.date(0), 45);
  await s.log(s.date(5), 15);
  await s.log(s.date(7), 10);
  await s.log(s.date(7), null);
  const offsets = [-14, -7, 0, 7];
  const ranges = offsets.map(
    (day) => `${s.date(day)} through ${s.date(day + 6)}`,
  );
  const weeks = offsets.map((day) => weekOf(s.date(day)));
  const states = weeks.map((w) => s.facts(w));
  totals(states[0].summary, 20, 1);
  totals(states[1].summary, 0, 0);
  totals(states[2].summary, 60, 2);
  totals(states[3].summary, 10, 2, 1);
  expect(
    states.every(
      (state) =>
        state.recordId === states[0].recordId &&
        state.revision === states[0].revision,
    ),
  ).toBe(true);
  expect(states[0].summary.activities).toMatchObject([
    { date: s.date(-14), minutes: 20 },
  ]);
  expect(states[3].summary.activities).toMatchObject([
    { date: s.date(7), minutes: 10 },
    { date: s.date(7), minutes: null },
  ]);
  expect(states[2].summary.activities).toMatchObject([
    { date: s.date(0), minutes: 45 },
    { date: s.date(5), minutes: 15 },
  ]);
  expect(states.map((state) => state.summary.open)).toEqual([
    false,
    false,
    false,
    true,
  ]);
  const comparison = await s.send(
    `Compare these weeks in order: ${ranges.join(", ")}. One line each, ISO dates, digits: "START through END: N minutes". For an empty week use "No activity logged" instead of minutes. Where applicable append "so far" and ", N missing duration".`,
    progressRoute(s.date(-14), s.date(13)),
  );
  comparison.assertions.push(
    sameAnswer(
      comparison.assistant,
      ranges
        .map(
          (range, i) =>
            range +
            ": " +
            [
              "20 minutes",
              "No activity logged",
              "60 minutes",
              "10 minutes so far, 1 missing duration",
            ][i],
        )
        .join("\n"),
    ),
  );
  const partial = `${s.date(0)} through ${s.date(2)}`;
  const total = await s.send(
    `Just the total for ${partial}. Use only "START through END: N minutes" with ISO dates and digits.`,
    progressRoute(s.date(0), s.date(2)),
  );
  total.assertions.push(sameAnswer(total.assistant, `${partial}: 45 minutes`));
  expect(weeks.map((w) => s.facts(w))).toEqual(states);
}

export async function approveGoal(s: Scenario, words: string) {
  const turn = await s.send(
    `Save my confirmed activity goal exactly as “${words}”. Show the confirmation card.`,
    { required: ["offer"], ordered: true },
    1,
  );
  unchanged(turn.before, turn.after);
  expect(turn.before.goals).toEqual([]);
  const proposal = card(s.page);
  await expect(proposal).toContainText(words);
  const after = await decide(s, proposal, "Accept", "Goal saved.");
  unchanged(
    { ...turn.after, goals: [{ words, pillar: "movement", status: "active" }] },
    after,
  );
  return after;
}

async function pauseReview(s: Scenario) {
  const [wed] = await plan(s, [2]);
  const goal = "Walk once a week";
  const savedGoal = await approveGoal(s, goal);
  const check: Route = { ...read(s), required: ["readReview"] };
  const save: Route = {
    required: ["saveReview"],
    reviewWeek: s.week,
    ordered: true,
  };
  const start = await s.send(
    `Start my weekly check-in for ${s.range}. Start with "N minutes, N unknown." using digits, then ask a question.`,
    check,
  );
  start.assertions.push(
    /^0 minutes, 1 unknown\.\s+[^.!?\d]+\?$/i.test(start.assistant),
  );
  const helped = "Walking with friends";
  const paused = await s.send(
    `I cannot remember what happened on Wednesday. For what helped I confirm “${helped}”. Save exactly that answer and pause the check-in for ${s.range}.`,
    save,
    1,
  );
  const review = { answers: { helped }, complete: false };
  unchanged({ ...savedGoal, review }, paused.after);
  await s.reopen();
  const resumed = await s.send(
    `Resume my check-in for ${s.range}. Use only "N minutes, N unknown. What helped: ANSWER. Status: open/complete." Choose the correct status.`,
    check,
  );
  unchanged(paused.after, resumed.after, 0);
  resumed.assertions.push(
    sameAnswer(
      resumed.assistant,
      `0 minutes, 1 unknown. What helped: ${helped}. Status: open.`,
    ),
  );
  const finished = await s.send(
    `Finish my check-in for ${s.range} now with just my saved response. Let's discuss what to keep next week.`,
    save,
    1,
  );
  unchanged(
    { ...paused.after, review: { ...review, complete: true } },
    finished.after,
  );
  expect(finished.after.summary.planned).toEqual([wed]);
  await s.send(
    "I'd like to keep the goal and plan just as they are. No changes.",
  );
}

async function settings(page: Page) {
  await page.getByRole("link", { name: "Settings", exact: true }).click();
}

async function preview(page: Page, count: number, reflection = false) {
  await settings(page);
  await button(page, "Review record deletion").click();
  const region = page.getByRole("region", { name: "What will be deleted" });
  await expect(activityCount(region)).toHaveText(String(count));
  const facts = region
    .locator("dl > div")
    .filter({ has: page.locator("dt", { hasText: /^Coaching profiles/ }) });
  if (reflection) await expect(facts.locator("dd")).toHaveText("1");
  else await expect(facts).toHaveCount(0);
  return region;
}
function activityCount(region: Locator) {
  return region
    .locator("dl > div")
    .filter({
      has: region.page().locator("dt", { hasText: /^Completed activities$/ }),
    })
    .locator("dd");
}

async function deletion(s: Scenario) {
  const first = s.page;
  const a = s.date(0),
    b = s.date(2);
  await s.log(a, 20);
  await s.log(b, 45);
  const summary = await s.send(
    `What is saved for ${s.range}? Give only "START through END: N activities, N minutes" with ISO dates and digits.`,
    progressRoute(s.date(0), s.date(6)),
  );
  totals(summary.after.summary, 65, 2);
  expect(summary.after.summary.activities).toMatchObject([
    { type: expect.stringMatching(/^walk$/i), date: a, minutes: 20 },
    { type: expect.stringMatching(/^walk$/i), date: b, minutes: 45 },
  ]);
  summary.assertions.push(
    sameAnswer(summary.assistant, `${s.range}: 2 activities, 65 minutes`),
  );
  const details = await s.send(
    `Read ${s.range} and give activity details in date order. One line each, only "DATE: TYPE, N minutes" with ISO dates and digits.`,
    read(s),
  );
  details.assertions.push(
    sameAnswer(
      details.assistant,
      `${a}: Walk, 20 minutes\n${b}: Walk, 45 minutes`,
    ),
  );
  await settings(first);
  await first.getByLabel("Weekly check-in", { exact: true }).check();
  await first
    .getByRole("combobox", { name: "Day", exact: true })
    .selectOption(String((s.today.dayOfWeek % 7) + 1));
  await button(first, "Save settings").click();
  await expect(
    first.getByText("Settings saved.", { exact: true }),
  ).toBeVisible();
  const original = s.facts();
  unchanged({ ...details.after, weeklyReminder: true }, original);
  const region = await preview(first, 2);
  const confirm = button(region, "Delete coaching record");
  s.page = await s.session();
  await s.log(s.date(4), 10);
  const changed = s.facts();
  expect(changed.revision).toBe(original.revision + 1);
  expect(changed.recordId).toBe(original.recordId);
  expect(changed.summary.activities.slice(0, 2)).toEqual(
    original.summary.activities,
  );
  totals(changed.summary, 75, 3);
  s.page = first;
  await confirm.click();
  await expect(region.getByRole("status")).toHaveText(
    "Your record changed. Review the updated counts before confirming.",
  );
  await expect(activityCount(region)).toHaveText("3");
  unchanged(changed, s.facts(), 0);
  await confirm.click();
  await expect(button(first, "Start my coaching record")).toBeVisible({
    timeout: 15000,
  });
  await expect(first.getByLabel("Confirm your time zone")).toBeVisible();
  await expect(first.getByText(/Convex hosts your record/)).toBeVisible();
  expect(s.snapshot()).toBeNull();
  expect(
    s.ctx.invoke("acceptanceEvidence:removed", {
      accountId: s.accountId,
      recordId: original.recordId,
    }),
  ).toBe(true);
}

async function manageReflection(s: Scenario) {
  const first = s.page;
  const date = s.date(0);
  await s.log(date, 20);
  const logged = s.facts();
  totals(logged.summary, 20, 1);
  const [walk] = logged.summary.activities;
  const original = "A short walk felt good.";
  const updated = "Company made the walk easier.";
  const saved = await s.send(
    `Read ${s.range} and save my exact self-reflection “${original}” for ${walk.entryLabel}, the Walk on ${date}.`,
    { ...read(s), required: ["readWeek", "saveReflection"] },
    1,
  );
  const [item] = saved.after.reflections;
  expect(item.id).toBeTruthy();
  unchanged(
    {
      ...logged,
      reflections: [{ id: item.id, text: original, activityId: walk.id, date }],
    },
    saved.after,
  );
  await button(await preview(first, 1, true), "Cancel").click();
  const second = await s.session();
  const row = (page: Page, text: string) =>
    page
      .getByRole("region", { name: /reflections$/i })
      .getByRole("listitem")
      .filter({ hasText: text });
  for (const page of [first, second]) {
    await openPreviousWeek(page);
    await expect(row(page, original)).toContainText(walk.entryLabel);
  }
  async function remove(text: string) {
    const target = row(second, text);
    await target
      .getByRole("button", { name: /^Remove self-reflection \d/ })
      .click();
    await expect(target.locator("blockquote")).toHaveText(text);
    return target;
  }
  await button(await remove(original), "Cancel").click();
  unchanged(saved.after, s.facts(), 0);
  await remove(original);
  const editor = row(first, original);
  await editor
    .getByRole("button", { name: /^Edit self-reflection \d/ })
    .click();
  await editor.getByRole("textbox").fill(updated);
  await button(editor, "Save changes").click();
  await expect(row(second, updated)).toContainText(walk.entryLabel);
  await expect(row(first, updated)).toContainText(walk.entryLabel);
  await expect(
    second.getByRole("region", { name: /reflections$/i }).getByRole("alert"),
  ).toContainText("Open it again to review the latest text.");
  await expect(second.locator("blockquote")).toHaveCount(0);
  unchanged(
    { ...saved.after, reflections: [{ ...item, text: updated }] },
    s.facts(),
  );
  await button(await remove(updated), "Remove self-reflection").click();
  for (const page of [first, second]) {
    await expect(row(page, original)).toHaveCount(0);
    await expect(row(page, updated)).toHaveCount(0);
    const week = page
      .getByRole("region")
      .filter({ has: page.getByRole("navigation", { name: "Browse weeks" }) });
    await expect(completedRow(week, date, "Walk", 20)).toContainText(
      walk.entryLabel,
    );
  }
  unchanged(logged, s.facts(), 3);
  await preview(first, 1);
}

export const recordCases = {
  "duration-week": duration,
  "cross-tab-refusal": decisions,
  "stale-acceptance": decisions,
  reconsideration: decisions,
  "undo-skip": decisions,
  "remove-link": decisions,
  "corrected-premise": correctedPremise,
  "stale-plan": stalePlan,
  "revised-week": revised,
  "move-across-week": moveWeek,
  "correct-remove-outing": correctRemove,
  "unknown-statuses": unknown,
  "record-review-deletion": deletion,
  "activity-plan-credit": credit,
  "requested-dates": requestedDates,
  "pause-resume-check-in": pauseReview,
  "manage-reflection": manageReflection,
} satisfies Partial<Record<CaseId, (s: Scenario) => Promise<void>>>;
