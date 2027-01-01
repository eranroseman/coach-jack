// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { weekOf } from "../../convex/domain/calendar";
import { isoWeek, localDate } from "./dates";
import { parseFollowUp, saveDone } from "./followUp";
import { createStore, logFor, type Db, type Week } from "./store";
import { createSync } from "./sync";
import { keepTrying, withTimeLimit } from "./retry";

const now = new Date("2027-01-06T18:00:00Z");
const record = { recordId: "record-a", timeZone: "America/Chicago" };
const week: Week = {
  week: "2027-W01",
  completedCount: 0,
  planned: [
    {
      id: "plan-walk",
      type: "Walk",
      pillar: "movement",
      date: "2027-01-06",
      times: 1,
      schedule: "After lunch",
      criteria: { kind: "minutes", minutes: 20 },
      fulfilledCount: 0,
    },
  ],
};
const followUp = {
  recordId: "record-a",
  plannedId: "plan-walk",
  date: "2027-01-06",
};

let directory: string;
let open: DatabaseSync[];
/** Opening the same file again stands in for a force-quit: nothing in memory survives. */
function launch() {
  const sqlite = new DatabaseSync(join(directory, "phone.db"));
  open.push(sqlite);
  const db: Db = {
    execSync: (sql) => sqlite.exec(sql),
    runSync: (sql, params) => ({
      changes: Number(sqlite.prepare(sql).run(...params).changes),
    }),
    getAllSync: <T>(sql: string, params: (string | null)[]) =>
      sqlite.prepare(sql).all(...params) as T[],
  };
  return createStore(db);
}
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "coach-jack-phone-"));
  open = [];
});
afterEach(() => {
  for (const db of open) db.close();
  rmSync(directory, { recursive: true });
});

function ready() {
  const store = launch();
  store.openRecord(record);
  store.saveWeek(record.recordId, week);
  return store;
}
function add(store: ReturnType<typeof launch>, id: string) {
  return store.add({
    id,
    recordId: record.recordId,
    writtenAt: now.toISOString(),
    body: logFor(week.planned[0], week.week, "2027-01-06"),
  });
}
const refusal = (data: unknown) =>
  Object.assign(new Error("refused"), { data });
/** A server that, like ours, saves each submission ID once. */
function server() {
  const saved = new Map<string, string>();
  return {
    saved,
    receive(log: { id: string; body: unknown }) {
      const body = JSON.stringify(log.body);
      const existing = saved.get(log.id);
      if (existing !== undefined && existing !== body)
        throw refusal("SUBMISSION_MISMATCH");
      saved.set(log.id, body);
      return { matched: true };
    },
  };
}

test("a log and the week survive a force-quit, then save once", async () => {
  add(ready(), "log-1");
  const reopened = launch();
  expect(reopened.week()).toEqual(week);
  expect(reopened.logs("record-a")).toMatchObject([
    { id: "log-1", state: "waiting", writtenAt: now.toISOString() },
  ]);
  const backend = server();
  const sync = createSync(reopened, async (log) => backend.receive(log));
  await Promise.all([sync("record-a"), sync("record-a")]);
  await sync("record-a");
  expect(backend.saved.size).toBe(1);
  expect(reopened.logs("record-a")).toEqual([]);
});

test("a lost response is sent again under the same ID", async () => {
  const store = ready();
  add(store, "log-1");
  const backend = server();
  let drop = true;
  const sync = createSync(store, async (log) => {
    const result = backend.receive(log);
    if (drop) throw new TypeError("Network request failed");
    return result;
  });
  await sync("record-a");
  expect(store.logs("record-a")[0].state).toBe("waiting");
  drop = false;
  await sync("record-a");
  expect(backend.saved.size).toBe(1);
  expect(store.logs("record-a")).toEqual([]);
});

