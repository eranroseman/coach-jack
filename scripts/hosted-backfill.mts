type BackfillArgs = {
  dryRun: boolean;
  paginationOpts: { cursor: string | null; numItems: number };
};

type BackfillPage = {
  continueCursor: string;
  isDone: boolean;
  eligible: number;
  inserted: number;
};

export class BackfillAssertionError extends Error {}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function readPage(value: unknown): BackfillPage {
  const page = value as Partial<BackfillPage> | null;
  if (
    !page ||
    typeof page.continueCursor !== "string" ||
    typeof page.isDone !== "boolean" ||
    !isCount(page.eligible) ||
    !isCount(page.inserted) ||
    page.inserted > page.eligible
  ) {
    throw new Error("Invalid hosted decline backfill result.");
  }
  return page as BackfillPage;
}

export function rehearseHostedBackfill(
  invoke: (args: BackfillArgs) => unknown,
  expected: number,
  onOutcome?: (outcome: "passed" | "failed" | "blocked") => void,
) {
  try {
    const counts = runBackfill(invoke, expected);
    onOutcome?.("passed");
    return counts;
  } catch (error) {
    onOutcome?.(error instanceof BackfillAssertionError ? "failed" : "blocked");
    throw error;
  }
}

export function runBackfill(
  invoke: (args: BackfillArgs) => unknown,
  expected?: number,
) {
  function scan(dryRun: boolean) {
    const visited = new Set<string>();
    let cursor: string | null = null;
    const counts = { pages: 0, eligible: 0, inserted: 0 };
    for (;;) {
      const page = readPage(
        invoke({ dryRun, paginationOpts: { cursor, numItems: 25 } }),
      );
      counts.pages++;
      counts.eligible += page.eligible;
      counts.inserted += page.inserted;
      if (page.isDone) return counts;
      if (!page.continueCursor || visited.has(page.continueCursor)) {
        throw new BackfillAssertionError(
          "Hosted decline backfill cursor did not advance.",
        );
      }
      visited.add(page.continueCursor);
      cursor = page.continueCursor;
    }
  }

  const dryRun = scan(true);
  if (dryRun.inserted !== 0)
    throw new BackfillAssertionError(
      "Hosted decline backfill dry run wrote records.",
    );
  if (expected !== undefined && dryRun.eligible !== expected)
    throw new BackfillAssertionError(
      "Hosted decline backfill did not find the legacy fixture.",
    );
  const apply = scan(false);
  if (
    apply.eligible !== apply.inserted ||
    (expected !== undefined && apply.inserted !== expected)
  )
    throw new BackfillAssertionError(
      "Hosted decline backfill did not migrate the legacy fixture.",
    );
  const replay = scan(false);
  if (replay.eligible !== 0 || replay.inserted !== 0)
    throw new BackfillAssertionError(
      "Hosted decline backfill replay wrote records.",
    );
  return {
    dryRun: { ...dryRun, inserted: dryRun.inserted },
    apply,
    replay: { ...replay, eligible: replay.eligible, inserted: replay.inserted },
  } as const;
}
