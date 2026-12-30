import { ConvexError, v, type Infer } from "convex/values";
import { components, internal } from "./_generated/api";
import {
  internalMutation,
  internalQuery,
  type QueryCtx,
} from "./_generated/server";
import { getPilotForUser } from "./pilot";

const fixtureFields = {
  accountId: v.id("users"),
  username: v.string(),
  domain: v.string(),
};
const fixture = v.object(fixtureFields);
type Fixture = Infer<typeof fixture>;
const fixtureUsername =
  /^(?:alice|bob)-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const domainName =
  /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/;

async function requireMailbox(
  ctx: QueryCtx,
  { accountId, username, domain }: Fixture,
  state: "original" | "bound" | "either",
) {
  if (
    !fixtureUsername.test(username) ||
    !domainName.test(domain) ||
    domain.length > 253 ||
    domain === "example.test" ||
    domain.endsWith(".example.test")
  ) {
    throw new ConvexError("REMINDER_FIXTURE_MAILBOX_INVALID");
  }

  const bound = `${username}@${domain}`;
  const original = `${username}@example.test`;
  const [registered, account] = await Promise.all([
    ctx.runQuery(components.acceptanceUsername.public.getUsername, {
      userId: accountId,
    }),
    ctx.db.get("users", accountId),
  ]);
  if (
    registered !== username ||
    !(
      (state !== "original" && account?.verifiedEmail === bound) ||
      (state !== "bound" && account?.verifiedEmail === original)
    )
  ) {
    throw new ConvexError("REMINDER_FIXTURE_ACCOUNT_MISMATCH");
  }
  return { bound, original };
}

function fixtureRecord(ctx: QueryCtx, { accountId }: Fixture) {
  return ctx.db
    .query("records")
    .withIndex("by_account_state", (q) => q.eq("accountId", accountId))
    .unique();
}

export const bindMailbox = internalMutation({
  args: fixtureFields,
  returns: v.string(),
  handler: async (ctx, input) => {
    const { bound } = await requireMailbox(ctx, input, "original");
    await ctx.db.patch("users", input.accountId, { verifiedEmail: bound });
    return bound;
  },
});

export const observe = internalQuery({
  args: fixtureFields,
  returns: v.object({
    active: v.boolean(),
    admitted: v.boolean(),
    nextDue: v.nullable(v.number()),
    deliveryRows: v.number(),
    acceptedRows: v.number(),
  }),
  handler: async (ctx, input) => {
    await requireMailbox(ctx, input, "bound");
    const [record, pilot] = await Promise.all([
      fixtureRecord(ctx, input),
      getPilotForUser(ctx, input.accountId),
    ]);
    const rows = record
      ? await ctx.db
          .query("reminderDeliveries")
          .withIndex("by_record", (q) => q.eq("recordId", record._id))
          .collect()
      : [];
    return {
      active: record?.state === "active",
      admitted: pilot !== null,
      nextDue: record?.nextDue ?? null,
      deliveryRows: rows.length,
      acceptedRows: rows.filter(({ status }) => status === "sent").length,
    };
  },
});

export const restorePreferences = internalMutation({
  args: fixtureFields,
  returns: v.null(),
  handler: async (ctx, input) => {
    await requireMailbox(ctx, input, "bound");
    const record = await fixtureRecord(ctx, input);
    if (record?.state !== "active") {
      throw new ConvexError("REMINDER_FIXTURE_INACTIVE");
    }
    await ctx.db.patch("records", record._id, {
      reminders: undefined,
      firstWeeklyWeek: undefined,
      nextDue: undefined,
    });
    return null;
  },
});

export const cleanup = internalMutation({
  args: fixtureFields,
  returns: v.boolean(),
  handler: async (ctx, input) => {
    const { bound, original } = await requireMailbox(ctx, input, "either");
    for (const email of [bound, original]) {
      const invite = await ctx.db
        .query("invitations")
        .withIndex("by_email", (q) => q.eq("email", email))
        .unique();
      if (invite?.enabled) {
        await ctx.runMutation(internal.pilot.setInvite, {
          email,
          enabled: false,
        });
      }
    }
    const record = await fixtureRecord(ctx, input);
    // The purge mutation deletes the record only after all indexed children are gone.
    if (!record) return true;
    if (record.state === "active") {
      await ctx.db.patch("records", record._id, { state: "deleting" });
      await ctx.scheduler.runAfter(0, internal.records.purge, {
        recordId: record._id,
      });
    }
    return false;
  },
});
