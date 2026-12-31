import type { PlanChange } from "./planChanges";
import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { newPilot, startFixtureRecord, startFixtureWork } from "./test.setup";
import { schedule } from "./reminderSchedule";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const due = "2026-12-18T14:00Z";
async function setup(start = due) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(start));
  vi.stubEnv("SITE_URL", "https://coach.example.test");
  vi.stubEnv("REMINDER_FROM", "jack@example.test");
  vi.stubEnv("RESEND_API_KEY", "fake");
  const accepted = new Set<string>();
  const mail = vi.fn(async (_url: string, request: RequestInit) => {
    accepted.add(new Headers(request.headers).get("Idempotency-Key")!);
    return Response.json({ id: "fake-id" });
  });
  vi.stubGlobal("fetch", mail);
  const { t, alice, bob } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  const fridayId = await t.run(async ({ db }) => {
    const week = "2026-W51";
    const planId = await db.insert("weeklyPlans", { recordId, week });
    const activity = {
      type: "Walk",
      pillar: "movement" as const,
      goalIds: [],
      times: 1,
      criteria: {
        kind: "minutes" as const,
        minutes: 30,
        intensity: "moderate",
      },
      schedule: "",
      date: "2026-12-18",
    };
    return db.insert("plannedActivities", {
      recordId,
      planId,
      originalWeek: week,
      effectiveWeek: week,
      version: 1,
      state: "active",
      original: activity,
      effective: activity,
    });
  });
  const settings = {
    recordId,
    timeZone: "America/Chicago",
    weekly: { enabled: true, weekday: 5, time: "08:00" },
    daily: { enabled: true, fallbackTime: "08:00" },
  };
  const update = (args = settings) =>
    alice.mutation(api.reminders.update, args);
  const claim = () =>
    t.mutation(internal.reminders.dispatchDue, { now: Date.now() });
  const finish = async () => {
    await vi.advanceTimersByTimeAsync(10);
    await t.finishInProgressScheduledFunctions();
  };
  async function tick(at = due) {
    vi.setSystemTime(new Date(at));
    await claim();
    await finish();
  }
  const deliveries = () =>
    t.run(({ db }) => db.query("reminderDeliveries").collect());
  const turn = { recordId, turnId: "1", conversationId: "tab" };
  await startFixtureWork(alice, {
    ...turn,
    consentVersion: 1,
    sequence: 1,
  });
  return {
    t,
    alice,
    bob,
    turn,
    recordId,
    fridayId,
    settings,
    update,
    tick,
    claim,
    finish,
    mail,
    deliveries,
    accepted,
  };
}

test("one email covers the invitations still due", async () => {
  const { tick, mail, update, deliveries, claim, finish, alice } =
    await setup();
  await tick();
  expect(mail).not.toHaveBeenCalled();
  expect(await alice.query(api.reminders.preferences)).toMatchObject({
    weekly: { enabled: false, weekday: 7, time: "18:00" },
    daily: { enabled: false },
  });
  await update();
  await Promise.all([claim(), claim()]);
  await finish();
  await tick();
  expect(mail).toHaveBeenCalledTimes(1);
  expect((await deliveries())[0].slots).toHaveLength(2);
  expect(mail.mock.calls[0][1].body).not.toContain("Walk");
});

test("missing mail configuration leaves due invitations available for a later retry", async () => {
  const { t, recordId, update, tick, deliveries, mail } = await setup();
  await update();
  vi.stubEnv("REMINDER_FROM", "");
  await tick();
  expect(await deliveries()).toEqual([]);
  expect(mail).not.toHaveBeenCalled();
  expect(
    (await t.run(({ db }) => db.get("records", recordId)))?.nextDue,
  ).toBeLessThan(Date.parse("2026-12-18T14:06Z"));
  vi.stubEnv("REMINDER_FROM", "jack@example.test");
  await tick("2026-12-18T14:06Z");
  expect(mail).toHaveBeenCalledTimes(1);
  expect(await deliveries()).toMatchObject([{ status: "sent", attempts: 1 }]);
});

