import { execFileSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

const commit = z.string().regex(/^[a-f0-9]{40}$/);
const identifier = z.string().regex(/^[A-Za-z0-9._-]{1,128}$/);
const positiveInteger = z.number().int().positive();
const promptSchema = z.strictObject({
  sourceCommit: commit,
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  revisionId: identifier,
  activationId: identifier,
  model: z.string().regex(/^[A-Za-z0-9._/-]{1,256}$/),
  providers: z.array(identifier),
});
const scan = z.strictObject({
  pages: positiveInteger,
  eligible: z.int().nonnegative(),
  inserted: z.int().nonnegative(),
});
export const receiptSchema = z.strictObject({
  version: z.literal(1),
  runId: z.string().regex(/^[1-9][0-9]*$/),
  runAttempt: positiveInteger,
  testedAppCommit: commit,
  resolvedAppAttemptId: positiveInteger.optional(),
  deployedAppCommit: commit,
  target: z
    .string()
    .max(63)
    .regex(/^[a-z]+-[a-z]+-[0-9]+$/),
  prompt: promptSchema,
  backfill: z
    .strictObject({
      runId: z.string().regex(/^[1-9][0-9]*$/),
      runAttempt: positiveInteger,
      dryRun: scan.extend({ inserted: z.literal(0) }),
      apply: scan.refine((x) => x.eligible === x.inserted),
      replay: scan.extend({ eligible: z.literal(0), inserted: z.literal(0) }),
    })
    .optional(),
  previous: z
    .strictObject({ deployedAppCommit: commit, prompt: promptSchema })
    .nullable(),
});

const attemptSchema = z.strictObject({
  version: z.literal(1),
  prior: receiptSchema,
  appCommit: commit,
  runId: receiptSchema.shape.runId,
  runAttempt: positiveInteger,
  backfill: receiptSchema.shape.backfill,
});
export type AppAttempt = z.infer<typeof attemptSchema>;
export type StoredAttempt = { id: number; attempt: AppAttempt };
export interface AttemptApi {
  listAttempts(page: number): Promise<unknown[]>;
  createAttempt(attempt: AppAttempt): Promise<unknown>;
}

export type VerifiedRelease = z.infer<typeof receiptSchema>;
export type ReleasePrompt = z.infer<typeof promptSchema>;

export interface DeploymentApi {
  list(page: number): Promise<unknown[]>;
  latestStatus(id: number): Promise<unknown>;
  create(release: VerifiedRelease): Promise<unknown>;
  markSuccess(id: number, receipt: VerifiedRelease): Promise<unknown>;
}

const environment = "production-verified";
const task = "coach-jack-release";
const attemptEnvironment = "production-app-attempt";
const attemptTask = "coach-jack-app-attempt";
const deploymentSchema = z.object({
  id: positiveInteger,
  environment: z.literal(environment),
  task: z.literal(task),
  sha: commit,
  ref: commit,
  payload: z.unknown(),
});
const attemptDeployment = deploymentSchema.extend({
  environment: z.literal(attemptEnvironment),
  task: z.literal(attemptTask),
});
const statusSchema = z.object({
  id: positiveInteger,
  environment: z.literal(environment),
  state: z.literal("success"),
});

function readDeployment(value: unknown) {
  const deployment = deploymentSchema.safeParse(value);
  if (!deployment.success) return null;
  const { id, sha, ref, payload } = deployment.data;
  let decoded: unknown;
  try {
    decoded = typeof payload === "string" ? JSON.parse(payload) : payload;
  } catch {
    return null;
  }
  const parsed = receiptSchema.safeParse(decoded);
  if (!parsed.success || parsed.data.testedAppCommit !== sha || sha !== ref)
    return null;
  return { id, release: parsed.data };
}

async function deployments(api: DeploymentApi, target: string) {
  const candidates: NonNullable<ReturnType<typeof readDeployment>>[] = [];
  for (let page = 1; ; page++) {
    const batch = await api.list(page);
    if (batch.length === 0) break;
    for (const value of batch) {
      const candidate = readDeployment(value);
      if (candidate?.release.target === target) candidates.push(candidate);
    }
  }
  return candidates.sort((left, right) => right.id - left.id);
}

export async function readVerifiedRelease(
  api: DeploymentApi,
  target: string,
): Promise<VerifiedRelease | null> {
  for (const { id, release } of await deployments(api, target)) {
    if (statusSchema.safeParse(await api.latestStatus(id)).success)
      return release;
  }
  return null;
}

async function matchingDeployment(
  api: DeploymentApi,
  receipt: VerifiedRelease,
) {
  const matching = (await deployments(api, receipt.target)).filter(
    (entry) =>
      entry.release.runId === receipt.runId &&
      entry.release.runAttempt === receipt.runAttempt,
  );
  if (
    matching.length > 1 ||
    (matching[0] && !isDeepStrictEqual(matching[0].release, receipt))
  ) {
    throw new Error("Conflicting verified release receipt.");
  }
  return matching.at(0);
}

async function confirmWrite<T>(
  post: () => Promise<T | undefined>,
  read: () => Promise<T | undefined>,
): Promise<T> {
  // GitHub provides no idempotency key. An uncertain POST is followed only by reads.
  const posted = await post().catch(() => undefined);
  if (posted !== undefined) return posted;
  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 1_000));
    const observed = await read();
    if (observed !== undefined) return observed;
  }
  throw new Error("Could not confirm the verified release write.");
}