test("a refused log stays and does not block the next one", async () => {
  const store = ready();
  add(store, "log-1");
  add(store, "log-2");
  const sent: string[] = [];
  const sync = createSync(store, async ({ id }) => {
    sent.push(id);
    if (id === "log-1") throw refusal("FUTURE_ACTIVITY_DATE");
    return { matched: true };
  });
  await sync("record-a");
  expect(sent).toEqual(["log-1", "log-2"]);
  expect(store.logs("record-a")).toMatchObject([
    { id: "log-1", state: "problem", problem: "FUTURE_ACTIVITY_DATE" },
  ]);
  store.retry("log-1");
  expect(store.logs("record-a")[0].state).toBe("waiting");
});

test("an expired session leaves every log waiting", async () => {
  const store = ready();
  add(store, "log-1");
  add(store, "log-2");
  let calls = 0;
  await createSync(store, async () => {
    calls++;
    throw refusal("SIGN_IN_REQUIRED");
  })("record-a");
  expect(calls).toBe(1);
  expect(store.logs("record-a").map((log) => log.state)).toEqual([
    "waiting",
    "waiting",
  ]);
});

test("a log whose plan changed stays visible until the person clears it", async () => {
  const store = ready();
  add(store, "log-1");
  const sync = createSync(store, async () => ({ matched: false }));
  await sync("record-a");
  expect(launch().logs("record-a")).toMatchObject([{ state: "unmatched" }]);
  store.dismiss("log-1");
  expect(store.logs("record-a")).toEqual([]);
});

test("a waiting log cannot be dismissed", () => {
  const store = ready();
  add(store, "log-1");
  store.dismiss("log-1");
  expect(store.logs("record-a")).toHaveLength(1);
});

test("a log added while sending is sent in the same run", async () => {
  const store = ready();
  add(store, "log-1");
  const sent: string[] = [];
  const sync = createSync(store, async ({ id }) => {
    sent.push(id);
    if (id === "log-1") {
      add(store, "log-2");
      void sync("record-a");
    }
    return { matched: true };
  });
  await sync("record-a");
  expect(sent).toEqual(["log-1", "log-2"]);
});

test("another account sees neither the week nor the logs, and sends neither", async () => {
  const store = ready();
  add(store, "log-1");
  store.openRecord({ ...record, recordId: "record-b" });
  expect(store.week()).toBeNull();
  expect(store.logs("record-b")).toEqual([]);
  const sent: string[] = [];
  await createSync(store, async ({ id }) => {
    sent.push(id);
    return { matched: true };
  })("record-b");
  expect(sent).toEqual([]);
  store.openRecord(record);
  expect(store.logs("record-a")).toHaveLength(1);
});

test("Done logs the planned details once", () => {
  const store = ready();
  expect(saveDone(store, followUp, now)).toBe("queued");
  expect(saveDone(launch(), followUp, now)).toBe("already-logged");
  expect(store.logs("record-a")).toMatchObject([
    {
      body: {
        activity: { type: "Walk", date: "2027-01-06", minutes: 20 },
        plan: { plannedId: "plan-walk" },
        onlyIfUnlogged: true,
      },
    },
  ]);
});

test("Done adds nothing after a log in Week, queued or saved", () => {
  const store = ready();
  add(store, "log-1");
  expect(saveDone(store, followUp, now)).toBe("already-logged");
  expect(store.logs("record-a")).toHaveLength(1);
  store.settle("log-1", { matched: true, expectedMatch: true });
  store.saveWeek("record-a", {
    ...week,
    planned: [{ ...week.planned[0], fulfilledCount: 1 }],
  });
  expect(saveDone(store, followUp, now)).toBe("already-logged");
  expect(store.logs("record-a")).toEqual([]);
});

test("Done for another account or a missing plan only opens Week", () => {
  const store = ready();
  expect(saveDone(store, { ...followUp, recordId: "record-b" }, now)).toBe(
    "open-week",
  );
  expect(saveDone(store, { ...followUp, plannedId: "gone" }, now)).toBe(
    "open-week",
  );
  expect(parseFollowUp({ plannedId: 3 })).toBeNull();
  expect(parseFollowUp(undefined)).toBeNull();
});