test("a time zone edit from a stale device preserves a later email opt-out", async () => {
  const { alice, recordId, settings, update } = await setup();
  await update();
  await update({ ...settings, weekly: { ...settings.weekly, enabled: false } });
  await alice.mutation(api.reminders.update, {
    recordId,
    timeZone: "America/New_York",
  });
  expect(await alice.query(api.reminders.preferences)).toMatchObject({
    timeZone: "America/New_York",
    weekly: { enabled: false },
  });
});

test("a partial preference update can clear the daily fallback time", async () => {
  const { alice, recordId, update } = await setup();
  await update();
  await alice.mutation(api.reminders.update, {
    recordId,
    daily: { fallbackTime: null },
  });
  expect((await alice.query(api.reminders.preferences)).daily).toEqual({
    enabled: true,
  });
});

test("a missing provider key does not count as a sending attempt on retry", async () => {
  const { update, tick, mail, deliveries } = await setup();
  mail.mockRejectedValueOnce(new Error("connection lost"));
  await update();
  await tick();
  expect(await deliveries()).toMatchObject([
    { status: "pending", attempts: 1 },
  ]);
  vi.stubEnv("RESEND_API_KEY", "");
  await tick("2026-12-18T14:06Z");
  expect(await deliveries()).toMatchObject([
    { status: "pending", attempts: 1 },
  ]);
  expect(mail).toHaveBeenCalledTimes(1);
  vi.stubEnv("RESEND_API_KEY", "fake");
  await tick("2026-12-18T14:12Z");
  expect(await deliveries()).toMatchObject([{ status: "sent", attempts: 2 }]);
  expect(mail).toHaveBeenCalledTimes(2);
});

test.each(["move", "complete"])(
  "only weekly remains after %s",
  async (change) => {
    const {
      alice,
      turn,
      fridayId,
      recordId,
      update,
      claim,
      finish,
      deliveries,
    } = await setup();
    await update();
    await claim();
    if (change === "move") {
      const { id } = await alice.mutation(internal.proposals.offer, {
        ...turn,
        reason: "Move",
        change: {
          kind: "reviseActivity",
          plannedId: fridayId,
          patch: { date: "2026-12-19" },
        },
      });
      await alice.mutation(api.proposals.respond, {
        recordId,
        proposalId: id,
        decision: "accept",
      });
    } else {
      await alice.mutation(api.activities.log, {
        recordId,
        plannedId: fridayId,
        submissionId: "done",
        activity: { type: "Walk", minutes: 30, date: "2026-12-18" },
      });
    }
    await finish();
    expect(await deliveries()).toMatchObject([
      { slots: ["weekly:2026-W51"], status: "sent" },
    ]);
  },
);

test.each(["disable", "revoke", "delete"])(
  "recheck before sending after %s",
  async (change) => {
    const {
      t,
      alice,
      recordId,
      update,
      settings,
      claim,
      finish,
      mail,
      deliveries,
    } = await setup();
    await update();
    await claim();
    if (change === "disable") {
      await update({
        ...settings,
        weekly: { ...settings.weekly, enabled: false },
        daily: { ...settings.daily, enabled: false },
      });
    } else if (change === "revoke") {
      await t.mutation(internal.pilot.setInvite, {
        email: "alice@example.test",
        enabled: false,
      });
    } else {
      const { revision } = await alice.query(api.records.previewDeletion, {
        recordId,
      });
      await alice.mutation(api.records.confirmDeletion, { recordId, revision });
    }
    await finish();
    expect(mail).not.toHaveBeenCalled();
    if (change === "delete") expect(await deliveries()).toEqual([]);
    if (change === "revoke") {
      const nextDue = (await t.run(({ db }) => db.get("records", recordId)))
        ?.nextDue;
      expect(nextDue).toBeGreaterThanOrEqual(Date.parse("2026-12-18T15:00Z"));
      expect(nextDue).toBeLessThan(Date.parse("2026-12-18T15:01Z"));
    }
  },
);

