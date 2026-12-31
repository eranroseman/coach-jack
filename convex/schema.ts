import { evidenceTables } from "./coachEvidenceTables";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { pillars } from "./domain/actions";

export const activityFields = {
  type: v.string(),
  date: v.string(),
  minutes: v.union(v.number(), v.null()),
  start: v.optional(v.string()),
  intensity: v.optional(v.string()),
  notes: v.optional(v.string()),
};

const fallback = v.object({
  condition: v.string(),
  type: v.string(),
  minutes: v.number(),
});
export const plannedFields = {
  type: v.string(),
  intensity: v.string(),
  minutes: v.number(),
  date: v.union(v.string(), v.null()),
  schedule: v.string(),
  localTime: v.optional(v.string()),
  fallback: v.optional(fallback),
};

const planState = v.union(
  v.literal("active"),
  v.literal("skipped"),
  v.literal("removed"),
);
const planProjection = {
  effective: v.object(plannedFields),
  effectiveWeek: v.string(),
  state: planState,
  version: v.number(),
};

export const linkDecision = v.union(
  v.object({ basis: v.literal("attempt") }),
  v.object({ basis: v.literal("fallback"), condition: v.string() }),
  v.object({ basis: v.literal("substitution"), fingerprint: v.string() }),
);

const plannedId = v.id("plannedActivities");
const planned = v.object(plannedFields);
const revision = v
  .object({
    ...plannedFields,
    localTime: v.optional(v.union(v.string(), v.null())),
    fallback: v.optional(v.union(fallback, v.null())),
  })
  .partial();
export const planChange = v.union(
  v.object({
    kind: v.literal("createWeek"),
    week: v.string(),
    activities: v.array(planned),
  }),
  v.object({
    kind: v.literal("addActivity"),
    week: v.string(),
    activity: planned,
  }),
  v.object({ kind: v.literal("reviseActivity"), plannedId, patch: revision }),
  v.object({ kind: v.literal("skipActivity"), plannedId }),
  v.object({ kind: v.literal("unskipActivity"), plannedId }),
  v.object({
    kind: v.literal("unlinkActivity"),
    plannedId,
    activityId: v.id("activities"),
  }),
  v.object({
    kind: v.literal("reconsiderSubstitution"),
    plannedId,
    activityId: v.id("activities"),
    declineId: v.id("declinedSubstitutions"),
    sourceTurnId: v.optional(v.id("coachTurns")),
  }),
  v.object({ kind: v.literal("removePlannedActivity"), plannedId }),
  v.object({
    kind: v.literal("linkActivity"),
    plannedId,
    activityId: v.id("activities"),
    basis: v.union(
      v.literal("attempt"),
      v.literal("fallback"),
      v.literal("substitution"),
    ),
    condition: v.optional(v.string()),
  }),
);

export const turnFields = {
  recordId: v.id("records"),
  conversationId: v.string(),
  turnId: v.string(),
};
export const modelSelection = v.object({
  model: v.string(),
  providers: v.array(v.string()),
});
export const activationFields = {
  targetUrl: v.string(),
  revisionId: v.id("coachPromptRevisions"),
  expectedActivationId: v.union(v.id("coachPromptActivations"), v.null()),
  requestId: v.string(),
  operatorId: v.string(),
};
export const approvalProof = v.union(
  v.object({
    kind: v.literal("pass"),
    compatible: v.literal(true),
    reviewReference: v.string(),
    evaluatedFingerprint: v.string(),
    evaluatedSelection: modelSelection,
  }),
  v.object({
    kind: v.literal("reuse"),
    compatible: v.literal(true),
    fromActivationId: v.id("coachPromptActivations"),
  }),
);
export const closedState = v.union(
  v.literal("applied"),
  v.literal("declined"),
  v.literal("stale"),
  v.literal("retired"),
);

export const answers = v.record(v.string(), v.union(v.string(), v.null()));
export const reviewVersions = v.record(v.string(), v.number());
export const turnState = v.union(
  v.literal("running"),
  v.literal("complete"),
  v.literal("failed"),
);

