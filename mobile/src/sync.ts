import type { QueuedLog, Store } from "./store";

export type Send = (log: QueuedLog) => Promise<{ matched: boolean }>;

/** The code the backend gave for refusing a request, or null for any other failure. */
export function refusalCode(error: unknown): string | null {
  if (!(error instanceof Error) || !("data" in error)) return null;
  const { data } = error;
  if (typeof data === "string") return data;
  return typeof data === "object" && data && "code" in data
    ? String(data.code)
    : "REFUSED";
}

// These say who is signed in, not that the log is wrong.
const access = new Set(["SIGN_IN_REQUIRED", "INVITATION_REQUIRED"]);

/** Sends waiting logs in order, one run at a time. */
export function createSync(store: Store, send: Send) {
  let running: Promise<void> | null = null;
  let again: string | null = null;

  async function run(recordId: string) {
    for (const log of store.logs(recordId)) {
      if (log.state !== "waiting") continue;
      try {
        const { matched } = await send(log);
        store.settle(log.id, { matched, expectedMatch: !!log.body.plan });
      } catch (error) {
        const code = refusalCode(error);
        if (code && access.has(code)) return;
        // Any other failure leaves the log waiting and lets the next one try.
        if (code) store.refuse(log.id, code);
      }
    }
  }

  return function sync(recordId: string): Promise<void> {
    if (running) {
      again = recordId;
      return running;
    }
    running = (async () => {
      // Let `running` be set first, so a call made while sending can't start a second run.
      await null;
      try {
        await run(recordId);
        while (again) {
          const next = again;
          again = null;
          await run(next);
        }
      } finally {
        running = null;
      }
    })();
    return running;
  };
}