test("reinstating an invitation before a late activity reminder still delivers it that day", async () => {
  const { t, update, settings, tick, deliveries, fridayId, recordId } =
    await setup("2026-12-19T05:00Z");
  await update({
    ...settings,
    weekly: { enabled: true, weekday: 5, time: "23:15" },
    daily: { enabled: true, fallbackTime: "23:45" },
  });
  const invite = (enabled: boolean) =>
    t.mutation(internal.pilot.setInvite, {
      email: "alice@example.test",
      enabled,
    });
  await invite(false);
  await tick("2026-12-19T05:15Z");
  expect(await deliveries()).toEqual([]);
  expect((await t.run(({ db }) => db.get("records", recordId)))?.nextDue).toBe(
    Date.parse("2026-12-19T05:45Z"),
  );
  vi.setSystemTime(new Date("2026-12-19T05:20Z"));
  await invite(true);
  await tick("2026-12-19T05:45Z");
  expect(await deliveries()).toMatchObject([
    {
      status: "sent",
      slots: [`daily:${fridayId}:2026-12-18`, "weekly:2026-W51"],
    },
  ]);
});

test("Sunday's chat can postpone Monday's activity reminder before the weekly rollover", async () => {
  const { alice, recordId, turn, fridayId, tick, mail } =
    await setup("2026-12-21T05:59Z");
  const { id } = await alice.mutation(internal.proposals.offer, {
    ...turn,
    reason: "Move to Monday",
    change: {
      kind: "reviseActivity",
      plannedId: fridayId,
      patch: { date: "2026-12-21", localTime: "09:00" },
    },
  });
  await alice.mutation(api.proposals.respond, {
    recordId,
    proposalId: id,
    decision: "accept",
  });
  await alice.mutation(api.reminders.update, {
    recordId,
    daily: { enabled: true },
  });
  const occurrenceId = `daily:${fridayId}:2026-12-21`;
  expect(await alice.query(internal.reminders.eligible, turn)).toMatchObject([
    { occurrenceId, localTime: "2026-12-21T09:00" },
  ]);
  await alice.mutation(internal.reminders.postpone, {
    ...turn,
    occurrenceId,
    until: "2026-12-21T10:00",
  });
  await tick("2026-12-21T15:00Z");
  expect(mail).not.toHaveBeenCalled();
  await tick("2026-12-21T16:00Z");
  expect(mail).toHaveBeenCalledTimes(1);
});

test("postponement survives midnight and a finished check-in suppresses weekly", async () => {
  const { alice, turn, recordId, update, tick, mail } = await setup();
  await update();
  await alice.mutation(internal.coachingFacts.saveReview, {
    expectedVersion: 0,
    ...turn,
    week: "2026-W51",
    answers: {},
    complete: true,
  });
  const [slot] = await alice.query(internal.reminders.eligible, turn);
  const before = await alice.query(api.records.previewDeletion, { recordId });
  await alice.mutation(internal.reminders.postpone, {
    ...turn,
    occurrenceId: slot.occurrenceId,
    until: "2026-12-19T09:00",
  });
  await expect(
    alice.mutation(api.records.confirmDeletion, {
      recordId,
      revision: before.revision,
    }),
  ).resolves.toBe("stale");
  await tick();
  await tick("2026-12-19T14:59Z");
  expect(mail).not.toHaveBeenCalled();
  await tick("2026-12-19T15:00Z");
  expect(mail).toHaveBeenCalledTimes(1);
});

test("an ambiguous retry cannot duplicate a delivery", async () => {
  const { mail, accepted, update, tick, deliveries } = await setup();
  const send = mail.getMockImplementation()!;
  mail.mockImplementation(async (...args) => {
    await send(...args);
    throw new Error("lost");
  });
  await update();
  await tick();
  vi.stubEnv("SITE_URL", "https://changed.example.test");
  vi.stubEnv("REMINDER_FROM", "");
  await tick("2026-12-18T14:10Z");
  expect(mail).toHaveBeenCalledTimes(2);
  const [[, first], [, second]] = mail.mock.calls;
  expect(second.body).toBe(first.body);
  expect(second.headers).toEqual(first.headers);
  expect(accepted.size).toBe(1);
  expect([...accepted][0]).toBeTruthy();
  await tick("2026-12-19T14:00Z");
  expect(mail).toHaveBeenCalledTimes(2);
  expect(await deliveries()).toMatchObject([{ status: "uncertain" }]);
});

