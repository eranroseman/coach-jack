import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

export const acceptanceSignInPath = "/acceptance-sign-in";
export const signInSubject = "Your sign-in link";
export const reminderSubject = "A reminder from Coach Jack";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const domainName = /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/;
const received = z.object({
  id: z.string().regex(uuid),
  to: z.array(z.string()),
  created_at: z.iso.datetime({ offset: true }),
  subject: z.string(),
});
const receivedPage = z.object({ data: z.array(received), has_more: z.boolean() });
const receivedWithText = received.extend({ text: z.string().nullable() });

export type PilotPersona = "alice" | "bob" | "uninvited";
type MessageFilter = { to: string; subject: string; notBefore: number };

function matches(message: z.infer<typeof received>, filter: MessageFilter) {
  return message.to.length === 1 && message.to[0] === filter.to &&
    message.subject === filter.subject && Date.parse(message.created_at) >= filter.notBefore;
}

export function pilotInbox() {
  const run = process.env.PILOT_RUN_ID ?? "";
  const domain = process.env.PILOT_INBOX_DOMAIN ?? "";
  const key = process.env.PILOT_RESEND_READ_KEY;
  if (!uuid.test(run)) throw new Error("Set PILOT_RUN_ID to a lowercase UUID for this run.");
  if (!domainName.test(domain)) throw new Error("Set PILOT_INBOX_DOMAIN to the lowercase test inbox domain.");
  if (!key) throw new Error("Set PILOT_RESEND_READ_KEY to the isolated test inbox credential.");

  async function get<T>(path: string, schema: z.ZodType<T>) {
    const response = await fetch(`https://api.resend.com/emails/receiving${path}`, {
      headers: { Authorization: `Bearer ${key}` },
      redirect: "error",
      signal: AbortSignal.timeout(8_000),
    }).catch(() => { throw new Error("Could not connect to the test inbox."); });
    if (!response.ok) throw new Error(`The test inbox request failed with HTTP ${response.status}.`);
    const parsed = schema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new Error("The test inbox returned an unexpected response.");
    return parsed.data;
  }

  async function list(filter: MessageFilter) {
    const query = new URLSearchParams({
      to: filter.to,
      start_date: new Date(filter.notBefore).toISOString(),
      limit: "100",
    });
    const page = await get(`?${query}`, receivedPage);
    if (page.has_more) throw new Error("Too many matching messages in the disposable test inbox.");
    return page.data.filter(message => matches(message, filter));
  }

  async function waitForMessage(filter: MessageFilter, timeout = 60_000) {
    const deadline = Date.now() + timeout;
    do {
      const messages = await list(filter);
      if (messages.length > 1) throw new Error("The test inbox received duplicate matching emails.");
      if (messages.length === 1) {
        const item = await get(`/${messages[0].id}`, receivedWithText);
        if (!matches(item, filter)) throw new Error("The received email did not match the test request.");
        return item;
      }
      await delay(Math.min(2_000, Math.max(0, deadline - Date.now())));
    } while (Date.now() < deadline);
    throw new Error("The expected email did not arrive in the test inbox before the timeout.");
  }

  return {
    address: (persona: PilotPersona) => `${persona}-${run}@${domain}`,
    list,
    waitForMessage,
  };
}

export function linkFromEmail(text: string | null, app: URL) {
  const urls = text?.match(/https:\/\/[^\s<>"']+/g) ?? [];
  if (urls.length === 1) {
    const link = URL.parse(urls[0]);
    if (link && link.origin === app.origin && link.pathname === acceptanceSignInPath &&
      !link.hash && !link.username && !link.password &&
      link.searchParams.size === 1 && link.searchParams.get("code")) return link;
  }
  throw new Error("The sign-in email did not contain a usable link for the test deployment.");
}