function successStatus(value: unknown) {
  return statusSchema.safeParse(value).data;
}

// Read-only reconciliation after an uncertain acknowledgement.
export async function confirmVerifiedRelease(
  api: DeploymentApi,
  receipt: VerifiedRelease,
): Promise<boolean> {
  const entry = await matchingDeployment(api, receipt);
  return Boolean(entry && successStatus(await api.latestStatus(entry.id)));
}

// Production callers serialize writes and own recovery after an unresolved write.
export async function recordVerifiedRelease(
  api: DeploymentApi,
  release: VerifiedRelease,
): Promise<void> {
  const parsed = receiptSchema.safeParse(release);
  if (!parsed.success) throw new Error("Invalid verified release receipt.");
  const receipt = parsed.data;
  const existing = await matchingDeployment(api, receipt);
  if (existing && successStatus(await api.latestStatus(existing.id))) return;

  const deployment =
    existing ??
    (await confirmWrite(
      async () => {
        const created = readDeployment(await api.create(receipt));
        if (created && isDeepStrictEqual(created.release, receipt))
          return created;
      },
      () => matchingDeployment(api, receipt),
    ));

  await confirmWrite(
    async () => successStatus(await api.markSuccess(deployment.id, receipt)),
    async () => successStatus(await api.latestStatus(deployment.id)),
  );
}

// Immutable, separate from successful deployments. Malformed entries must
// block production because they could describe an interrupted backend write.
export async function readAppAttempt(
  api: AttemptApi,
  target: string,
): Promise<StoredAttempt | null> {
  let latest: StoredAttempt | null = null;
  for (let page = 1; ; page++) {
    const batch = await api.listAttempts(page);
    if (!batch.length) return latest;
    for (const value of batch) {
      const { id, ref, sha, payload } = attemptDeployment.parse(value);
      const attempt = attemptSchema.parse(
        typeof payload === "string" ? JSON.parse(payload) : payload,
      );
      if (
        ref !== sha ||
        sha !== attempt.appCommit ||
        attempt.prior.target !== target
      )
        throw new Error("Invalid app attempt binding");
      if (!latest || id > latest.id) latest = { id, attempt };
    }
  }
}

export async function saveAppAttempt(
  api: AttemptApi,
  input: AppAttempt,
): Promise<StoredAttempt> {
  const attempt = attemptSchema.parse(input);
  // Confirm visibility in the same listing that future releases consult.
  return confirmWrite(
    async () => {
      await api.createAttempt(attempt);
      return undefined;
    },
    async () => {
      const latest = await readAppAttempt(api, attempt.prior.target);
      if (latest && isDeepStrictEqual(latest.attempt, attempt)) return latest;
    },
  );
}

export function githubEnvironment() {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    GH_TOKEN: process.env.GH_TOKEN,
  };
}

function githubRequest(endpoint: string, body?: object): unknown {
  try {
    const args = ["api", "-H", "Accept: application/vnd.github+json", endpoint];
    if (body) args.push("--method", "POST", "--input", "-");
    const output = execFileSync("gh", args, {
      env: githubEnvironment(),
      input: body ? JSON.stringify(body) : "",
      encoding: "utf8",
      stdio: ["pipe", "pipe", "ignore"],
      timeout: 30_000,
    });
    return JSON.parse(output);
  } catch {
    throw new Error("Could not access GitHub verified release deployments.");
  }
}

export function githubDeploymentApi(
  repository: string,
): DeploymentApi & AttemptApi {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) {
    throw new Error("Invalid verified release repository.");
  }
  const endpoint = `repos/${repository}/deployments`;
  function list(endpoint: string): unknown[] {
    const result = githubRequest(endpoint);
    if (!Array.isArray(result))
      throw new Error("Invalid GitHub deployment listing.");
    return result;
  }
  return {
    async listAttempts(page) {
      return list(
        `${endpoint}?environment=${attemptEnvironment}&task=${attemptTask}&per_page=100&page=${page}`,
      );
    },
    async createAttempt(attempt) {
      return githubRequest(endpoint, {
        environment: attemptEnvironment,
        task: attemptTask,
        ref: attempt.appCommit,
        required_contexts: [],
        auto_merge: false,
        payload: attempt,
      });
    },
    async list(page) {
      return list(
        `${endpoint}?environment=${environment}&task=${task}&per_page=100&page=${page}`,
      );
    },
    async latestStatus(id) {
      return list(`${endpoint}/${id}/statuses?per_page=1`)[0] ?? null;
    },
    async create(release) {
      return githubRequest(endpoint, {
        environment,
        task,
        ref: release.testedAppCommit,
        auto_merge: false,
        required_contexts: [],
        payload: release,
      });
    },
    async markSuccess(id, receipt) {
      return githubRequest(`${endpoint}/${id}/statuses`, {
        environment,
        state: "success",
        auto_inactive: false,
        log_url: `https://github.com/${repository}/actions/runs/${receipt.runId}/attempts/${receipt.runAttempt}`,
      });
    },
  };
}
