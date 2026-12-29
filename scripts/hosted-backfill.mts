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
        throw new Error("Hosted decline backfill cursor did not advance.");
      }
      visited.add(page.continueCursor);
      cursor = page.continueCursor;
    }
  }

  const dryRun = scan(true);
  if (dryRun.inserted !== 0)
    throw new Error("Hosted decline backfill dry run wrote records.");
  const apply = scan(false);
  const replay = scan(false);
  if (replay.inserted !== 0)
    throw new Error("Hosted decline backfill replay wrote records.");
  return { dryRun, apply, replay };
}
