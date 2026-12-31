// @vitest-environment node

import { execFileSync, spawnSync, type StdioOptions } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, test } from "vitest";

const checker = fileURLToPath(new URL("./verify-docs.mjs", import.meta.url));
const stdio = ["ignore", "pipe", "pipe"] satisfies StdioOptions;
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "coach-jack-doc-links-"));
  execFileSync("git", ["init", "--quiet"], { cwd: root, stdio });
  mkdirSync(join(root, "docs"));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function check() {
  return spawnSync(process.execPath, [checker], {
    cwd: root,
    encoding: "utf8",
    stdio,
  });
}

test("validates repository links and GitHub heading or line anchors", () => {
  writeFileSync(
    join(root, "README.md"),
    [
      "# Documentation",
      "[Runbook][runbook] · [Index](#documentation) · [Directory](/docs/)",
      "[Line](runner.mjs#L1-L2) · [External](https://example.com/missing.md)",
      "`[Example](missing.md)`",
      "~~~md\n[Example](missing.md)\n~~~",
      "[runbook]: <docs/Run%20checks.md#browser-setup-1>",
    ].join("\n\n"),
  );
  writeFileSync(
    join(root, "docs/Run checks.md"),
    "## Browser **setup**\n\n## Browser `setup`\n",
  );
  writeFileSync(join(root, "runner.mjs"), "// First line\n// Second line\n");

  expect(check()).toMatchObject({ status: 0, stderr: "" });
});

test("reports old paths, renamed headings, and invalid line ranges", () => {
  writeFileSync(join(root, "docs/runbook.md"), "## First section\n");
  writeFileSync(join(root, "docs/review.md"), "## Original heading\n");
  writeFileSync(join(root, "runner.mjs"), "// One line\n");
  writeFileSync(
    join(root, "README.md"),
    [
      "[Runbook](docs/runbook.md)",
      "[Review](docs/review.md#original-heading)",
      "[Line](runner.mjs#L2)",
    ].join("\n"),
  );
  execFileSync("git", ["add", "."], { cwd: root, stdio });
  renameSync(join(root, "docs/runbook.md"), join(root, "docs/setup.md"));
  writeFileSync(join(root, "docs/review.md"), "## Current heading\n");

  const result = check();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('README.md: missing path "docs/runbook.md"');
  expect(result.stderr).toContain(
    'README.md: missing anchor "docs/review.md#original-heading"',
  );
  expect(result.stderr).toContain('README.md: missing anchor "runner.mjs#L2"');
});
