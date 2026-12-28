import { readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { describe, expect, test } from "vitest";

// The documents are split into one page per subject, so most of what one says about
// another is a link. A renamed heading or a moved page breaks such a link silently.

const REPO_ROOT = join(__dirname, "..", "..");

// Release Please writes the changelog; its links are not ours to fix.
const SKIPPED = new Set(["CHANGELOG.md", "node_modules", "worktrees"]);

function markdownUnder(dir: string, deep: boolean): string[] {
  return readdirSync(join(REPO_ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    if (SKIPPED.has(entry.name)) return [];
    const path = posix.join(dir, entry.name);
    if (entry.isDirectory()) return deep ? markdownUnder(path, true) : [];
    return entry.name.endsWith(".md") ? [path] : [];
  });
}

const FILES = [
  ...markdownUnder(".", false),
  ...["docs", ".claude", ".github"].flatMap((dir) => markdownUnder(dir, true)),
];

const read = (path: string): string => readFileSync(join(REPO_ROOT, path), "utf8");

/**
 * The text without fenced code blocks: neither a link nor a heading inside one is real.
 *
 * A fence with text after it does not close a block, and a line of backticks with more
 * backticks after it is a code span, so it does not open one.
 */
function withoutFences(markdown: string): string {
  let open = "";
  return markdown
    .split(/\r?\n/)
    .map((line) => {
      const [, fence = "", rest = ""] = /^\s*(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
      if (open !== "") {
        if (fence.startsWith(open) && rest.trim() === "") open = "";
        return "";
      }
      if (fence === "" || (fence.startsWith("`") && rest.includes("`"))) return line;
      open = fence;
      return "";
    })
    .join("\n");
}

/** The anchors GitHub gives the headings of a page, a repeated one numbered `-1`, `-2`. */
function anchorsIn(markdown: string): Set<string> {
  const found = new Set<string>();
  const seen = new Map<string, number>();
  for (const match of withoutFences(markdown).matchAll(/^#{1,6} +(.+?)(?: +#+)? *$/gm)) {
    const slug = (match[1] ?? "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "")
      .replaceAll(" ", "-");
    const count = seen.get(slug) ?? 0;
    seen.set(slug, count + 1);
    found.add(count === 0 ? slug : `${slug}-${count}`);
  }
  return found;
}

/** Case-exact, so a link that only works on Windows or macOS fails there too. */
function exists(path: string): boolean {
  let dir = REPO_ROOT;
  for (const part of path.split("/").filter((p) => p !== "" && p !== ".")) {
    try {
      if (part !== ".." && !readdirSync(dir).includes(part)) return false;
    } catch {
      return false;
    }
    dir = join(dir, part);
  }
  return true;
}

/**
 * Relative link targets, of `[text](target)` and of the `[label]: target` line of a reference
 * link. A link written inside a code span is an example, not a link.
 */
function linksIn(markdown: string): string[] {
  const prose = withoutFences(markdown)
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.replace(/(`+)(?:(?!\1)[\s\S])+\1/g, ""))
    .join("\n\n");
  const inline = prose.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g);
  const reference = prose.matchAll(/^ {0,3}\[[^\]]+\]:\s*<?([^\s>]+)/gm);
  return [...inline, ...reference]
    .map((match) => match[1] ?? "")
    .filter((target) => !/^[a-z][a-z0-9+.-]*:/i.test(target));
}

const links = (path: string): string[] => linksIn(read(path));

function problem(from: string, target: string): string | undefined {
  const [file = "", anchor] = target.split("#", 2);
  const to = file === "" ? from : posix.join(posix.dirname(from), decodeURIComponent(file));
  if (to.startsWith("../")) return undefined; // GitHub's own pages, like ../../issues
  if (!exists(to)) return `${from}: ${target} names a file that is not there`;
  if (anchor !== undefined && to.endsWith(".md") && !anchorsIn(read(to)).has(anchor)) {
    return `${from}: ${target} names no heading of ${to}`;
  }
  return undefined;
}

describe("links between the Markdown documents", () => {
  test("the walk reaches the documents and finds their links", () => {
    expect(FILES).toContain("README.md");
    expect(FILES).toContain("docs/architecture.md");
    expect(FILES).toContain("docs/architecture/asking.md");
    expect(links("docs/architecture.md").length).toBeGreaterThan(20);
  });

  test("a link counts outside a fenced block, in both ways to write one", () => {
    const sample = [
      "```text",
      "[in a block](./a.md)",
      "```not-a-close",
      "```",
      "```code``` and [inline](./b.md)",
      "",
      "[label]: <./c.md>",
    ];
    expect(linksIn(sample.join("\n"))).toEqual(["./b.md", "./c.md"]);
  });

  test("a heading's anchor leaves out the marks that close it, and a repeated one is numbered", () => {
    const sample = ["## Setup", "## Setup ##", "### In C# #", "```", "# In a block", "```"];
    expect([...anchorsIn(sample.join("\n"))]).toEqual(["setup", "setup-1", "in-c"]);
  });

  test("every relative link names a file, and every anchor a heading", () => {
    const broken = FILES.flatMap((file) =>
      links(file).flatMap((target) => problem(file, target) ?? []),
    );
    expect(broken).toEqual([]);
  });
});