test("dates follow the record's time zone and the backend's weeks", () => {
  expect(localDate(new Date("2027-01-01T03:00:00Z"), "America/Chicago")).toBe(
    "2026-12-31",
  );
  for (let day = 0; day < 800; day++) {
    const date = new Date(Date.UTC(2026, 0, 1 + day))
      .toISOString()
      .slice(0, 10);
    expect(isoWeek(date)).toBe(weekOf(date));
  }
});

test("signing out erases the logs, the week and the session together", () => {
  const store = ready();
  add(store, "log-1");
  const session = store.session();
  session.setItem("token", "old");
  expect(launch().session().getItem("token")).toBe("old");
  store.erase();

  // Replies to the old session can still arrive.
  store.saveWeek(record.recordId, week);
  session.setItem("token", "refreshed");
  for (const opened of [store, launch()]) {
    expect(opened.record()).toBeNull();
    expect(opened.week()).toBeNull();
    expect(opened.logs(record.recordId)).toEqual([]);
    expect(opened.session().getItem("token")).toBeNull();
    expect(saveDone(opened, followUp, now)).toBe("open-week");
  }

  const next = store.session();
  next.setItem("token", "next person");
  session.removeItem("token");
  expect(session.getItem("token")).toBeNull();
  expect(launch().session().getItem("token")).toBe("next person");
});

test("the sign-out warning counts every unsaved log that would be erased", () => {
  const store = ready();
  add(store, "log-1");
  add(store, "log-2");
  store.settle("log-2", { matched: false, expectedMatch: true });
  store.openRecord({ ...record, recordId: "record-b" });
  expect(store.unsent()).toBe(1);
});

test("an account without a record closes the previous person's, but keeps their logs", () => {
  const store = ready();
  add(store, "log-1");
  store.closeRecord();
  expect(store.record()).toBeNull();
  expect(store.week()).toBeNull();
  expect(saveDone(store, followUp, now)).toBe("open-week");
  store.openRecord(record);
  expect(store.logs(record.recordId)).toHaveLength(1);
});

test("Done on Sunday's follow-up still counts after Monday's week has loaded", () => {
  const store = ready();
  const next = { ...week, week: "2027-W02", planned: [] };
  store.saveWeek(record.recordId, next);
  store.saveWeek(record.recordId, { ...next, completedCount: 1 });
  const monday = new Date("2027-01-11T15:00:00Z");
  expect(saveDone(store, followUp, monday)).toBe("queued");
  expect(store.logs(record.recordId)[0].body).toMatchObject({
    activity: { date: "2027-01-06", week: "2027-W01" },
    plan: { week: "2027-W01" },
  });
  store.openRecord({ ...record, recordId: "record-b" });
  store.openRecord(record);
  expect(saveDone(store, { ...followUp, date: "2027-01-05" }, monday)).toBe(
    "open-week",
  );
});

test("a token request that fails keeps trying, waiting longer each time", async () => {
  vi.useFakeTimers();
  let calls = 0;
  const token = keepTrying(async () => {
    if (++calls < 9) throw new TypeError("Network request failed");
    return "token";
  })();
  await vi.advanceTimersByTimeAsync(7_000);
  expect(calls).toBe(4);
  await vi.advanceTimersByTimeAsync(150_000);
  await expect(token).resolves.toBe("token");
  vi.useRealTimers();
});

test("a request that never ends is given up", async () => {
  vi.useFakeTimers();
  const send = withTimeLimit(
    (_, init) =>
      new Promise((_, reject) =>
        init?.signal?.addEventListener("abort", () =>
          reject(new Error("aborted")),
        ),
      ),
    30_000,
  );
  const given = expect(send("https://fictional.example")).rejects.toThrow(
    "aborted",
  );
  await vi.advanceTimersByTimeAsync(30_000);
  await given;
  vi.useRealTimers();
});
