// Runs the iPhone proof in a booted simulator against a backend on this Mac.
// Stopping the backend is how the app goes offline.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { openSync, readSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const root = join(import.meta.dirname, "../..");
const appId = "com.eranroseman.coachjack.proof";
const person = {
  USERNAME: `fictional-${randomBytes(4).toString("hex")}`,
  PASSWORD: randomBytes(12).toString("hex"),
};

function read(command, args) {
  return execFileSync(command, args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}
const convex = (...args) => read("npx", ["convex", ...args]);
const rows = (...args) =>
  convex("data", ...args, "--format", "jsonLines")
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line));

async function until(what, check) {
  let problem;
  for (const end = Date.now() + 180_000; Date.now() < end; await sleep(2_000))
    try {
      return await check();
    } catch (error) {
      problem = error;
    }
  throw new Error(`Timed out waiting for ${what}`, { cause: problem });
}

let backend;
async function goOnline() {
  backend = spawn("npx", ["convex", "dev", "--typecheck", "disable"], {
    cwd: root,
    detached: true,
    env: {
      ...process.env,
      CONVEX_AGENT_MODE: "anonymous",
      // Hashing a password takes over the usual second on GitHub's slow Macs.
      DATABASE_UDF_USER_TIMEOUT_SECONDS: "30",
    },
    stdio: ["ignore", "inherit", "inherit"],
  });
  await until("the backend", () => fetch("http://127.0.0.1:3210/version"));
}
async function goOffline() {
  process.kill(-backend.pid, "SIGTERM");
  backend = undefined;
  await until("the backend to stop", async () => {
    const answered = await fetch("http://127.0.0.1:3210/version").then(
      () => true,
      () => false,
    );
    if (answered) throw new Error("Still answering");
  });
}

function flow(name, values = {}) {
  console.log(`\n--- ${name}`);
  const env = Object.entries({ ...person, ...values }).flatMap(
    ([key, value]) => ["-e", `${key}=${value}`],
  );
  execFileSync(
    "maestro",
    ["test", ...env, join(import.meta.dirname, `${name}.yaml`)],
    { cwd: root, stdio: "inherit" },
  );
}
const expectText = (TEXT, RESTART = true) =>
  flow("expect", { TEXT, RESTART: String(RESTART) });

function equal(what, actual, expected) {
  if (actual !== expected)
    throw new Error(`${what}: expected ${expected}, found ${actual}`);
  console.log(`${what}: ${actual}`);
}
const savedOnServer = (count) =>
  equal("Actions in the coaching record", rows("activities").length, count);
const sessions = () => rows("--component", "auth", "sessions");

function changeStretch() {
  const identity = JSON.stringify({ subject: sessions()[0]._id });
  const run = (name, args) =>
    convex("run", "--identity", identity, name, JSON.stringify(args));
  const stretch = rows("plannedActivities").find(
    ({ effective }) => effective.type === "Stretch",
  );
  const asOf = new Date().toISOString().slice(0, 10);
  const { revision } = JSON.parse(
    run("weekly:get", { week: stretch.effectiveWeek, asOf }),
  );
  run("planChanges:apply", {
    recordId: stretch.recordId,
    revision,
    change: {
      kind: "reviseActivity",
      plannedId: stretch._id,
      patch: { criteria: { kind: "minutes", minutes: 10 } },
    },
  });
}

function checkEncryption() {
  const data = read("xcrun", [
    "simctl",
    "get_app_container",
    "booted",
    appId,
    "data",
  ]);
  const header = Buffer.alloc(15);
  readSync(openSync(join(data, "Documents/SQLite/coach-jack.db")), header);
  equal(
    "Database file starts with readable SQLite text",
    header.toString("latin1") === "SQLite format 3",
    false,
  );
}

const parts = {
  "offline-logs": async () => {
    await goOffline();
    flow("log-offline", { TIMES: 2, WAITING: "0 saved · 2 waiting" });
    // Access tokens last a minute, so the app comes back with an expired one.
    await sleep(65_000);
    await goOnline();
    expectText("Stretch · Any day · 2 of 3");
    expectText("2 saved · 0 waiting", false);
    savedOnServer(2);

    await goOffline();
    flow("log-offline", { TIMES: 1, WAITING: "2 saved · 1 waiting" });
    await goOnline();
    await until("the changed plan", changeStretch);
    expectText("Stretch on .* Saved, but your plan changed.*");
    savedOnServer(3);

    await goOffline();
    flow("log-offline", { TIMES: 1, WAITING: "3 saved · 1 waiting" });
    await goOnline();
    const sessionIds = (await until("the session", sessions)).map(
      ({ _id }) => _id,
    );
    convex(
      "run",
      "--component",
      "auth",
      "public:revokeSessions",
      JSON.stringify({ sessionIds }),
    );
    flow("sign-in", {
      BEFORE: "3 saved · 1 waiting",
      AFTER: "4 saved · 0 waiting",
    });
    savedOnServer(4);

    await goOffline();
    flow("log-offline", { TIMES: 1, WAITING: "4 saved · 1 waiting" });
    flow("sign-out-offline");
    await goOnline();
    flow("sign-in", { BEFORE: "Sign in", AFTER: "4 saved · 0 waiting" });
    savedOnServer(4);

    const before = sessions().length;
    flow("sign-out");
    await until("the server to end the session", () =>
      equal("Sessions", sessions().length, before - 1),
    );
  },
  done: async () => {
    flow("follow-up");
    await goOffline();
    await sleep(15_000);
    flow("done", { WAITING: "0 saved · 1 waiting" });
    await goOnline();
    expectText("1 saved · 0 waiting", false);
    expectText("Walk · After lunch · 1 of 1");
    savedOnServer(1);
  },
};
const part = process.argv[2];
if (!parts[part])
  throw new Error(`Name a part: ${Object.keys(parts).join(" or ")}`);

try {
  await goOnline();
  // The web app's Google settings are required. Nothing here uses them.
  for (const name of ["AUTH_GOOGLE_CLIENT_ID", "AUTH_GOOGLE_CLIENT_SECRET"])
    await until(name, () => convex("env", "set", name, "placeholder"));
  // The first deployment may have stopped because these settings were missing.
  await goOffline();
  await goOnline();
  const CODE = await until("the functions", () =>
    JSON.parse(convex("run", "inviteCodes:create")),
  );

  flow("sign-up", { CODE });
  checkEncryption();

  await parts[part]();
  console.log(`\nThe simulator proof passed: ${part}.`);
} finally {
  if (backend) process.kill(-backend.pid, "SIGTERM");
}
