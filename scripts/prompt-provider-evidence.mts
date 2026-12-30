import { z } from "zod";

export type GatewayObservation = {
  requestId: string;
  inferenceIdentity: string;
  model: string;
  requestedAt: string;
};

export type GatewayRouteRecord = GatewayObservation & {
  provider: string;
  status: "completed";
};

export type RetentionPolicyEntry = {
  provider: string;
  reference: string;
  reviewedOn: string;
  expiresOn: string;
};

export type RetentionPolicy = {
  approvals: readonly RetentionPolicyEntry[];
};

export type RouteApproval = {
  providerCounts: Record<string, number>;
  matchedRequests: number;
  policyReferences: RetentionPolicyEntry[];
};

const knownProviders = new Set(["amazon-bedrock", "azure", "google-vertex"]);

function utcTimestamp(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(value)) {
    return Number.NaN;
  }
  const time = Date.parse(value);
  const canonical = value.includes(".") ? value : value.replace("Z", ".000Z");
  return Number.isFinite(time) && new Date(time).toISOString() === canonical
    ? time
    : Number.NaN;
}

export function approvedPolicy(
  provider: string,
  policy: RetentionPolicy,
  runStart: number,
  now: number,
): RetentionPolicyEntry {
  const entries = policy.approvals.filter(
    (entry) => entry.provider === provider,
  );
  if (entries.length !== 1) throw new Error("RETENTION_EVIDENCE_UNAPPROVED");
  const { reference, reviewedOn, expiresOn } = entries[0];
  const url = URL.parse(reference);
  const review = utcTimestamp(`${reviewedOn}T00:00:00Z`);
  const expiry = utcTimestamp(`${expiresOn}T23:59:59.999Z`);
  if (
    url?.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !Number.isFinite(review) ||
    !Number.isFinite(expiry) ||
    review > expiry ||
    review > runStart
  ) {
    throw new Error("RETENTION_EVIDENCE_INVALID");
  }
  if (now > expiry) throw new Error("RETENTION_EVIDENCE_EXPIRED");
  return { provider, reference, reviewedOn, expiresOn };
}

export type ApprovedRouteTransport = {
  observations(ids: readonly string[]): Promise<unknown>;
  servingRecords(requests: readonly GatewayObservation[]): Promise<unknown>;
};
export type RouteReaders = {
  source: (ids: string[]) => Promise<GatewayObservation[]>;
  lookup: (
    requests: readonly GatewayObservation[],
  ) => Promise<GatewayRouteRecord[]>;
};
type RouteWindow = {
  expectedIds: readonly string[];
  expectedInferenceIdentity: string;
  expectedModel: string;
  allowedProviders: readonly string[];
  runStartedAt: Date;
  now: Date;
};
const observation = z.object({
  requestId: z.string().min(1),
  inferenceIdentity: z.string().min(1),
  model: z.string().min(1),
  requestedAt: z
    .string()
    .refine((value) => Number.isFinite(utcTimestamp(value))),
});
const servingRecord = observation.extend({
  provider: z.string().min(1),
  status: z.literal("completed"),
});

export function createHostedRouteAdapters(
  transport: ApprovedRouteTransport,
): RouteReaders {
  if (
    typeof transport?.observations !== "function" ||
    typeof transport.servingRecords !== "function"
  )
    throw Error("ROUTE_EVIDENCE_UNAVAILABLE");
  async function read<T>(
    request: () => Promise<unknown>,
    schema: z.ZodType<T>,
  ) {
    let raw: unknown;
    try {
      raw = await request();
    } catch {
      throw Error("ROUTE_EVIDENCE_UNAVAILABLE");
    }
    const result = schema.safeParse(raw);
    if (!result.success) throw Error("ROUTE_EVIDENCE_MISMATCH");
    return result.data;
  }
  return {
    source: (ids) =>
      read(() => transport.observations(ids), z.array(observation)),
    lookup: (requests) =>
      read(() => transport.servingRecords(requests), z.array(servingRecord)),
  };
}

type HostedRouteBinding = {
  expectedInferenceIdentity: string;
  transport: ApprovedRouteTransport;
};
// Add only reviewed in-repo constructors after the service contract and probe are verified in #3.
const approvedBindings = new Map<string, () => HostedRouteBinding>();
export function hostedRouteReaders(name: string | undefined) {
  const binding = name && approvedBindings.get(name)?.();
  if (!binding) throw Error("ROUTE_EVIDENCE_UNAVAILABLE");
  return {
    expectedInferenceIdentity: binding.expectedInferenceIdentity,
    ...createHostedRouteAdapters(binding.transport),
  };
}