test.each([
  ["2026-03-08T08:30Z", "02:30"],
  ["2026-11-01T06:30Z", "01:30"],
])("local clock changes yield one occurrence at %s", async (at, time) => {
  const before = new Date(Date.parse(at) - 60000).toISOString();
  const { settings, update, tick, mail } = await setup(before);
  await update({ ...settings, weekly: { enabled: true, weekday: 7, time } });
  await tick(before);
  expect(mail).not.toHaveBeenCalled();
  await tick(at);
  expect(mail).toHaveBeenCalledTimes(1);
  await tick(new Date(Date.parse(at) + 3600000).toISOString());
  expect(mail).toHaveBeenCalledTimes(1);
});

test("preferences and postponements require this record and the current running turn", async () => {
  const { alice, bob, settings, turn, update } = await setup();
  await startFixtureRecord(bob);
  await expect(bob.mutation(api.reminders.update, settings)).rejects.toThrow(
    "ACTIVE_RECORD_REQUIRED",
  );
  await expect(
    update({ ...settings, daily: { enabled: true, fallbackTime: "24:60" } }),
  ).rejects.toThrow();
  await expect(update({ ...settings, timeZone: "+01:00" })).rejects.toThrow();
  await update();
  const [slot] = await alice.query(internal.reminders.eligible, turn);
  const args = {
    ...turn,
    occurrenceId: slot.occurrenceId,
    until: "2026-12-18T09:00",
  };
  await expect(
    bob.mutation(internal.reminders.postpone, args),
  ).rejects.toThrow();
  await expect(
    alice.mutation(internal.reminders.postpone, {
      ...args,
      conversationId: "other",
    }),
  ).rejects.toThrow();
  await alice.mutation(internal.coachTurns.reserve, {
    ...turn,
    consentVersion: 1,
    turnId: "new",
    sequence: 2,
  });
  await expect(
    alice.mutation(internal.reminders.postpone, args),
  ).rejects.toThrow();
});

test("explicit times override fallback and edits cannot rearm accepted occasions", async () => {
  const { alice, turn, settings, update, tick, mail, fridayId } = await setup();
  await update({ ...settings, weekly: { ...settings.weekly, enabled: false } });
  async function revise(localTime: string) {
    const { id } = await alice.mutation(internal.proposals.offer, {
      ...turn,
      reason: "Adjust",
      change: {
        kind: "reviseActivity",
        plannedId: fridayId,
        patch: { localTime },
      },
    });
    await alice.mutation(api.proposals.respond, {
      recordId: turn.recordId,
      proposalId: id,
      decision: "accept",
    });
  }
  const [slot] = await alice.query(internal.reminders.eligible, turn);
  await alice.mutation(internal.reminders.postpone, {
    ...turn,
    occurrenceId: slot.occurrenceId,
    until: "2026-12-18T09:00",
  });
  await revise("11:00");
  await tick();
  expect(mail).not.toHaveBeenCalled();
  await tick("2026-12-18T15:00Z");
  expect(mail).not.toHaveBeenCalled();
  await tick("2026-12-18T17:00Z");
  expect(mail).toHaveBeenCalledTimes(1);
  turn.turnId = "next";
  await startFixtureWork(alice, {
    ...turn,
    consentVersion: 1,
    sequence: 2,
  });
  await revise("12:00");
  await tick("2026-12-18T18:00Z");
  expect(mail).toHaveBeenCalledTimes(1);
});

