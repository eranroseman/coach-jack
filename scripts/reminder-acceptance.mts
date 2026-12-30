import { z } from "zod";

const minute = 60_000;
const day = 24 * 60 * minute;
const roles = ["delivery", "revoked"] as const;
type Role = (typeof roles)[number];
type Schedule = { dueAt: number; weekday: number; time: string };
type Mail = { subject: string; text: string | null; createdAt: number };
type Credentials = { username: string; password: string };
type Observed = z.infer<typeof observation>;
export type Fixture = { accountId: string; username: string; domain: string };

const domainName =
  /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/;
const senderAddress = /^(?:[^<>\r\n]+ <([^<>]+)>|([^<>]+))$/;
const senderMailbox = /^[a-z\d_+-]+(?:\.[a-z\d_+-]+)*@([a-z\d.-]+)$/i;
const resendKey = /^re_[a-zA-Z0-9_-]+$/;
const sha = /^[a-f0-9]{40}$/;
const runNumber = /^[1-9][0-9]*$/;

export function checkReminderConfig(
  env: NodeJS.ProcessEnv,
  revision: string,
): string[] {
  const sender = env.PILOT_REMINDER_FROM ?? "";
  const address = senderAddress.exec(sender);
  const fromDomain = senderMailbox
    .exec(address?.[1] ?? address?.[2] ?? "")?.[1]
    .toLowerCase();
  const inbox = env.PILOT_INBOX_DOMAIN ?? "";
  const send = env.PILOT_RESEND_SEND_KEY ?? "";
  const read = env.PILOT_RESEND_READ_KEY ?? "";

  const valid = {
    GITHUB_ACTIONS: env.GITHUB_ACTIONS === "true",
    GITHUB_EVENT_NAME: env.GITHUB_EVENT_NAME === "workflow_dispatch",
    GITHUB_REF: env.GITHUB_REF === "refs/heads/main",
    GITHUB_SHA: sha.test(revision) && revision === env.GITHUB_SHA,
    GITHUB_RUN_ID: runNumber.test(env.GITHUB_RUN_ID ?? ""),
    GITHUB_RUN_ATTEMPT:
      runNumber.test(env.GITHUB_RUN_ATTEMPT ?? "") &&
      Number.isSafeInteger(Number(env.GITHUB_RUN_ATTEMPT)),
    PILOT_REMINDERS_ENABLED: env.PILOT_REMINDERS_ENABLED === "true",
    PILOT_CONVEX_PROJECT: /^[a-z0-9-]+:[a-z0-9-]+$/.test(
      env.PILOT_CONVEX_PROJECT ?? "",
    ),
    PILOT_CONVEX_ACCESS_TOKEN: /^\S+$/.test(
      env.PILOT_CONVEX_ACCESS_TOKEN ?? "",
    ),
    PILOT_KILO_API_KEY: /^\S+$/.test(env.PILOT_KILO_API_KEY ?? ""),
    PILOT_REMINDER_FROM:
      !/\p{Cc}/u.test(sender) &&
      sender.trim() === sender &&
      !!fromDomain &&
      fromDomain.length <= 253 &&
      domainName.test(fromDomain),
    PILOT_RESEND_SEND_KEY: resendKey.test(send),
    PILOT_INBOX_DOMAIN:
      inbox.length <= 253 &&
      domainName.test(inbox) &&
      inbox !== "example.test" &&
      !inbox.endsWith(".example.test") &&
      inbox !== fromDomain,
    PILOT_RESEND_READ_KEY: resendKey.test(read) && read !== send,
  };
  return Object.entries(valid)
    .filter(([, ready]) => !ready)
    .map(([name]) => name);
}

const weekday = (ms: number) => new Date(ms).getUTCDay() || 7;
const weekEnd = (ms: number) => (Math.floor(ms / day) + 8 - weekday(ms)) * day;

export function chooseReminderSchedule(
  nowMs: number,
): Record<Role, Schedule> | null {
  const delivery = Math.ceil(nowMs / minute) * minute + 3 * minute;
  const revoked = delivery + minute;
  if (revoked >= weekEnd(nowMs)) return null;

  const schedule = (dueAt: number) => ({
    dueAt,
    weekday: weekday(dueAt),
    time: new Date(dueAt).toISOString().slice(11, 16),
  });
  return { delivery: schedule(delivery), revoked: schedule(revoked) };
}