export const reminderFields = {
  weekly: v.object({
    enabled: v.boolean(),
    weekday: v.number(),
    time: v.string(),
  }),
  daily: v.object({
    enabled: v.boolean(),
    fallbackTime: v.optional(v.string()),
  }),
};
export const mailRequest = v.object({
  to: v.string(),
  appUrl: v.string(),
  body: v.string(),
  occurrenceKey: v.string(),
});

export const goalFields = {
  words: v.string(),
  pillar: v.union(...pillars.map((pillar) => v.literal(pillar))),
  status: v.union(
    v.literal("active"),
    v.literal("paused"),
    v.literal("achieved"),
    v.literal("retired"),
  ),
  version: v.number(),
};

export default defineSchema({
  ...evidenceTables(turnFields),
  coachPromptActivations: defineTable({
    ...activationFields,
    proof: v.union(approvalProof, v.object({ kind: v.literal("candidate") })),
    sequence: v.number(),
    previousRevisionId: v.union(v.id("coachPromptRevisions"), v.null()),
    activatedAt: v.number(),
    selection: modelSelection,
    reviewReference: v.union(v.string(), v.null()),
  })
    .index("by_sequence", ["sequence"])
    .index("by_request_id", ["requestId"]),
  coachPromptRevisions: defineTable({
    sourceCommit: v.string(),
    fingerprint: v.string(),
    byteLength: v.number(),
    storageId: v.id("_storage"),
  }).index("by_source_commit", ["sourceCommit"]),
  reminderSlots: defineTable({
    recordId: v.id("records"),
    occurrenceId: v.string(),
    date: v.string(),
    plannedId: v.optional(v.id("plannedActivities")),
    until: v.optional(v.string()),
    postponedEnd: v.optional(v.string()),
    deliveryId: v.optional(v.id("reminderDeliveries")),
  })
    .index("by_record_slot", ["recordId", "occurrenceId"])
    .index("by_record_end", ["recordId", "postponedEnd"]),
  reminderDeliveries: defineTable({
    recordId: v.id("records"),
    slots: v.array(v.string()),
    status: v.union(
      v.literal("pending"),
      v.literal("sent"),
      v.literal("failed"),
      v.literal("uncertain"),
    ),
    request: v.optional(mailRequest),
    providerId: v.optional(v.string()),
    queued: v.optional(v.boolean()),
    deadline: v.number(),
    retryAt: v.optional(v.number()),
    attempts: v.number(),
  })
    .index("by_record", ["recordId"])
    .index("by_retry", ["retryAt"]),
  profiles: defineTable({ recordId: v.id("records"), answers }).index(
    "by_record",
    ["recordId"],
  ),
  reviews: defineTable({
    recordId: v.id("records"),
    week: v.string(),
    answers,
    complete: v.boolean(),
    version: v.optional(v.number()),
  }).index("by_record_week", ["recordId", "week"]),
  reflections: defineTable({
    recordId: v.id("records"),
    date: v.string(),
    text: v.string(),
    version: v.optional(v.number()),
    activityId: v.optional(v.id("activities")),
    turnId: v.optional(v.id("coachTurns")),
  })
    .index("by_record_date", ["recordId", "date"])
    .index("by_turn", ["turnId"]),
  coachTurns: defineTable({
    promptRevisionId: v.optional(v.id("coachPromptRevisions")),
    ...turnFields,
    current: v.boolean(),
    consentVersion: v.optional(v.number()),
    sequence: v.optional(v.number()),
    readOnly: v.optional(v.literal(true)),
    asksActivityDate: v.optional(v.literal(true)),
    state: v.optional(turnState),
    reservationDate: v.optional(v.string()),
    reviewSnapshot: v.optional(
      v.object({ id: v.string(), versions: reviewVersions }),
    ),
    continuationDigest: v.optional(v.string()),
    draftOffered: v.optional(v.literal(true)),
    activityIds: v.optional(v.array(v.id("activities"))),
    declineReceipts: v.optional(
      v.array(
        v.object({
          plannedId: v.id("plannedActivities"),
          activityId: v.id("activities"),
        }),
      ),
    ),
    proposalId: v.optional(v.id("proposals")),
  })
    .index("by_turn", ["recordId", "conversationId", "turnId"])
    .index("by_current", ["recordId", "conversationId", "current"])
    .index("by_sequence", ["recordId", "conversationId", "sequence"]),
  proposals: defineTable({
    ...turnFields,
    change: planChange,
    reason: v.string(),
    state: v.union(v.literal("pending"), closedState),
    versions: v.array(v.object({ week: v.string(), version: v.number() })),
  }).index("by_record", ["recordId"]),
  users: defineTable({ verifiedEmail: v.optional(v.string()) }),
  goals: defineTable({
    recordId: v.id("records"),
    ...goalFields,
  }).index("by_record", ["recordId"]),
  records: defineTable({
    accountId: v.id("users"),
    state: v.union(v.literal("active"), v.literal("deleting")),
    revision: v.number(),
    consent: v.optional(
      v.object({ selection: modelSelection, version: v.number() }),
    ),
    focusId: v.optional(v.nullable(v.id("goals"))),
    goalCount: v.optional(v.number()),
    completedActivityCount: v.optional(v.number()),
    timeZone: v.string(),
    reminders: v.optional(v.object(reminderFields)),
    firstWeeklyWeek: v.optional(v.string()),
    nextDue: v.optional(v.number()),
    coachingFactCount: v.optional(v.number()),
    proposalCount: v.optional(v.number()),
    weeklyPlanCount: v.optional(v.number()),
    plannedActivityCount: v.optional(v.number()),
  })
    .index("by_account_state", ["accountId", "state"])
    .index("by_due", ["state", "nextDue"]),
  activities: defineTable({
    recordId: v.id("records"),
    version: v.number(),
    entryNumber: v.optional(v.number()),
    ...activityFields,
  }).index("by_record_date", ["recordId", "date"]),
  activityReceipts: defineTable({
    recordId: v.id("records"),
    submissionId: v.string(),
    activityId: v.id("activities"),
    status: v.union(v.literal("saved"), v.literal("removed")),
    digest: v.optional(v.string()),
  })
    .index("by_record_submission", ["recordId", "submissionId"])
    .index("by_record_activity", ["recordId", "activityId"]),
  weeklyPlans: defineTable({
    recordId: v.id("records"),
    week: v.string(),
  }).index("by_record_week", ["recordId", "week"]),
  plannedActivities: defineTable({
    recordId: v.id("records"),
    planId: v.id("weeklyPlans"),
    original: v.object(plannedFields),
    originalWeek: v.string(),
    ...planProjection,
  })
    .index("by_record_original_week", ["recordId", "originalWeek"])
    .index("by_record_effective_week", ["recordId", "effectiveWeek"]),
  planRevisions: defineTable({
    recordId: v.id("records"),
    plannedId: v.id("plannedActivities"),
    ...planProjection,
  }).index("by_record_planned_version", ["recordId", "plannedId", "version"]),
  activityLinks: defineTable({
    recordId: v.id("records"),
    plannedId: v.id("plannedActivities"),
    activityId: v.id("activities"),
    decision: linkDecision,
  })
    .index("by_record_planned", ["recordId", "plannedId"])
    .index("by_record_activity", ["recordId", "activityId"]),
  declinedSubstitutions: defineTable({
    recordId: v.id("records"),
    plannedId: v.id("plannedActivities"),
    activityId: v.id("activities"),
    sourceTurnId: v.id("coachTurns"),
  })
    .index("by_record_planned_activity", [
      "recordId",
      "plannedId",
      "activityId",
    ])
    .index("by_record_activity", ["recordId", "activityId"]),
  weekVersions: defineTable({
    recordId: v.id("records"),
    week: v.string(),
    version: v.number(),
  }).index("by_record_week", ["recordId", "week"]),
  invitations: defineTable({
    email: v.string(),
    enabled: v.boolean(),
  }).index("by_email", ["email"]),
});