test.each(["recipient", "coverage", "deadline"])(
  "ambiguous sends retire on changed %s",
  async (reason) => {
    const {
      t,
      alice,
      recordId,
      update,
      settings,
      mail,
      tick,
      deliveries,
      turn,
    } = await setup();
    mail.mockRejectedValue(new Error("private provider error"));
    await update({
      ...settings,
      daily: { ...settings.daily, enabled: reason !== "deadline" },
    });
    const occurrenceId = "weekly:2026-W51";
    await tick();
    await expect(
      alice.mutation(internal.reminders.postpone, {
        ...turn,
        occurrenceId,
        until: "2026-12-18T11:00",
      }),
    ).rejects.toThrow();
    if (reason === "recipient") {
      await t.run(async ({ db }) => {
        const record = await db.get("records", recordId);
        await db.patch("users", record!.accountId, {
          verifiedEmail: "new@example.test",
        });
      });
      await t.mutation(internal.pilot.setInvite, {
        email: "new@example.test",
        enabled: true,
      });
    }
    if (reason === "coverage")
      await update({
        ...settings,
        daily: { ...settings.daily, enabled: false },
      });
    await tick(
      reason === "deadline" ? "2026-12-19T14:00Z" : "2026-12-18T14:10Z",
    );
    expect(mail).toHaveBeenCalledTimes(1);
    const [delivery] = await deliveries();
    expect(delivery.status).toBe("uncertain");
    expect(delivery.request).toBeUndefined();
    expect(JSON.stringify(delivery)).not.toContain("private provider error");
  },
);

test("a delivery retry preserves the reserved request and the person's deletion preview", async () => {
  const { t, alice, recordId, update, mail, tick, deliveries, finish } =
    await setup();
  await update();
  const { revision } = await alice.query(api.records.previewDeletion, {
    recordId,
  });
  const reservation = await t.mutation(internal.reminders.prepare, {
    recordId,
  });
  await tick("2026-12-18T14:10Z");
  expect(mail).toHaveBeenCalledTimes(1);
  expect(mail.mock.calls[0][1].body).toBe(reservation!.request.body);
  expect(await deliveries()).toMatchObject([{ status: "sent", attempts: 2 }]);
  await expect(
    alice.mutation(api.records.confirmDeletion, { recordId, revision }),
  ).resolves.toBe("deleting");
  await finish();
  expect(await deliveries()).toEqual([]);
  expect(await t.run(({ db }) => db.query("reminderSlots").collect())).toEqual(
    [],
  );
});

test("future daily postponements cannot hide a due check-in from an older week", async () => {
  const { t, fridayId, settings, update, tick, mail, deliveries } =
    await setup("2026-11-27T14:00Z");
  await update({
    ...settings,
    daily: { enabled: true, fallbackTime: "23:00" },
  });
  await t.run(async ({ db }) => {
    const plan = (await db.get("plannedActivities", fridayId))!;
    const {
      recordId,
      planId,
      original,
      originalWeek,
      effective,
      effectiveWeek,
      version,
      state,
    } = plan;
    for (let i = 0; i < 100; i++) {
      const plannedId = await db.insert("plannedActivities", {
        recordId,
        planId,
        original,
        originalWeek,
        effective,
        effectiveWeek,
        version,
        state,
      });
      await db.insert("reminderSlots", {
        recordId,
        plannedId,
        date: "2026-12-18",
        occurrenceId: `daily:${plannedId}:2026-12-18`,
        until: "2026-12-19T10:00",
        postponedEnd: "2026-12-19",
      });
    }
    await db.insert("reminderSlots", {
      recordId,
      date: "2026-11-27",
      occurrenceId: "weekly:2026-W48",
      until: "2026-12-18T07:00",
      postponedEnd: "2026-12-25",
    });
    await db.insert("reviews", {
      recordId,
      week: "2026-W50",
      answers: {},
      complete: true,
    });
  });
  await tick("2026-12-18T13:00Z");
  expect(mail).toHaveBeenCalledTimes(1);
  expect(await deliveries()).toMatchObject([
    { slots: ["weekly:2026-W48"], status: "sent" },
  ]);
});

test("a postponed weekly slot expires at the next configured check-in", async () => {
  const { alice, turn, update, settings, tick, deliveries } =
    await setup("2026-12-21T00:00Z");
  await update({
    ...settings,
    weekly: { enabled: true, weekday: 7, time: "18:00" },
  });
  await alice.mutation(internal.reminders.postpone, {
    ...turn,
    occurrenceId: "weekly:2026-W51",
    until: "2026-12-21T09:00",
  });
  await tick("2026-12-28T00:00Z");
  expect(await deliveries()).toMatchObject([
    { slots: ["weekly:2026-W52"], status: "sent" },
  ]);
});