function validateObservations(
  requests: readonly GatewayObservation[],
  window: RouteWindow,
) {
  if (!requests.length) throw Error("ROUTE_EVIDENCE_MISSING");
  const {
    expectedIds,
    expectedInferenceIdentity,
    expectedModel,
    runStartedAt,
    now,
  } = window;
  const start = runStartedAt.getTime();
  const end = now.getTime();
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start > end ||
    !expectedInferenceIdentity?.trim() ||
    !expectedModel?.trim()
  )
    throw Error("ROUTE_EVIDENCE_MISMATCH");
  const ids = new Set(expectedIds);
  if (
    ids.size !== expectedIds.length ||
    new Set(requests.map((request) => request.requestId)).size !==
      requests.length
  )
    throw Error("ROUTE_EVIDENCE_AMBIGUOUS");
  if (requests.length !== ids.size) throw Error("ROUTE_EVIDENCE_MISMATCH");
  for (const request of requests) {
    const time = utcTimestamp(request.requestedAt);
    if (
      !request.requestId?.trim() ||
      !ids.has(request.requestId) ||
      request.inferenceIdentity !== expectedInferenceIdentity ||
      request.model !== expectedModel ||
      !Number.isFinite(time) ||
      time < start ||
      time > end
    )
      throw Error("ROUTE_EVIDENCE_MISMATCH");
  }
}

type Feeds = {
  requests: readonly GatewayObservation[];
  records: readonly GatewayRouteRecord[];
};
function matchObservedRoutes(input: RouteWindow & Feeds) {
  const { requests, records, expectedModel, allowedProviders } = input;
  validateObservations(requests, input);
  const recordsById = new Map<string, GatewayRouteRecord[]>();
  for (const record of records) {
    const matches = recordsById.get(record.requestId);
    if (matches) matches.push(record);
    else recordsById.set(record.requestId, [record]);
  }

  const providerCounts: Record<string, number> = {};
  for (const { requestId, inferenceIdentity, requestedAt } of requests) {
    const matches = recordsById.get(requestId);
    if (!matches) throw new Error("ROUTE_EVIDENCE_MISSING");
    if (matches.length !== 1) throw new Error("ROUTE_EVIDENCE_AMBIGUOUS");
    const [record] = matches;
    if (
      record.status !== "completed" ||
      record.inferenceIdentity !== inferenceIdentity ||
      record.model !== expectedModel ||
      record.requestedAt !== requestedAt
    ) {
      throw new Error("ROUTE_EVIDENCE_MISMATCH");
    }
    if (!knownProviders.has(record.provider))
      throw new Error("ROUTE_PROVIDER_UNKNOWN");
    if (!allowedProviders.includes(record.provider))
      throw new Error("ROUTE_PROVIDER_DISALLOWED");

    providerCounts[record.provider] =
      (providerCounts[record.provider] ?? 0) + 1;
  }

  if (records.length !== requests.length)
    throw Error("ROUTE_EVIDENCE_MISMATCH");
  return { providerCounts, matchedRequests: requests.length };
}

export function verifyObservedRoutes(
  input: RouteWindow & Feeds & { policy: RetentionPolicy },
): RouteApproval {
  const matched = matchObservedRoutes(input);
  const policyReferences = ["kilo", ...Object.keys(matched.providerCounts)].map(
    (provider) =>
      approvedPolicy(
        provider,
        input.policy,
        input.runStartedAt.getTime(),
        input.now.getTime(),
      ),
  );
  return { ...matched, policyReferences };
}

export async function readRouteFeeds(
  window: RouteWindow,
  { source, lookup }: RouteReaders,
) {
  const requests = await source([...window.expectedIds]);
  validateObservations(requests, window);
  const records = await lookup(requests);
  return { requests, records };
}

export type RouteProbeInput = RouteWindow & Partial<RouteReaders>;
export async function probeHostedRoutes(
  input: RouteProbeInput,
): Promise<{ status: "passed" | "blocked"; matched: number; code?: string }> {
  const { source, lookup } = input;
  try {
    if (!source || !lookup || input.expectedIds.length !== 2)
      throw Error("ROUTE_EVIDENCE_UNAVAILABLE");
    const feeds = await readRouteFeeds(input, { source, lookup });
    const { matchedRequests } = matchObservedRoutes({ ...input, ...feeds });
    return { status: "passed", matched: matchedRequests };
  } catch {
    return {
      status: "blocked",
      matched: 0,
      code: "ROUTE_EVIDENCE_UNAVAILABLE",
    };
  }
}

// The documented analytics API currently exposes aggregate results.
export async function lookupRoutes(
  _requests: readonly GatewayObservation[],
): Promise<GatewayRouteRecord[]> {
  throw new Error("ROUTE_EVIDENCE_UNAVAILABLE");
}
