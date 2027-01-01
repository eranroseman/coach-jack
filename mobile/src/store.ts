import { isoWeek } from "./dates";

/** The part of expo-sqlite this file needs, so the tests can run on Node's SQLite. */
export type Db = {
  execSync(sql: string): void;
  runSync(sql: string, params: (string | null)[]): { changes: number };
  getAllSync<T>(sql: string, params: (string | null)[]): T[];
};

export type Criteria =
  | { kind: "done" }
  | { kind: "minutes"; minutes: number; intensity?: string }
  | { kind: "strength"; sets: number; reps: number };
export type Pillar =
  "movement" | "nutrition" | "sleep" | "stress" | "connection" | "substances";
export type PlannedAction = {
  id: string;
  type: string;
  pillar: Pillar;
  date: string | null;
  times: number;
  schedule: string;
  criteria: Criteria;
  fulfilledCount: number;
};
export type Week = {
  week: string;
  completedCount: number;
  planned: PlannedAction[];
};
export type PhoneRecord = { recordId: string; timeZone: string };
export type LogBody = {
  activity: {
    type: string;
    pillar: Pillar;
    date: string;
    week: string;
    minutes: number | null;
  };
  plan?: {
    plannedId: string;
    type: string;
    pillar: Pillar;
    week: string;
    criteria: Criteria;
  };
  onlyIfUnlogged?: boolean;
};
/**
 * waiting: not confirmed by the server yet.
 * problem: the server refused it. It stays until the person decides.
 * unmatched: saved, but the plan had changed, so it counts toward no plan.
 */
export type LogState = "waiting" | "problem" | "unmatched";
export type QueuedLog = {
  id: string;
  recordId: string;
  writtenAt: string;
  body: LogBody;
  state: LogState;
  problem: string | null;
};

type Row = {
  id: string;
  record_id: string;
  written_at: string;
  body: string;
  state: LogState;
  problem: string | null;
};

export function createStore(db: Db) {
  // FULL makes each write reach storage before the app says it was saved.
  db.execSync(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS outbox (
      position INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      record_id TEXT NOT NULL,
      written_at TEXT NOT NULL,
      body TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'waiting',
      problem TEXT
    );
  `);
  const listeners = new Set<() => void>();
  let version = 0;
  let erasures = 0;
  function changed() {
    version++;
    for (const listener of listeners) listener();
  }
  function read<T>(key: string): T | null {
    const [row] = db.getAllSync<{ value: string }>(
      "SELECT value FROM meta WHERE key = ?",
      [key],
    );
    return row ? (JSON.parse(row.value) as T) : null;
  }
  function write(key: string, value: unknown) {
    db.runSync(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      [key, JSON.stringify(value)],
    );
  }
  function logs(recordId: string): QueuedLog[] {
    return db
      .getAllSync<Row>(
        "SELECT * FROM outbox WHERE record_id = ? ORDER BY position",
        [recordId],
      )
      .map((row) => ({
        id: row.id,
        recordId: row.record_id,
        writtenAt: row.written_at,
        body: JSON.parse(row.body) as LogBody,
        state: row.state,
        problem: row.problem,
      }));
  }
  const record = () => read<PhoneRecord>("record");

  const store = {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    version: () => version,
    record,
    week: () => read<Week>("week"),
    /** Kept because a follow-up from Sunday can be answered on Monday. */
    lastWeek: () => read<Week>("lastWeek"),
    logs,
    /** Keep the signed-in person's record. Another person's cached week goes, but unsent logs never do. */
    openRecord(next: PhoneRecord) {
      const current = record();
      if (
        current?.recordId === next.recordId &&
        current.timeZone === next.timeZone
      )
        return;
      if (current?.recordId !== next.recordId)
        db.runSync("DELETE FROM meta WHERE key IN ('week', 'lastWeek')", []);
      write("record", next);
      changed();
    },
    /** The server says the signed-in account has no record, so this one is someone else's. */
    closeRecord() {
      if (!record()) return;
      db.runSync(
        "DELETE FROM meta WHERE key IN ('record', 'week', 'lastWeek')",
        [],
      );
      changed();
    },
    saveWeek(recordId: string, week: Week) {
      if (record()?.recordId !== recordId) return;
      const current = store.week();
      if (current && current.week !== week.week) write("lastWeek", current);
      write("week", week);
      changed();
    },
    /** Returns false if this log was already queued. */
    add(log: Pick<QueuedLog, "id" | "recordId" | "writtenAt" | "body">) {
      const { changes } = db.runSync(
        "INSERT OR IGNORE INTO outbox (id, record_id, written_at, body) VALUES (?, ?, ?, ?)",
        [log.id, log.recordId, log.writtenAt, JSON.stringify(log.body)],
      );
      if (changes) changed();
      return changes > 0;
    },
    settle(id: string, result: { matched: boolean; expectedMatch: boolean }) {
      if (result.expectedMatch && !result.matched)
        db.runSync(
          "UPDATE outbox SET state = 'unmatched', problem = NULL WHERE id = ?",
          [id],
        );
      else db.runSync("DELETE FROM outbox WHERE id = ?", [id]);
      changed();
    },
    refuse(id: string, problem: string) {
      db.runSync(
        "UPDATE outbox SET state = 'problem', problem = ? WHERE id = ?",
        [problem, id],
      );
      changed();
    },
    retry(id: string) {
      db.runSync(
        "UPDATE outbox SET state = 'waiting', problem = NULL WHERE id = ? AND state = 'problem'",
        [id],
      );
      changed();
    },
    /** Only for a log the person has seen and chosen to clear. */
    dismiss(id: string) {
      db.runSync("DELETE FROM outbox WHERE id = ? AND state <> 'waiting'", [
        id,
      ]);
      changed();
    },
    /** Every log that signing out would lose, whoever wrote it. */
    unsent: () =>
      db.getAllSync<{ count: number }>(
        "SELECT COUNT(*) AS count FROM outbox WHERE state <> 'unmatched'",
        [],
      )[0].count,
    /**
     * Where the sign-in library keeps its tokens. They live in this database so
     * that erasing it signs the person out in the same step. Each session stops
     * working once the phone is erased, so a late reply can't sign them back in.
     */
    session() {
      const started = erasures;
      const live = () => started === erasures;
      return {
        getItem: (key: string) =>
          live() ? read<string>(`session:${key}`) : null,
        setItem(key: string, value: string) {
          if (live()) write(`session:${key}`, value);
        },
        removeItem(key: string) {
          if (live())
            db.runSync("DELETE FROM meta WHERE key = ?", [`session:${key}`]);
        },
      };
    },
    /** Signing out: the logs, the week, the record and the session all go, or none do. */
    erase() {
      db.execSync(
        "BEGIN IMMEDIATE; DELETE FROM outbox; DELETE FROM meta; COMMIT;",
      );
      erasures++;
      changed();
    },
  };
  return store;
}
export type Store = ReturnType<typeof createStore>;

export function logFor(action: PlannedAction, week: string, date: string) {
  const { type, pillar, criteria } = action;
  return {
    activity: {
      type,
      pillar,
      date,
      week: isoWeek(date),
      minutes: criteria.kind === "minutes" ? criteria.minutes : null,
    },
    plan: { plannedId: action.id, type, pillar, week, criteria },
  } satisfies LogBody;
}