test("a distant postponement follows current local time and ends at the updated same-day slot", async () => {
  const { alice, turn, update, settings, tick, deliveries, mail } =
    await setup("2026-12-07T00:00Z");
  await update({
    ...settings,
    weekly: { enabled: true, weekday: 7, time: "18:00" },
  });
  await alice.mutation(internal.reminders.postpone, {
    ...turn,
    occurrenceId: "weekly:2026-W49",
    until: "2026-12-21T09:00",
  });
  await alice.mutation(internal.coachingFacts.saveReview, {
    expectedVersion: 0,
    ...turn,
    week: "2026-W51",
    answers: {},
    complete: true,
  });
  await update({
    ...settings,
    timeZone: "America/Los_Angeles",
    weekly: { enabled: true, weekday: 1, time: "10:00" },
  });
  await tick("2026-12-21T16:59Z");
  expect(mail).not.toHaveBeenCalled();
  await tick("2026-12-21T17:00Z");
  expect(await deliveries()).toMatchObject([
    {
      slots: ["weekly:2026-W49"],
      deadline: Date.parse("2026-12-21T18:00Z"),
    },
  ]);
});

test.each(["expired", "deleting"])(
  "late provider acceptance when the delivery is %s",
  async (state) => {
    const { t, alice, recordId, update, tick, deliveries, mail } =
      await setup();
    await update();
    let release!: (response: Response) => void;
    const response = new Promise<Response>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const submitted = new Promise<void>((resolve) => {
      started = resolve;
    });
    mail.mockImplementationOnce(() => {
      started();
      return response;
    });
    const inflight = t.action(internal.reminderDelivery.deliver, { recordId });
    await submitted;
    if (state === "expired") {
      await tick("2026-12-19T14:00Z");
      expect(await deliveries()).toMatchObject([{ status: "uncertain" }]);
    } else {
      const { revision } = await alice.query(api.records.previewDeletion, {
        recordId,
      });
      await alice.mutation(api.records.confirmDeletion, { recordId, revision });
    }
    release(Response.json({ id: "late-acceptance" }));
    await inflight;
    expect(mail).toHaveBeenCalledTimes(1);
    const [row] = await deliveries();
    if (state === "expired") {
      expect(row).toMatchObject({
        status: "sent",
        providerId: "late-acceptance",
      });
      expect(row.retryAt).toBeUndefined();
    } else {
      expect(row.status).toBe("pending");
      expect(row.providerId).toBeUndefined();
    }
  },
);

test("Sunday call moves, floats and returns", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-20T18:00:00Z"));
  const { t, alice } = await newPilot();
  const recordId = await startFixtureRecord(alice);
  await alice.mutation(api.reminders.update, {
    recordId,
    timeZone: "America/Chicago",
    weekly: { enabled: false, weekday: 7, time: "18:00" },
    daily: { enabled: true, fallbackTime: "08:00" },
  });
  const week = "2026-W51",
    nextWeek = "2026-W52",
    asOf = "2026-12-20";
  const read = (week: string) => alice.query(api.weekly.get, { week, asOf });
  const call = {
    type: "Call",
    date: asOf,
    localTime: "17:00",
    pillar: "connection",
    criteria: { kind: "done" },
    schedule: "",
  } as const;
  await alice.mutation(api.planChanges.apply, {
    recordId,
    revision: (await read(week)).revision,
    change: { kind: "createWeek", week, activities: [call] },
  });
  const [{ id }] = (await read(week)).planned;
  const slots = () =>
    t.run(
      async (ctx) =>
        (
          await schedule(
            ctx,
            (await ctx.db.get("records", recordId))!,
            Date.now(),
            "coach",
          )
        ).slots,
    );
  expect(await slots()).toMatchObject([{ plannedId: id, date: asOf }]);
  async function revise(source: string, date: string | null) {
    await alice.mutation(api.planChanges.apply, {
      recordId,
      revision: (await read(source)).revision,
      change: { kind: "reviseActivity", plannedId: id, patch: { date } },
    });
    const [original, next] = await Promise.all([read(week), read(nextWeek)]);
    return {
      originalMoves: original.rescheduled,
      original: original.planned.map((p) => p.id),
      next: next.planned.map((p) => p.id),
    };
  }
  const moved = await revise(week, "2026-12-21");
  expect(moved).toEqual({ originalMoves: [id], original: [], next: [id] });
  expect(await slots()).toMatchObject([{ plannedId: id, date: "2026-12-21" }]);
  const cleared = await revise(nextWeek, null);
  expect(cleared).toEqual(moved);
  const floating = { next: cleared.next, dailySlots: (await slots()).length };
  expect(floating).toEqual({ next: [id], dailySlots: 0 });
  const restored = {
    ...(await revise(nextWeek, asOf)),
    time: (await read(week)).planned[0].localTime,
  };
  expect(restored).toEqual({
    originalMoves: [],
    original: [id],
    next: [],
    time: "17:00",
  });
  expect(await slots()).toMatchObject([
    { plannedId: id, date: asOf, due: Date.parse("2026-12-20T23:00Z") },
  ]);
});

