import { z } from "zod";

// Only the disposable local copy of coach.ts imports this transport. The SDK
// still executes the real tools, including reads after a reviewed save.
const request = z.object({
  model: z.literal("fictional/local"),
  messages: z.array(
    z.object({
      role: z.string(),
      content: z.string().nullish(),
      tool_call_id: z.string().optional(),
    }),
  ),
  tools: z
    .array(z.object({ function: z.object({ name: z.string() }) }))
    .default([]),
});
const progress = z.object({
  knownMinutes: z.number(),
  missingDurations: z.number(),
  weeks: z
    .array(
      z.object({
        start: z.iso.date(),
        end: z.iso.date(),
        totalActivities: z.number(),
        knownMinutes: z.number(),
        open: z.boolean(),
      }),
    )
    .min(1),
});

function table(result: z.infer<typeof progress>) {
  return [
    "| Dates | Known minutes | Status |",
    "| --- | --- | --- |",
    ...result.weeks.map((row) => {
      const status = row.totalActivities
        ? row.open
          ? "so far"
          : "activity logged"
        : row.open
          ? "no activity logged so far"
          : "no activity logged";
      return `| ${row.start} to ${row.end} | ${row.knownMinutes} | ${status} |`;
    }),
    "",
    `Known minutes: ${result.knownMinutes}  `,
    `Missing durations: ${result.missingDurations}`,
  ].join("\n");
}

const date = String.raw`(\d{4}-\d\d-\d\d)`;
const dates = `${date} through ${date}`;
const draftRequest = new RegExp(
  `^Draft activities for ${date}(?: and show progress ${dates})?$`,
);
const progressRequest = new RegExp(`^Show progress ${dates}$`);

function step({ messages, tools }: z.infer<typeof request>) {
  const last = messages.at(-1);
  const user = messages.filter((message) => message.role === "user").at(-1);
  if (!last?.content) return;
  if (user?.role !== "user" || !user.content) return;
  if (
    user.content === "Check consent" &&
    messages.filter((message) => message.role !== "system").length === 1 &&
    messages[0].role === "system"
  )
    return "Consent check complete.";

  const weekly = /^Draft lunch (\d{4}-W\d{2})$/.exec(user.content);
  const checkIn = /^Check in (\d{4}-W\d{2})$/.exec(user.content);
  const sharing = /^Check sharing (\d{4}-\d\d-\d\d)$/.exec(user.content);
  if (user.content === "Echo shared rating" || sharing) {
    const ratingHits = messages.filter(
      (m) =>
        m.role === "system" &&
        m.content?.startsWith("Shared satisfaction ratings") &&
        m.content.includes('"pillar":"sleep"') &&
        m.content.includes('"value":8'),
    ).length;
    const echoHits = messages.filter(
      (m) => m.role === "assistant" && m.content?.includes("Sleep echo"),
    ).length;
    if (user.content === "Echo shared rating")
      return ratingHits === 1 ? "Sleep echo 8." : undefined;
    // Fail only the post-save read. Never emit any part of the request.
    const continuation = messages.some(
      (m) =>
        m.role === "system" &&
        m.content?.includes("The reviewed activity save is complete."),
    );
    if (continuation || (!ratingHits && !echoHits)) {
      console.log(`LOCAL_SHARING ${ratingHits} ${echoHits}`);
      if (continuation) return;
      return `Rating hits ${ratingHits}, echo hits ${echoHits}`;
    }
  }
  const walk = new RegExp(`^Just log a 20-minute walk on ${date}\\.$`).exec(
    user.content,
  );
  const draft = walk ?? sharing ?? draftRequest.exec(user.content);
  const range = sharing
    ? [sharing[1], sharing[1]]
    : draft?.[2]
      ? draft.slice(2)
      : progressRequest.exec(user.content)?.slice(1);
  const read = range && {
    name: "readProgress",
    args: { start: range[0], end: range[1] },
  };
  const names = tools.map((tool) => tool.function.name);
  if (last.role === "tool") {
    const result = JSON.parse(last.content);
    if (
      checkIn &&
      last.tool_call_id === "readReview" &&
      result.summary.week === checkIn[1]
    ) {
      const [action] = z
        .array(z.object({ fulfilledCount: z.number(), times: z.number() }))
        .length(1)
        .parse(result.summary.planned);
      return `${action.fulfilledCount} of ${action.times}`;
    }
    if (
      (draft || weekly) &&
      last.tool_call_id === "draftActivities" &&
      result.reviewPending === true
    )
      return "Review the activity.";
    if (read && last.tool_call_id === "readProgress")
      return table(progress.parse(result));
    if (last.tool_call_id !== "beginCoachWork" || result.ready !== true) return;
  }
  if (checkIn && names.includes("readReview"))
    return { name: "readReview", args: { week: checkIn[1] } };
  if ((draft || weekly) && names.includes("beginCoachWork"))
    return {
      name: "beginCoachWork",
      args: {
        kind: "activityReport",
        // Pending reviews display the grant's status before the review prompt.
        statusAnswer: draft?.[2]
          ? Array.from(
              { length: 12 },
              (_, index) =>
                `Week ${index + 1}: Review each entry for its date and duration before comparing totals. A missing duration does not contribute minutes.`,
            ).join("\n\n")
          : undefined,
      },
    };
  if (weekly && names.includes("draftActivities"))
    return {
      name: "draftActivities",
      args: {
        weekly: {
          week: weekly[1],
          pillar: "nutrition",
          type: "Bean salad",
          mode: "total",
          count: 1,
        },
      },
    };
  if (draft && names.includes("draftActivities")) {
    return {
      name: "draftActivities",
      args: {
        // The hosted gateway returned null for an unspecified intensity.
        activities: [
          { date: draft[1], type: "Walk", minutes: 20, intensity: null },
        ],
        reads: read ? [read] : [],
      },
    };
  }
  if (read && names.includes("readProgress")) return read;
}

function completion(body: z.infer<typeof request>) {
  const reply = step(body);
  if (!reply) return;
  const message =
    typeof reply === "string"
      ? { content: reply }
      : {
          content: null,
          tool_calls: [
            {
              id: reply.name,
              type: "function",
              function: {
                name: reply.name,
                arguments: JSON.stringify(reply.args),
              },
            },
          ],
        };
  return Response.json({
    id: crypto.randomUUID(),
    model: body.model,
    created: 0,
    object: "chat.completion",
    choices: [
      {
        index: 0,
        message: { role: "assistant", ...message },
        finish_reason: typeof reply === "string" ? "stop" : "tool_calls",
      },
    ],
  });
}

export const scriptedFetch: typeof fetch = async (input, init) => {
  try {
    if (
      String(input) === "https://ai-gateway.kilo.ai/api/v1/chat/completions" &&
      init?.method === "POST" &&
      typeof init.body === "string"
    ) {
      const response = completion(request.parse(JSON.parse(init.body)));
      if (response) return response;
    }
  } catch {
    // Never surface request or tool result contents.
  }
  throw new Error("Unsupported local Coach request");
};
