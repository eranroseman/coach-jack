import { expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { weekOf } from "./domain/calendar";
import { newPilot, startFixtureRecord } from "./test.setup";

const date = "2027-01-06";
const week = weekOf(date);

async function newPerson(t: Awaited<ReturnType<typeof newPilot>>["t"]) {
  const userId = await t.mutation(internal.auth.createPasswordUser, {
    method: { name: "usernamePassword", profile: {} },
  });
  return { userId, person: t.withIdentity({ subject: userId }) };
}

async function planned(times = 1) {
  vi.useFakeTimers({ now: new Date("2027-01-06T18:00:00Z") });
  const fixture = await newPilot();
  const { alice } = fixture;
  const recordId = await startFixtureRecord(alice);
  await alice.mutation(api.planChanges.apply, {
    recordId,
    revision: 0,
    change: {
      kind: "createWeek",
      week,
      activities: [
        {
          type: "Walk",
          pillar: "movement",
          date: times > 1 ? null : date,
          times,
          schedule: "After lunch",
          criteria: { kind: "minutes", minutes: 20 },
        },
      ],
    },
  });
  const [plan] = (await alice.query(api.weekly.get, { week, asOf: date }))
    .planned;
  const args = {
    recordId,
    activity: {
      type: "Walk",
      pillar: "movement" as const,
      date,
      week,
      minutes: 20,
    },
    plan: {
      plannedId: plan.id,
      type: plan.type,
      pillar: plan.pillar,
      week,
      criteria: plan.criteria,
    },
  };
  const read = () => alice.query(api.weekly.get, { week, asOf: date });
  return { ...fixture, recordId, plan, args, read };
}

test("an invite code admits one new account", async () => {
  const { t } = await newPilot();
  const code = await t.mutation(internal.inviteCodes.create, {});
  const first = await newPerson(t);
  const second = await newPerson(t);

  await expect(first.person.query(api.records.current)).rejects.toThrow(
    "INVITATION_REQUIRED",
  );
  await expect(
    first.person.mutation(api.inviteCodes.redeem, { code: "WRONG" }),
  ).resolves.toBe("invalid");
  await expect(
    first.person.mutation(api.inviteCodes.redeem, {
      code: ` ${code.toLowerCase()} `,
    }),
  ).resolves.toBe("admitted");
  // A lost response can be retried without using another code.
  await expect(
    first.person.mutation(api.inviteCodes.redeem, { code }),
  ).resolves.toBe("admitted");
  await expect(
    second.person.mutation(api.inviteCodes.redeem, { code }),
  ).resolves.toBe("invalid");

  await expect(first.person.query(api.pilot.viewer)).resolves.toEqual({
    status: "admitted",
  });
  await expect(second.person.query(api.pilot.viewer)).resolves.toEqual({
    status: "invitationRequired",
    verifiedEmail: null,
  });
  await expect(t.mutation(api.inviteCodes.redeem, { code })).rejects.toThrow(
    "SIGN_IN_REQUIRED",
  );
  const stored = await t.run((ctx) => ctx.db.query("inviteCodes").collect());
  expect(JSON.stringify(stored)).not.toContain(code.replaceAll("-", ""));
});

test("a repeated phone log saves once and keeps its match", async () => {
  const { alice, args, read } = await planned();
  const send = () =>
    alice.mutation(api.phone.log, { ...args, submissionId: "phone-1" });
  const first = await send();
  await expect(send()).resolves.toEqual(first);
  expect(first).toMatchObject({ status: "saved", matched: true });
  const saved = await read();
  expect(saved.completedCount).toBe(1);
  expect(saved.planned[0].outcome.status).toBe("fulfilled");
  await expect(
    alice.mutation(api.phone.log, {
      ...args,
      submissionId: "phone-1",
      activity: { ...args.activity, minutes: 25 },
    }),
  ).rejects.toThrow("SUBMISSION_MISMATCH");
});

test("two offline logs for one repeated plan both keep their match", async () => {
  const { alice, args, read } = await planned(3);
  for (const submissionId of ["phone-1", "phone-2"])
    await expect(
      alice.mutation(api.phone.log, { ...args, submissionId }),
    ).resolves.toMatchObject({ matched: true });
  expect((await read()).planned[0].fulfilledCount).toBe(2);
});

test("a late log survives a changed plan and reports the dropped match again", async () => {
  const { alice, args, plan, recordId, read } = await planned();
  const { revision } = await read();
  await alice.mutation(api.planChanges.apply, {
    recordId,
    revision,
    change: {
      kind: "reviseActivity",
      plannedId: plan.id,
      patch: { criteria: { kind: "minutes", minutes: 40 } },
    },
  });
  const send = () =>
    alice.mutation(api.phone.log, { ...args, submissionId: "phone-1" });
  const first = await send();
  expect(first).toMatchObject({ status: "saved", matched: false });
  await expect(send()).resolves.toEqual(first);
  const saved = await read();
  expect(saved.completedCount).toBe(1);
  expect(saved.planned[0].outcome.reason).toBe("no_link");
});

test("a late Done tap adds nothing when the action already has a log", async () => {
  const { alice, args, read } = await planned();
  const week = await alice.mutation(api.phone.log, {
    ...args,
    submissionId: "phone-1",
  });
  await expect(
    alice.mutation(api.phone.log, {
      ...args,
      submissionId: "notification-1",
      onlyIfUnlogged: true,
    }),
  ).resolves.toEqual({ ...week, matched: true });
  expect((await read()).completedCount).toBe(1);
});

test("a late Done tap adds nothing when the plan changed after the action was logged", async () => {
  const { alice, args, plan, recordId, read } = await planned();
  await alice.mutation(api.phone.log, { ...args, submissionId: "phone-1" });
  const { revision } = await read();
  await alice.mutation(api.planChanges.apply, {
    recordId,
    revision,
    change: {
      kind: "reviseActivity",
      plannedId: plan.id,
      patch: { criteria: { kind: "minutes", minutes: 40 } },
    },
  });
  await alice.mutation(api.phone.log, {
    ...args,
    submissionId: "notification-1",
    onlyIfUnlogged: true,
  });
  expect((await read()).completedCount).toBe(1);
});

test("an account admitted by email cannot use up an invite code", async () => {
  const { t, alice } = await newPilot();
  const code = await t.mutation(internal.inviteCodes.create, {});
  await expect(alice.mutation(api.inviteCodes.redeem, { code })).resolves.toBe(
    "invalid",
  );
  const { person } = await newPerson(t);
  await expect(person.mutation(api.inviteCodes.redeem, { code })).resolves.toBe(
    "admitted",
  );
});

test("a phone log cannot reach another person's record or plan", async () => {
  const { bob, args } = await planned();
  await expect(
    bob.mutation(api.phone.log, { ...args, submissionId: "phone-1" }),
  ).rejects.toThrow();
  const bobRecord = await startFixtureRecord(bob);
  const saved = await bob.mutation(api.phone.log, {
    ...args,
    recordId: bobRecord,
    submissionId: "phone-1",
  });
  expect(saved.matched).toBe(false);
  const links = await bob.run((ctx) => ctx.db.query("activityLinks").collect());
  expect(links).toEqual([]);
  expect(saved.activityId satisfies Id<"activities">).toBeTruthy();
});