const received = z.object({
  id: z.uuid(),
  to: z.array(z.string()),
  created_at: z.iso.datetime({ offset: true }),
  subject: z.string(),
});
const receivedPage = z.object({
  data: z.array(received),
  has_more: z.boolean(),
});
const receivedWithText = received.extend({ text: z.string().nullable() });

export function createReminderInbox(
  key: string,
  request: typeof fetch = fetch,
) {
  async function get<T>(path: string, schema: z.ZodType<T>): Promise<T> {
    try {
      const response = await request(
        `https://api.resend.com/emails/receiving${path}`,
        {
          headers: { Authorization: `Bearer ${key}` },
          redirect: "error",
          signal: AbortSignal.timeout(8_000),
        },
      );
      if (!response.ok) throw new Error();
      return schema.parse(await response.json());
    } catch {
      throw new Error("REMINDER_INBOX_UNAVAILABLE");
    }
  }

  const details = new Map<string, z.infer<typeof receivedWithText>>();
  return {
    async probe(domain: string) {
      const query = new URLSearchParams({
        to: `acceptance-probe@${domain}`,
        limit: "1",
      });
      await get(`?${query}`, receivedPage);
    },
    async read(recipient: string, sinceMs: number): Promise<Mail[]> {
      const query = new URLSearchParams({
        to: recipient,
        start_date: new Date(sinceMs).toISOString(),
        limit: "100",
      });
      const matches = (message: z.infer<typeof received>) =>
        message.to.includes(recipient) &&
        Date.parse(message.created_at) >= sinceMs;
      const page = await get(`?${query}`, receivedPage);
      if (page.has_more) throw new Error("REMINDER_INBOX_UNAVAILABLE");
      const mail: Mail[] = [];
      for (const { id } of page.data.filter(matches)) {
        const item = details.get(id) ?? (await get(`/${id}`, receivedWithText));
        if (item.id !== id || !matches(item) || item.to.length !== 1)
          throw new Error("REMINDER_INBOX_UNAVAILABLE");
        details.set(id, item);
        mail.push({
          subject: item.subject,
          text: item.text,
          createdAt: Date.parse(item.created_at),
        });
      }
      return mail;
    },
  };
}

const observation = z.object({
  active: z.boolean(),
  admitted: z.boolean(),
  nextDue: z.number().nullable(),
  deliveryRows: z.number().int().nonnegative(),
  acceptedRows: z.number().int().nonnegative(),
});

export type ReminderRunOptions = {
  baseUrl: string;
  accounts: Record<Role, Credentials>;
  fixtures: Record<Role, Fixture>;
  invoke: (name: string, args: object) => unknown;
  readInbox: (recipient: string, sinceMs: number) => Promise<Mail[]>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
};

type ReminderBrowser = {
  schedule: (role: Role, schedule: Schedule) => Promise<void>;
  close: () => Promise<void>;
};

type OpenBrowser = (
  baseUrl: string,
  accounts: ReminderRunOptions["accounts"],
) => Promise<ReminderBrowser>;

type CaseResult =
  { status: "passed" } | { status: "failed" | "blocked"; reason: string };

export type ReminderDeliveryResult = CaseResult & {
  deliveryDueAt: number | null;
  revokedDueAt: number | null;
  received: number | null;
  revokedReceived: number | null;
  revocationRecheckAt: number | null;
  cases: Record<Role, CaseResult>;
  cleanup: "confirmed" | "unconfirmed";
};

class ReminderCheckError extends Error {
  readonly reason: string;
  readonly status: "failed" | "blocked";
  readonly role?: Role;

  constructor(reason: string, status: "failed" | "blocked", role?: Role) {
    super(reason);
    this.reason = reason;
    this.status = status;
    this.role = role;
  }
}

