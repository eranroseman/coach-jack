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

export function verifyObservedRoutes(input: {
  requests: readonly GatewayObservation[];
  records: readonly GatewayRouteRecord[];
  expectedModel: string;
  allowedProviders: readonly string[];
  policy: RetentionPolicy;
  runStartedAt: Date;
  now: Date;
}): RouteApproval {
  const {
    requests,
    records,
    expectedModel,
    allowedProviders,
    policy,
    runStartedAt,
    now,
  } = input;
  if (!requests.length) throw new Error("ROUTE_EVIDENCE_MISSING");

  const runStart = runStartedAt.getTime();
  const runEnd = now.getTime();
  if (
    !Number.isFinite(runStart) ||
    !Number.isFinite(runEnd) ||
    runStart > runEnd
  ) {
    throw new Error("ROUTE_EVIDENCE_MISMATCH");
  }

  const recordsById = new Map<string, GatewayRouteRecord[]>();
  for (const record of records) {
    const matches = recordsById.get(record.requestId);
    if (matches) matches.push(record);
    else recordsById.set(record.requestId, [record]);
  }

  const seen = new Set<string>();
  const providerCounts: Record<string, number> = {};
  for (const request of requests) {
    const { requestId, inferenceIdentity, model, requestedAt } = request;
    const requestTime = utcTimestamp(requestedAt);
    if (
      !requestId?.trim() ||
      !inferenceIdentity?.trim() ||
      !expectedModel.trim() ||
      model !== expectedModel ||
      !Number.isFinite(requestTime) ||
      requestTime < runStart ||
      requestTime > runEnd
    ) {
      throw new Error("ROUTE_EVIDENCE_MISMATCH");
    }
    if (seen.has(requestId)) throw new Error("ROUTE_EVIDENCE_AMBIGUOUS");
    seen.add(requestId);

    const matches = recordsById.get(requestId);
    if (!matches) throw new Error("ROUTE_EVIDENCE_MISSING");
    if (matches.length !== 1) throw new Error("ROUTE_EVIDENCE_AMBIGUOUS");
    const [record] = matches;
    if (
      record.status !== "completed" ||
      record.inferenceIdentity !== inferenceIdentity ||
      record.model !== expectedModel ||
      utcTimestamp(record.requestedAt) !== requestTime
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

  const policyReferences = ["kilo", ...Object.keys(providerCounts)].map(
    (provider) => approvedPolicy(provider, policy, runStart, runEnd),
  );
  return { providerCounts, matchedRequests: seen.size, policyReferences };
}

// The documented analytics API currently exposes aggregate results.
export async function lookupRoutes(
  _requests: readonly GatewayObservation[],
): Promise<GatewayRouteRecord[]> {
  throw new Error("ROUTE_EVIDENCE_UNAVAILABLE");
}
