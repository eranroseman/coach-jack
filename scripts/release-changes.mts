import { execFileSync, spawnSync, type StdioOptions } from "node:child_process";

export const coachPromptPath = "prompts/coach-system.md";
const rootDocs = new Set([
  "AGENTS.md",
  "CONTRIBUTING.md",
  "GLOSSARY.md",
  "README.md",
]);

export function classifyRelease(paths: readonly string[]) {
  let promptChanged = false;
  for (const path of paths) {
    if (path === coachPromptPath) promptChanged = true;
    else if (
      !rootDocs.has(path) &&
      !(path.startsWith("docs/") && path.endsWith(".md"))
    )
      return "app";
  }
  return promptChanged ? "prompt" : "none";
}

const gitOptions = () => ({
  encoding: "utf8" as const,
  env: { PATH: process.env.PATH, HOME: process.env.HOME },
  stdio: ["ignore", "pipe", "pipe"] satisfies StdioOptions,
});

export function changedPaths(from: string, to: string) {
  return execFileSync(
    "git",
    ["diff", "--no-renames", "--name-only", "-z", from, to, "--"],
    gitOptions(),
  )
    .split("\0")
    .filter(Boolean);
}

export function assertReleaseCurrent(candidate: string) {
  const options = gitOptions();
  execFileSync(
    "git",
    [
      "-c",
      "credential.helper=",
      "-c",
      "credential.helper=!gh auth git-credential",
      "fetch",
      "--no-tags",
      "origin",
      "refs/heads/main",
    ],
    {
      ...options,
      env: {
        ...options.env,
        GH_TOKEN: process.env.GH_TOKEN,
        GIT_TERMINAL_PROMPT: "0",
      },
    },
  );
  const main = execFileSync("git", ["rev-parse", "FETCH_HEAD"], options).trim();
  if (candidate === main) return;
  const ancestry = spawnSync(
    "git",
    ["merge-base", "--is-ancestor", candidate, main],
    options,
  );
  if (ancestry.error) throw ancestry.error;
  if (
    ancestry.status !== 0 ||
    classifyRelease(changedPaths(candidate, main)) !== "none"
  ) {
    throw new Error("Release superseded");
  }
}

function classifyPush(before: string, head: string) {
  const base = spawnSync(
    "git",
    ["cat-file", "-e", `${before}^{commit}`],
    gitOptions(),
  );
  if (base.error) throw base.error;
  // A branch creation or rewrite can leave the previous revision unavailable.
  if (base.status !== 0) return "app";
  return classifyRelease(changedPaths(before, head));
}

if (import.meta.main) {
  try {
    const [action, first, second, ...rest] = process.argv.slice(2);
    const sha = /^[a-f0-9]{40}$/;
    if (
      action === "classify" &&
      sha.test(first) &&
      sha.test(second) &&
      !rest.length
    ) {
      console.log(classifyPush(first, second));
    } else if (action === "verify-current" && sha.test(first) && !second) {
      assertReleaseCurrent(first);
    } else
      throw new Error(
        "Expected classify <before> <head> or verify-current <candidate>",
      );
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