async function openReminderBrowser(
  baseUrl: string,
  accounts: ReminderRunOptions["accounts"],
): Promise<ReminderBrowser> {
  const [{ chromium, expect }, { signIn }] = await Promise.all([
    import("@playwright/test"),
    import("../e2e/fixtures/record.ts"),
  ]);
  const env = Object.fromEntries(
    [
      "PATH",
      "HOME",
      "CI",
      "PLAYWRIGHT_BROWSERS_PATH",
      "XDG_CACHE_HOME",
      "TMPDIR",
    ].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])),
  );
  const timeout = 15_000;
  const browser = await chromium.launch({ env, timeout });
  try {
    const origin = new URL(baseUrl);
    const startRecord = async (role: Role) => {
      const context = await browser.newContext({ timezoneId: "UTC" });
      context.setDefaultTimeout(timeout);
      context.setDefaultNavigationTimeout(timeout);
      const page = await signIn(context, origin, accounts[role]);
      await page.getByLabel("Confirm your time zone").fill("UTC");
      await page
        .getByRole("button", { name: "Start my coaching record" })
        .click();
      await page.getByRole("link", { name: "Settings", exact: true }).click();
      await expect(
        page.getByRole("checkbox", { name: "Weekly check-in" }),
      ).toBeVisible();
      return page;
    };
    const pages = {
      delivery: await startRecord("delivery"),
      revoked: await startRecord("revoked"),
    };
    return {
      async schedule(role, { weekday, time }) {
        const page = pages[role];
        await page.getByRole("checkbox", { name: "Weekly check-in" }).check();
        await page
          .getByLabel("Day", { exact: true })
          .selectOption(String(weekday));
        await page.getByLabel("Check-in time").fill(time);
        await page
          .getByRole("button", { name: "Save settings", exact: true })
          .click();
        await expect(
          page.getByText("Settings saved.", { exact: true }),
        ).toBeVisible();
      },
      // Closing the browser closes both isolated contexts before the first reminder.
      close: () => browser.close(),
    };
  } catch (error) {
    await browser.close().catch(() => {
      throw new ReminderCheckError("BROWSER_CLOSE_UNCONFIRMED", "blocked");
    });
    throw error;
  }
}

const addressOf = (fixture: Fixture) => `${fixture.username}@${fixture.domain}`;
const fail = (reason: string): CaseResult => ({ status: "failed", reason });
const block = (reason: string): CaseResult => ({ status: "blocked", reason });

export async function cleanupReminderFixtures({
  invoke,
  fixtures,
  restore,
  sleep,
}: {
  invoke: ReminderRunOptions["invoke"];
  fixtures: Partial<Record<Role, Fixture>>;
  restore?: Fixture;
  sleep: ReminderRunOptions["sleep"];
}): Promise<boolean> {
  const attempt = async (name: string, args: object) => {
    try {
      return await invoke(name, args);
    } catch {
      return false;
    }
  };
  let clean = (await attempt("disableTransport", {})) === null;
  if (clean && restore) {
    clean =
      (await attempt("acceptanceReminders:restorePreferences", restore)) ===
      null;
    if (clean) {
      clean =
        (await attempt("pilot:setInvite", {
          email: addressOf(restore),
          enabled: true,
        })) === null;
    }
  }

  let remaining = Object.values(fixtures);
  const deadline = Date.now() + 30_000;
  for (let poll = 0; remaining.length && poll < 30; poll++) {
    const handled = await Promise.all(
      remaining.map((fixture) =>
        attempt("acceptanceReminders:cleanup", fixture),
      ),
    );
    remaining = remaining.filter((_, index) => handled[index] !== true);
    if (remaining.length && Date.now() >= deadline) break;
    if (remaining.length && poll < 29) await sleep(1_000);
  }
  return clean && remaining.length === 0;
}

async function observe(
  options: ReminderRunOptions,
  role: Role,
): Promise<Observed> {
  return observation.parse(
    await options.invoke("acceptanceReminders:observe", options.fixtures[role]),
  );
}

type CaseObservation = {
  received: number | null;
  recheckAt: number | null;
  failure?: CaseResult;
  ready: boolean;
};