async function sharedWalk() {
  const { alice, turn, recordId, fridayId } = await setup();
  const week = "2026-W51";
  const date = "2026-12-18";
  await alice.mutation(api.planChanges.apply, {
    recordId,
    revision: 0,
    change: {
      kind: "addActivity",
      week,
      activity: {
        type: "Time together",
        pillar: "connection",
        criteria: { kind: "done" },
        schedule: "Morning",
        date,
      },
    },
  });
  const connectionId = (
    await alice.query(api.weekly.get, { week, asOf: date })
  ).planned.find((item) => item.pillar === "connection")!.id;
  await alice.mutation(api.reminders.update, {
    recordId,
    daily: { enabled: true, fallbackTime: "08:00" },
  });
  const eligible = () => alice.query(internal.reminders.eligible, turn);
  const activity = { type: "Walk", minutes: 30, date };
  const { activityId } = await alice.mutation(api.activities.log, {
    recordId,
    plannedId: fridayId,
    submissionId: "walk",
    activity,
  });
  expect(await eligible()).toHaveLength(1);
  const { id } = await alice.mutation(internal.proposals.offer, {
    ...turn,
    reason: "With a friend",
    change: {
      kind: "linkActivity",
      plannedId: connectionId,
      activityId,
      basis: "shared",
    },
  });
  await alice.mutation(api.proposals.respond, {
    recordId,
    proposalId: id,
    decision: "accept",
  });
  expect(await eligible()).toEqual([]);
  return {
    alice,
    recordId,
    activityId,
    activity,
    eligible,
    connectionId,
    date,
    week,
  };
}

test.each([{ pillar: "nutrition" }, { type: "Eat beans" }] as const)(
  "a shared match requires new approval after a target change %o",
  async (patch) => {
    const {
      alice,
      recordId,
      activityId,
      activity,
      eligible,
      connectionId,
      date,
      week,
    } = await sharedWalk();
    const summary = () => alice.query(api.weekly.get, { week, asOf: date });
    async function revise(
      change: Extract<PlanChange, { kind: "reviseActivity" }>["patch"],
    ) {
      await alice.mutation(api.planChanges.apply, {
        recordId,
        revision: (await summary()).revision,
        change: {
          kind: "reviseActivity",
          plannedId: connectionId,
          patch: change,
        },
      });
      return (await summary()).planned.find((item) => item.id === connectionId)!
        .outcome;
    }
    await alice.mutation(api.activities.correct, {
      recordId,
      activityId,
      expectedVersion: 1,
      activity: { ...activity, minutes: 10 },
    });
    expect(await revise({ schedule: "After lunch" })).toMatchObject({
      status: "fulfilled",
    });
    expect(await eligible()).toEqual([]);
    expect(await revise(patch)).toMatchObject({
      status: "unknown",
      reason: "incompatible_link",
    });
    expect(await eligible()).toMatchObject([
      { occurrenceId: `daily:${connectionId}:${date}` },
    ]);
  },
);

