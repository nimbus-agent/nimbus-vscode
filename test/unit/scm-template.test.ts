import { describe, expect, test } from "vitest";

import {
  findTemplate,
  PR_TEMPLATE_MAX_CHARS,
  PR_TEMPLATE_PATHS,
  type TemplateFs,
} from "../../src/scm/template.js";

const ROOT = "/work/repo";
const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

function fakeFs(
  files: Record<string, string | "dir">,
  links: Record<string, string> = {},
): TemplateFs & { reads: Array<[string, number]> } {
  const reads: Array<[string, number]> = [];
  return {
    reads,
    realpath: async (p) => {
      const n = p.replaceAll("\\", "/");
      if (n === ROOT) return ROOT;
      if (n in links) return links[n];
      return n in files ? n : undefined;
    },
    readRegularFile: async (p, maxBytes) => {
      const n = p.replaceAll("\\", "/");
      reads.push([n, maxBytes]);
      const f = files[n];
      if (f === undefined) return undefined;
      if (f === "dir") return "not-file";
      return enc(f).slice(0, maxBytes);
    },
  };
}

describe("findTemplate", () => {
  test("the spec's seven paths, in order", () => {
    expect(PR_TEMPLATE_PATHS).toEqual([
      ".github/pull_request_template.md",
      ".github/PULL_REQUEST_TEMPLATE.md",
      "docs/pull_request_template.md",
      "docs/PULL_REQUEST_TEMPLATE.md",
      "pull_request_template.md",
      "PULL_REQUEST_TEMPLATE.md",
      ".gitlab/merge_request_templates/Default.md",
    ]);
  });

  test("picks the first that exists, reading at most 32 KiB", async () => {
    const fs = fakeFs({
      [`${ROOT}/docs/pull_request_template.md`]: "## Docs one",
      [`${ROOT}/pull_request_template.md`]: "## Root one",
    });
    expect(await findTemplate(fs, ROOT)).toEqual({
      path: "docs/pull_request_template.md",
      text: "## Docs one",
      clamped: false,
    });
    expect(fs.reads.every(([, max]) => max === 32 * 1024)).toBe(true);
  });

  test("a directory of that name is skipped, and the next is tried", async () => {
    const fs = fakeFs({
      [`${ROOT}/.github/pull_request_template.md`]: "dir",
      [`${ROOT}/.github/PULL_REQUEST_TEMPLATE.md`]: "## Upper",
    });
    expect((await findTemplate(fs, ROOT))?.path).toBe(".github/PULL_REQUEST_TEMPLATE.md");
  });

  test("a symlink leading outside the repository is never read", async () => {
    const fs = fakeFs(
      { "/home/me/.ssh/id_rsa": "PRIVATE KEY" },
      { [`${ROOT}/.github/pull_request_template.md`]: "/home/me/.ssh/id_rsa" },
    );
    expect(await findTemplate(fs, ROOT)).toBeUndefined();
    expect(fs.reads).toEqual([]);
  });

  test("a symlink to a secret file inside the repository is never read", async () => {
    const fs = fakeFs(
      { [`${ROOT}/.env`]: "TOKEN=1" },
      { [`${ROOT}/.github/pull_request_template.md`]: `${ROOT}/.env` },
    );
    expect(await findTemplate(fs, ROOT)).toBeUndefined();
    expect(fs.reads).toEqual([]);
  });

  test("a symlink retargeted between the check and the read is never trusted", async () => {
    const tpl = `${ROOT}/.github/pull_request_template.md`;
    let calls = 0;
    const reads: string[] = [];
    const fs: TemplateFs = {
      realpath: async (p) => {
        const n = p.replaceAll("\\", "/");
        if (n === ROOT) return ROOT;
        if (n !== tpl) return undefined;
        calls += 1;
        return calls === 1 ? tpl : "/home/me/.ssh/id_rsa";
      },
      readRegularFile: async (p) => {
        reads.push(p.replaceAll("\\", "/"));
        return enc("## from somewhere");
      },
    };
    expect(await findTemplate(fs, ROOT)).toBeUndefined();
    expect(reads).not.toContain("/home/me/.ssh/id_rsa");
  });

  test("a file with a NUL byte is skipped", async () => {
    const fs = fakeFs({ [`${ROOT}/.github/pull_request_template.md`]: "## a\0b" });
    expect(await findTemplate(fs, ROOT)).toBeUndefined();
  });

  test("a long template is clamped at a line boundary and flagged", async () => {
    const line = `${"x".repeat(99)}\n`;
    const fs = fakeFs({ [`${ROOT}/.github/pull_request_template.md`]: line.repeat(90) });
    const t = await findTemplate(fs, ROOT);
    expect(t?.clamped).toBe(true);
    expect(t?.text.length).toBeLessThanOrEqual(PR_TEMPLATE_MAX_CHARS);
    expect(t?.text.endsWith("x")).toBe(true);
    expect(t?.text.split("\n").every((l) => l.length === 99)).toBe(true);
  });

  test("no template → undefined", async () => {
    expect(await findTemplate(fakeFs({}), ROOT)).toBeUndefined();
  });
});