async function inspectCase(
  options: ReminderRunOptions,
  role: Role,
  since: number,
  dueAt: number,
): Promise<CaseObservation> {
  const [state, inbox] = await Promise.allSettled([
    observe(options, role).then((current) => ({
      current,
      observedAt: options.now(),
    })),
    options
      .readInbox(addressOf(options.fixtures[role]), since)
      .then((messages) => ({
        messages,
        observedAt: options.now(),
      })),
  ]);
  const mail = inbox.status === "fulfilled" ? inbox.value.messages : null;
  const current = state.status === "fulfilled" ? state.value.current : null;
  const received = mail?.length ?? null;
  const revoked = role === "revoked";
  let recheckAt: number | null = null;
  if (revoked && state.status === "fulfilled" && current?.nextDue) {
    const { observedAt } = state.value;
    const processedAt = current.nextDue - 60 * minute;
    if (processedAt >= dueAt && processedAt <= observedAt) {
      recheckAt = processedAt;
    } else if (
      processedAt < dueAt &&
      observedAt >= dueAt &&
      current.nextDue === weekEnd(dueAt) &&
      current.nextDue > observedAt + 5 * minute
    ) {
      // The weekly rollover caps the hourly recheck. Record when we saw it
      // only if the cron's five-minute lease cannot explain this wake-up.
      recheckAt = observedAt;
    }
  }
  const isReminder = ({ subject, text }: Mail) =>
    subject === "A reminder from Coach Jack" &&
    text === `Open Coach Jack when you're ready: ${options.baseUrl}`;
  const premature =
    (state.status === "fulfilled" &&
      state.value.observedAt < dueAt &&
      state.value.current.acceptedRows > 0) ||
    (inbox.status === "fulfilled" &&
      inbox.value.messages.some(
        (message) =>
          isReminder(message) &&
          (message.createdAt < dueAt || inbox.value.observedAt < dueAt),
      ));
  let failure: CaseResult | undefined;
  if (current && (!current.active || current.admitted === revoked)) {
    failure = fail(
      revoked ? "REVOCATION_NOT_PRESERVED" : "DELIVERY_ADMISSION_CHANGED",
    );
  } else if (
    revoked &&
    ((received ?? 0) > 0 || (current?.deliveryRows ?? 0) > 0)
  ) {
    failure = fail("REVOKED_DELIVERY");
  } else if (!revoked && premature) {
    failure = fail("PREMATURE_DELIVERY");
  } else if (
    !revoked &&
    ((received ?? 0) > 1 || (current?.deliveryRows ?? 0) > 1)
  ) {
    failure = fail("DUPLICATE_DELIVERY");
  } else if (!revoked && mail?.some((message) => !isReminder(message))) {
    failure = fail("MESSAGE_MISMATCH");
  } else if (!mail || !current) {
    failure = fail(
      !mail ? "REMINDER_INBOX_UNAVAILABLE" : "REMINDER_OBSERVATION_FAILED",
    );
  }
  const ready = revoked
    ? recheckAt !== null
    : received === 1 &&
      current?.deliveryRows === 1 &&
      current.acceptedRows === 1;
  return { received, recheckAt, failure, ready };
}