test("correcting a shared walk reopens only the commitments that no longer match", async () => {
  const {
    alice,
    recordId,
    activityId,
    activity,
    eligible,
    connectionId,
    date,
  } = await sharedWalk();
  await alice.mutation(api.activities.correct, {
    recordId,
    activityId,
    expectedVersion: 1,
    activity: { ...activity, date: "2026-12-11" },
  });
  expect(await eligible()).toMatchObject([
    { occurrenceId: `daily:${connectionId}:${date}` },
  ]);
  await alice.mutation(api.activities.correct, {
    recordId,
    activityId,
    expectedVersion: 2,
    activity: { ...activity, type: "Run" },
  });
  expect(await eligible()).toHaveLength(2);
});

test("delivery prepares Monday routines in the new zone before the rollover worker runs", async () => {
  const { alice, recordId, t, tick, mail } = await setup();
  await alice.mutation(api.planChanges.apply, {
    recordId,
    revision: 0,
    change: {
      kind: "addActivity",
      week: "2026-W51",
      activity: {
        type: "Walk",
        criteria: { kind: "done" },
        schedule: "",
        localTime: "00:00",
        date: "2026-12-14",
        repeat: { kind: "routine", ongoing: true },
      },
    },
  });
  await alice.mutation(api.reminders.update, {
    recordId,
    timeZone: "America/New_York",
    daily: { enabled: true },
  });
  await tick("2026-12-21T05:00Z");
  expect(mail).toHaveBeenCalledTimes(1);
  expect(
    await t.mutation(internal.routines.rollover, { now: Date.now() }),
  ).toBe(0);
});

test.each([true, false])(
  "retry after a goal pause respects remaining weekly coverage %s",
  async (weekly) => {
    const {
      t,
      alice,
      recordId,
      fridayId,
      update,
      settings,
      tick,
      mail,
      deliveries,
    } = await setup();
    const id = await alice.mutation(api.goals.create, {
      recordId,
      words: "Walk",
      pillar: "movement",
      revision: (await alice.query(api.goals.list, { recordId })).revision,
    });
    await alice.mutation(api.planChanges.apply, {
      recordId,
      revision: 0,
      change: {
        kind: "reviseActivity",
        plannedId: fridayId,
        patch: { goalIds: [id] },
      },
    });
    await update({
      ...settings,
      weekly: { ...settings.weekly, enabled: weekly },
    });
    const pending = await t.mutation(internal.reminders.prepare, { recordId });
    const history = () =>
      t.run(({ db }) => db.query("reminderSlots").collect());
    const reserved = await history();
    const { labels, ...selected } = await alice.query(api.goals.previewPause, {
      recordId,
      id,
    });
    expect(selected.actions).toEqual([fridayId]);
    await alice.mutation(api.goals.change, {
      recordId,
      id,
      status: "paused",
      revision: selected.revision,
      selected,
    });
    expect(await history()).toEqual(reserved);
    await tick("2026-12-18T14:10Z");
    expect(mail).toHaveBeenCalledTimes(weekly ? 1 : 0);
    if (weekly)
      expect(mail.mock.calls[0][1].body).toEqual(pending!.request.body);
    expect((await deliveries())[0]).toMatchObject({
      _id: pending!.deliveryId,
      status: weekly ? "sent" : "uncertain",
    });
  },
);

test("a suppressed daily slot alone leaves a weekly retry on its original key", async () => {
  const { t, recordId, fridayId, update, tick, mail } = await setup();
  await update();
  const pending = await t.mutation(internal.reminders.prepare, { recordId });
  await t.run(async ({ db }) => {
    const slot = await db
      .query("reminderSlots")
      .withIndex("by_record_slot", (q) =>
        q
          .eq("recordId", recordId)
          .eq("occurrenceId", `daily:${fridayId}:2026-12-18`),
      )
      .unique();
    await db.patch("reminderSlots", slot!._id, { paused: true });
  });
  await tick("2026-12-18T14:10Z");
  expect(mail).toHaveBeenCalledTimes(1);
  const wire = mail.mock.calls[0][1];
  expect(new Headers(wire.headers).get("Idempotency-Key")).toEqual(
    pending!.deliveryId,
  );
  expect(wire.body).toEqual(pending!.request.body);
});
