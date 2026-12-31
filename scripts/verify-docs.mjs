import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { posix as path } from "node:path";
import { decodeHTML } from "entities";
import GithubSlugger from "github-slugger";
import { marked, Parser } from "marked";

function scanMarkdown(text) {
  const links = new Set();
  const anchors = new Set();
  const slugger = new GithubSlugger();
  const parser = new Parser();
  parser.textRenderer.html = () => "";
  marked.walkTokens(marked.lexer(text), (token) => {
    if (token.type === "link" || token.type === "image") links.add(token.href);
    if (token.type === "heading") {
      const heading = parser.parseInline(token.tokens, parser.textRenderer);
      anchors.add(slugger.slug(decodeHTML(heading)));
    }
    if (token.type === "html") {
      for (const [, double, single] of token.raw.matchAll(
        /<a\s+[^>]*?\b(?:name|id)\s*=\s*(?:"([^"]+)"|'([^']+)')/gi,
      )) {
        anchors.add(decodeHTML(double ?? single));
      }
    }
  });
  return { links, anchors };
}

function readTarget(source, href) {
  const url = decodeHTML(href);
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(url)) return;
  const [location, fragment = ""] = url.split(/#(.*)/s, 2);
  const relative = decodeURIComponent(location.split("?", 1)[0]);
  const target = relative.startsWith("/")
    ? path.normalize(relative).slice(1)
    : relative
      ? path.join(path.dirname(source), relative)
      : source;
  return {
    target: target.replace(/\/$/, "") || ".",
    anchor: decodeURIComponent(fragment),
  };
}

function hasLineAnchor(file, anchor) {
  const range = /^L([1-9]\d*)(?:-L([1-9]\d*))?$/.exec(anchor);
  if (!range) return false;
  const text = readFileSync(file, "utf8");
  const lineCount = text ? text.replace(/\r?\n$/, "").split(/\r?\n/).length : 0;
  const start = Number(range[1]);
  const end = Number(range[2] ?? range[1]);
  return start <= end && end <= lineCount;
}

function verifyDocs() {
  const paths = new Set(["."]);
  const markdown = new Map();
  const files = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  for (const file of files.split("\0").filter(Boolean)) {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) continue;
    paths.add(file);
    for (
      let dir = path.dirname(file);
      !paths.has(dir);
      dir = path.dirname(dir)
    ) {
      paths.add(dir);
    }
    if (stat.isFile() && file.endsWith(".md") && !file.startsWith(".agents/")) {
      markdown.set(file, scanMarkdown(readFileSync(file, "utf8")));
    }
  }

  for (const [source, { links }] of markdown) {
    for (const href of links) {
      let problem;
      try {
        const link = readTarget(source, href);
        if (!link) continue;
        const { target, anchor } = link;
        if (!paths.has(target)) problem = "missing path";
        else if (anchor) {
          const hasAnchor =
            lstatSync(target).isFile() &&
            (target.endsWith(".md")
              ? (
                  markdown.get(target) ??
                  scanMarkdown(readFileSync(target, "utf8"))
                ).anchors.has(anchor)
              : hasLineAnchor(target, anchor));
          if (!hasAnchor) problem = "missing anchor";
        }
      } catch (error) {
        if (!(error instanceof URIError)) throw error;
        problem = "invalid URL encoding";
      }
      if (problem) {
        console.error(`${source}: ${problem} ${JSON.stringify(href)}`);
        process.exitCode = 1;
      }
    }
  }
  if (!process.exitCode)
    console.log(`Checked links in ${markdown.size} Markdown files.`);
}

verifyDocs();