export async function runReminderDeliveryCheck(
  options: ReminderRunOptions,
  openBrowser: OpenBrowser = openReminderBrowser,
): Promise<ReminderDeliveryResult> {
  const { fixtures, now, sleep, invoke } = options;
  const since = now();
  let browser: ReminderBrowser | undefined;
  let browserClosed = true;
  let schedule: Record<Role, Schedule> | null = null;
  let restore: Fixture | undefined;
  let cleanup = false;
  let received: number | null = null;
  let revokedReceived: number | null = null;
  let revocationRecheckAt: number | null = null;
  const cases: Record<Role, CaseResult> = {
    delivery: block("REMINDER_NOT_EXECUTED"),
    revoked: block("REMINDER_NOT_EXECUTED"),
  };
  const failure: Partial<Record<Role, CaseResult>> = {};
  let outcome: CaseResult;
  try {
    browser = await openBrowser(options.baseUrl, options.accounts);
    browserClosed = false;
    schedule = chooseReminderSchedule(now());
    if (!schedule)
      throw new ReminderCheckError("REMINDER_WEEK_ROLLOVER", "blocked");
    for (const role of roles) {
      await browser.schedule(role, schedule[role]);
      const state = await observe(options, role);
      if (
        !state.active ||
        !state.admitted ||
        state.nextDue !== schedule[role].dueAt
      )
        throw new ReminderCheckError(
          "REMINDER_SCHEDULE_MISMATCH",
          "failed",
          role,
        );
      if (
        role === "delivery" &&
        state.acceptedRows > 0 &&
        now() < schedule.delivery.dueAt
      ) {
        failure.delivery = fail("PREMATURE_DELIVERY");
        cases.delivery = failure.delivery;
      }
    }
    await browser.close();
    browserClosed = true;
    if (now() >= schedule.delivery.dueAt)
      throw new ReminderCheckError(
        "REVOCATION_CUTOFF_MISSED",
        "blocked",
        "revoked",
      );

    restore = fixtures.revoked;
    await invoke("pilot:setInvite", {
      email: addressOf(restore),
      enabled: false,
    });
    const revoked = await observe(options, "revoked");
    if (now() >= schedule.revoked.dueAt)
      throw new ReminderCheckError(
        "REVOCATION_CUTOFF_MISSED",
        "blocked",
        "revoked",
      );
    if (
      !revoked.active ||
      revoked.admitted ||
      revoked.nextDue !== schedule.revoked.dueAt
    )
      throw new ReminderCheckError(
        "REVOCATION_NOT_CONFIRMED",
        "failed",
        "revoked",
      );

    const deadline = schedule.revoked.dueAt + 7 * minute;
    while (true) {
      const polledAt = now();
      const [delivery, suppressed] = await Promise.all([
        inspectCase(options, "delivery", since, schedule.delivery.dueAt),
        inspectCase(options, "revoked", since, schedule.revoked.dueAt),
      ]);
      if (delivery.received !== null)
        received = Math.max(received ?? 0, delivery.received);
      if (suppressed.received !== null)
        revokedReceived = Math.max(revokedReceived ?? 0, suppressed.received);
      revocationRecheckAt ??= suppressed.recheckAt;
      failure.delivery ??= delivery.failure;
      failure.revoked ??= suppressed.failure;
      if (failure.delivery) cases.delivery = failure.delivery;
      if (failure.revoked) cases.revoked = failure.revoked;
      if (polledAt >= deadline) {
        cases.delivery =
          failure.delivery ??
          (delivery.ready
            ? { status: "passed" }
            : fail("DELIVERY_NOT_CONFIRMED"));
        cases.revoked =
          failure.revoked ??
          (revocationRecheckAt !== null
            ? { status: "passed" }
            : fail("REVOCATION_RECHECK_MISSING"));
        break;
      }
      // Start polls five seconds apart when requests return within that interval.
      await sleep(Math.max(0, Math.min(polledAt + 5_000, deadline) - now()));
    }
    outcome = roles
      .map((role) => cases[role])
      .find(({ status }) => status === "failed") ?? { status: "passed" };
  } catch (error) {
    outcome =
      error instanceof ReminderCheckError
        ? { status: error.status, reason: error.reason }
        : fail("REMINDER_EXECUTION_FAILED");
    if (error instanceof ReminderCheckError && error.role)
      cases[error.role] = outcome;
    if (
      error instanceof ReminderCheckError &&
      error.reason === "BROWSER_CLOSE_UNCONFIRMED"
    )
      browserClosed = false;
  } finally {
    if (!browserClosed && browser) {
      browserClosed = await browser.close().then(
        () => true,
        () => false,
      );
    }
    cleanup = await cleanupReminderFixtures({
      invoke,
      fixtures,
      restore,
      sleep,
    }).catch(() => false);
  }
  cleanup &&= browserClosed;
  return {
    ...(cleanup ? outcome : block("CLEANUP_UNCONFIRMED")),
    deliveryDueAt: schedule?.delivery.dueAt ?? null,
    revokedDueAt: schedule?.revoked.dueAt ?? null,
    received,
    revokedReceived,
    revocationRecheckAt,
    cases,
    cleanup: cleanup ? "confirmed" : "unconfirmed",
  };
}
