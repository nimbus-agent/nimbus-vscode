import type { WhyPeek } from "@nimbus-dev/client";
import { beforeEach, describe, expect, test } from "vitest";

import {
  createPeekHover,
  type PeekHover,
  type PeekHoverDeps,
} from "../../src/briefs/peek-hover.js";
import { registerWhyPeekHover } from "../../src/briefs/real-hover.js";
import { silentLog } from "./helpers/fake-loggers.js";
import { Hover, languages, MarkdownString } from "./vscode-stub.js";

// real-hover.ts is thin vscode glue, but two things in it are load-bearing and
// neither is expressible in peek-hover.ts (which holds the logic and never sees
// a vscode type):
//
//   * the trust of each part — the "Why? →" `command:` link is inert without it,
//     and any other part with it would run commands other people wrote;
//   * the `undefined` short-circuit — returning a Hover wrapping "undefined"
//     would paint an empty tooltip over every line of every file.

const log = silentLog;

function document(fsPath: string) {
  return { uri: { fsPath, toString: () => `file://${fsPath}` } };
}

function drive(provide: PeekHover["provide"]) {
  registerWhyPeekHover({ hover: { provide }, log });
  const provider = languages.lastHoverProvider;
  if (provider === undefined) throw new Error("no hover provider was registered");
  return provider;
}

describe("registerWhyPeekHover", () => {
  beforeEach(() => {
    languages.lastHoverProvider = undefined;
    languages.lastHoverSelector = undefined;
  });

  // An untitled buffer has no path to blame, and a virtual document — our own
  // read-only brief tabs included — is in no repo. Registering against every
  // scheme would run a blame lookup over both.
  test("registers for file-scheme documents only", () => {
    drive(async () => undefined);
    expect(languages.lastHoverSelector).toEqual({ scheme: "file" });
  });

  const WHY_LINK = "[Why? →](command:nimbus.brief.why)";
  const ONLY_WHY = { enabledCommands: ["nimbus.brief.why"] };

  test("only the link part is trusted, and only for the Why command", async () => {
    const provider = drive(async () => ({ facts: "**why**", link: WHY_LINK }));
    const hover = (await provider.provideHover(
      document("/repo/src/a.ts"),
      { line: 41 },
      undefined,
    )) as Hover;

    expect(hover).toBeInstanceOf(Hover);
    const parts = hover.contents as MarkdownString[];
    expect(parts.map((p) => p.value)).toEqual(["**why**", WHY_LINK]);
    expect(parts.map((p) => p.isTrusted)).toEqual([false, ONLY_WHY]);
    expect(parts.map((p) => p.supportHtml)).toEqual([false, false]);
  });

  test("the service line becomes a third, untrusted part", async () => {
    const provider = drive(async () => ({
      facts: "**why**",
      link: WHY_LINK,
      service: "Service: pay",
    }));
    const hover = (await provider.provideHover(
      document("/repo/src/a.ts"),
      { line: 1 },
      undefined,
    )) as Hover;
    const parts = hover.contents as MarkdownString[];
    expect(parts).toHaveLength(3);
    expect(parts[2]).toBeInstanceOf(MarkdownString);
    expect(parts[2]?.value).toBe("Service: pay");
    expect(parts[2]?.isTrusted).toBe(false);
    expect(parts[2]?.supportHtml).toBe(false);
  });

  test("no peek means no hover at all, not an empty one", async () => {
    const provider = drive(async () => undefined);
    expect(
      await provider.provideHover(document("/repo/src/a.ts"), { line: 0 }, undefined),
    ).toBeUndefined();
  });

  // Raw editor coordinates go through untouched: relativising the path and the
  // 0→1-based line conversion belong to the deps wired in activation/hovers.ts,
  // and doing either here as well would double-apply them.
  test("passes the editor's own path, line and token through unchanged", async () => {
    const seen: unknown[] = [];
    const token = { isCancellationRequested: false };
    const provider = drive(async (req) => {
      seen.push(req);
      return { facts: "x", link: "y" };
    });
    await provider.provideHover(document("/repo/src/a.ts"), { line: 41 }, token);
    expect(seen[0]).toEqual({
      target: { ref: "/repo/src/a.ts", line: 41 },
      docKey: "file:///repo/src/a.ts",
      token,
    });
  });

  /** The real controller and the real adapter, over one hostile reply. */
  async function partsFor(over: Partial<WhyPeek>, serviceLine?: string): Promise<MarkdownString[]> {
    const hover = createPeekHover({
      peek: async (): Promise<WhyPeek> => ({
        subject: { repoRoot: "/r", filePath: "src/a.ts", lineNo: 4 },
        author: "Robin Hale",
        authorEmail: null,
        commitSha: "abcdef1234",
        committedAt: 0,
        commitSubject: "fix: thing",
        pr: null,
        ticket: null,
        hasMore: false,
        ...over,
      }),
      relativise: (ref) => ref,
      enabled: () => true,
      ...(serviceLine === undefined ? {} : { serviceLine: () => serviceLine }),
      settle: async () => undefined,
      now: () => 0,
      log,
    } satisfies PeekHoverDeps);
    const provider = drive(hover.provide);
    const out = (await provider.provideHover(
      document("src/a.ts"),
      { line: 1 },
      { isCancellationRequested: false },
    )) as Hover;
    return out.contents as MarkdownString[];
  }

  const OWN_LINK = `[Why? →](command:nimbus.brief.why?${encodeURIComponent(
    JSON.stringify([{ ref: "src/a.ts", line: 1 }]),
  )})`;

  test("a commit's author and subject can add no link, image or HTML", async () => {
    const hostile =
      "[Details](command:workbench.action.terminal.sendSequence?%5B%5D) " +
      "![i](https://evil.test/p.png) <img src=x>\n`x`";
    const [facts, link, ...rest] = await partsFor({ author: hostile, commitSubject: hostile });
    expect(rest).toEqual([]);
    expect(link?.value).toBe(OWN_LINK);
    expect(link?.isTrusted).toEqual(ONLY_WHY);
    expect(facts?.isTrusted).toBe(false);
    expect(facts?.supportHtml).toBe(false);
    expect(facts?.value).toContain("\\[Details\\]");
    expect(facts?.value).not.toMatch(/(?<!\\)\]\(/);
    expect(facts?.value).not.toMatch(/(?<!\\)!\[/);
    expect(facts?.value).not.toMatch(/(?<!\\)<img/);
  });

  test("a PR or ticket address that is not http(s) leaves the label as plain text", async () => {
    for (const url of ["command:nimbus.evil", "javascript:alert(1)"]) {
      const [facts, link] = await partsFor({
        author: null,
        commitSha: null,
        committedAt: null,
        commitSubject: null,
        pr: { number: 7, title: "t", url },
        ticket: { key: "NIM-1", title: "t", url },
      });
      expect(facts?.value).toBe("PR \\#7 · NIM-1");
      expect(link?.value).toBe(OWN_LINK);
    }
  });

  test("a hostile service line never becomes a trusted command link", async () => {
    const [facts, link, service] = await partsFor({}, "Service: [x](command:nimbus.evil)");
    expect(facts?.isTrusted).toBe(false);
    expect(link?.value).toBe(OWN_LINK);
    expect(service?.isTrusted).toBe(false);
    // `\\](command:` is escaped text, not a link; an unescaped `](command:` would be.
    expect(service?.value).not.toMatch(/(?<!\\)\]\(command:/);
    expect(service?.value).toContain("\\[x\\]");
  });
});
