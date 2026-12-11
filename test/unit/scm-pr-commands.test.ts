import { describe, expect, test } from "vitest";

import type { BranchState } from "../../src/branch/state.js";
import type { EgressMeta } from "../../src/egress/preflight.js";
import type { Logger } from "../../src/logging.js";
import {
  type ChangedFile,
  type GitApiLike,
  type GitRepositoryLike,
  GitVerbMissing,
  type RemoteLike,
} from "../../src/scm/git-types.js";
import { createPrCommands, type PrCommandDeps } from "../../src/scm/pr-commands.js";
import type { TemplateFs } from "../../src/scm/template.js";
import type { WindowApi } from "../../src/vscode-shim.js";

// A right-to-left override, written as a code point so no bidi character sits in the source.
const RLO = String.fromCodePoint(0x202e);

const ROOT = "/w/repo";
const log: Logger = {
  error: () => undefined,
  warn: () => undefined,
  info: () => undefined,
  debug: () => undefined,
};

interface RepoOpts {
  branch?: string | undefined;
  upstream?: { remote: string; name: string } | undefined;
  headCommit?: string;
  remotes?: RemoteLike[];
  remoteBranches?: Record<string, string[]>;
  local?: string[];
  mergeBase?: string | undefined;
  files?: ChangedFile[];
  diffs?: Record<string, string>;
  log?: { hash: string; message: string }[];
  unstaged?: string[];
  staged?: string[];
  missing?: string;
}

function repoWith(o: RepoOpts = {}) {
  const calls: string[] = [];
  const has = (k: string) => k in o;
  const verb = <T>(name: string, value: T): T => {
    calls.push(name);
    if (o.missing === name) throw new GitVerbMissing(name);
    return value;
  };
  const files = o.files ?? [{ path: "src/a.ts", status: "5" }];
  const diffs = o.diffs ?? { "src/a.ts": "@@ -1 +1 @@\n+const a = 2;\n" };
  const repo: GitRepositoryLike = {
    rootPath: ROOT,
    changedFiles: async () => [],
    changedPathsNow: () => o.unstaged ?? [],
    stagedPathsNow: () => o.staged ?? [],
    fileDiff: async () => "",
    untrackedPaths: () => [],
    log: async () => [],
    inputBox: { value: "" },
    branch: () => (has("branch") ? o.branch : "feat/x"),
    remotes: () => o.remotes ?? [{ name: "origin", fetchUrl: "https://github.com/o/r.git" }],
    upstreamRemote: () => (has("upstream") ? o.upstream?.remote : "origin"),
    upstream: () => (has("upstream") ? o.upstream : { remote: "origin", name: "feat/x" }),
    headCommit: () => o.headCommit ?? "head",
    remoteBranches: async (r) =>
      verb("remoteBranches", (o.remoteBranches ?? { origin: ["main", "feat/x"] })[r] ?? []),
    localBranches: async () => verb("localBranches", o.local ?? ["feat/x", "main"]),
    mergeBase: async () => verb("mergeBase", has("mergeBase") ? o.mergeBase : "mb"),
    rangeFiles: async () => verb("rangeFiles", files),
    rangeFileDiff: async (_mb, p) => verb("rangeFileDiff", diffs[p] ?? ""),
    rangeLog: async (mb, max) => {
      calls.push(`rangeLog:${mb}:${max}`);
      return (
        o.log ?? [
          { hash: "c3", message: "feat(x): three" },
          { hash: "c2", message: "fix: two" },
          { hash: "c1", message: "feat: one" },
        ]
      );
    },
    onDidChange: () => ({ dispose: () => undefined }),
  };
  return { repo, calls };
}

interface HarnessOpts {
  repo?: GitRepositoryLike;
  repos?: GitRepositoryLike[];
  connected?: boolean;
  reply?: string;
  state?: BranchState;
  template?: string | undefined;
  answers?: (string | undefined)[];
  pick?: string;
  edit?: string;
  openOk?: boolean;
  /** The editor could not open the draft buffer. */
  noBuffer?: boolean;
  activeFile?: string;
  skipSecrets?: boolean;
  /** Runs while the model request is in flight. */
  onSend?: () => void;
}

function harness(o: HarnessOpts = {}) {
  const repos = o.repos ?? [o.repo ?? repoWith().repo];
  const sent: Array<{ prompt: string; meta: EgressMeta }> = [];
  const infos: Array<{ msg: string; items: string[] }> = [];
  const warns: string[] = [];
  const errors: string[] = [];
  const picks: Array<readonly { label: string }[]> = [];
  const opened: Array<{ fileName: string; content: string }> = [];
  const copied: string[] = [];
  const externals: string[] = [];
  const answers = [...(o.answers ?? [])];
  let buffer = "";
  const api: GitApiLike = {
    repositories: () => repos,
    onDidOpenRepository: () => ({ dispose: () => undefined }),
  };
  const templateFs: TemplateFs = {
    realpath: async (p) => p.replaceAll("\\", "/"),
    readRegularFile: async (p) => {
      if (o.template === undefined && "template" in o) return undefined;
      return p.replaceAll("\\", "/").endsWith(".github/pull_request_template.md")
        ? new TextEncoder().encode(o.template ?? "## Summary\n\n- [ ] tests")
        : undefined;
    },
  };
  const window = {
    showInformationMessage: async (msg: string, _o: unknown, ...items: string[]) => {
      infos.push({ msg, items });
      return answers.shift();
    },
    showWarningMessage: async (msg: string) => {
      warns.push(msg);
      return undefined;
    },
    showErrorMessage: async (msg: string) => {
      errors.push(msg);
      return undefined;
    },
    showQuickPick: async (items: readonly { label: string }[]) => {
      picks.push(items);
      return o.pick === undefined ? items[0] : items.find((i) => i.label === o.pick);
    },
  } as unknown as WindowApi;
  const deps: PrCommandDeps = {
    git: async () => api,
    invoke: () =>
      o.connected === false
        ? undefined
        : async (prompt, _opts, meta) => {
            sent.push({ prompt, meta });
            o.onSend?.();
            return { reply: o.reply ?? "Add a thing\n\nIt adds a thing." };
          },
    agent: () => "",
    skipSecretFiles: () => o.skipSecrets ?? true,
    forgeHosts: () => ({}),
    branchState: () => o.state ?? { kind: "idle", reason: { kind: "no-repo" }, checkedAt: 0 },
    templateFs,
    activeFile: () => o.activeFile ?? `${ROOT}/src/a.ts`,
    openUntitled: async (opts) => {
      opened.push(opts);
      if (o.noBuffer) return undefined;
      buffer = opts.content;
      if (o.edit !== undefined) buffer = o.edit;
      return () => buffer;
    },
    copy: async (t) => {
      copied.push(t);
    },
    openExternal: async (u) => {
      externals.push(u);
      return o.openOk ?? true;
    },
    window,
    log,
  };
  return {
    run: (arg?: unknown) => createPrCommands(deps).draftPrDescription(arg),
    sent,
    infos,
    warns,
    errors,
    picks,
    opened,
    copied,
    externals,
  };
}

const readyState = (
  pr: Partial<{ number: number; state: string; url: string | null }>,
  over: Partial<{ repoRoot: string; branch: string }> = {},
): BranchState => ({
  kind: "ready",
  repoRoot: over.repoRoot ?? ROOT,
  branch: over.branch ?? "feat/x",
  forge: { service: "github", repo: "o/r", host: "github.com" },
  pr: {
    id: "pr1",
    service: "github",
    type: "pr",
    title: "PR",
    url: "url" in pr ? (pr.url ?? null) : "https://github.com/o/r/pull/7",
    modified_at: 0,
    ...(pr.number === undefined ? {} : { number: pr.number }),
    ...(pr.state === undefined ? {} : { state: pr.state }),
  },
  prDraft: undefined,
  run: undefined,
  reviews: undefined,
  error: undefined,
  checkedAt: 0,
});

describe("Draft Pull Request Description — happy path", () => {
  test("drafts into a buffer, under its own meta, with commits and template as inputs", async () => {
    const h = harness();
    await h.run();
    expect(h.opened).toEqual([
      { fileName: "Pull request description.md", content: "Add a thing\n\nIt adds a thing." },
    ]);
    const meta = h.sent[0]?.meta;
    expect(meta?.action).toBe("Draft PR Description");
    expect(meta?.files).toEqual([{ name: "src/a.ts", note: "branch vs origin/main" }]);
    expect(meta?.inputs).toEqual([
      "3 commit messages (origin/main..feat/x)",
      "pull-request template (.github/pull_request_template.md)",
    ]);
    expect(h.sent[0]?.prompt).toContain("## Summary");
    expect(h.sent[0]?.prompt).toContain("feat(x): three");
  });

  test("an scm/title argument's repository beats the active file's", async () => {
    const a = repoWith().repo;
    const bRepo = repoWith();
    const b = { ...bRepo.repo, rootPath: "/w/other" };
    const h = harness({ repos: [a, b], activeFile: `${ROOT}/src/a.ts` });
    await h.run({ rootUri: { fsPath: "/w/other" } });
    expect(bRepo.calls).toContain("mergeBase");
  });
});

describe("choosing the base", () => {
  test("one candidate → no Quick Pick", async () => {
    const h = harness();
    await h.run();
    expect(h.picks).toEqual([]);
  });

  test("several → the pre-selected one first; Escape sends nothing", async () => {
    const { repo } = repoWith({
      remotes: [
        { name: "origin", fetchUrl: "https://github.com/me/r.git" },
        { name: "upstream", fetchUrl: "https://github.com/up/r.git" },
      ],
      remoteBranches: { origin: ["dev", "main", "feat/x"], upstream: ["main"] },
    });
    const h = harness({ repo, pick: "nope" });
    await h.run();
    expect(h.picks[0]?.[0]?.label).toBe("upstream/main");
    expect(h.sent).toEqual([]);
  });
});

describe("review fixes", () => {
  test("skipped files are reported outside the preview too, as the other SCM commands do", async () => {
    const h = harness({
      repo: repoWith({
        files: [
          { path: "src/a.ts", status: "5" },
          { path: ".env", status: "5" },
        ],
      }).repo,
    });
    await h.run();
    expect(h.sent).toHaveLength(1);
    expect(h.warns).toContain("Nimbus: skipped 1 possible secret file(s): .env.");
  });

  test("a browser that would not open leaves the whole draft on the clipboard", async () => {
    const h = harness({ answers: ["Copy and open on GitHub"], openOk: false });
    await h.run();
    expect(h.copied.at(-1)).toBe("Add a thing\n\nIt adds a thing.");
  });

  test("HEAD moving while the diff is collected stops before anything is sent", async () => {
    const { repo } = repoWith();
    let n = 0;
    repo.headCommit = () => (n++ === 0 ? "head" : "other");
    const h = harness({ repo });
    await h.run();
    expect(h.sent).toEqual([]);
    expect(h.errors).toEqual([
      "Nimbus: the branch changed while drafting — run the command again.",
    ]);
  });

  test("a checkout during the model request does not retarget the hand-off", async () => {
    const { repo } = repoWith({
      remoteBranches: { origin: ["main", "feat/x", "other"] },
    });
    const h = harness({
      repo,
      answers: ["Copy and open on GitHub"],
      onSend: () => {
        repo.upstream = () => ({ remote: "origin", name: "other" });
      },
    });
    await h.run();
    expect(h.externals[0]).toContain("main...feat/x?");
  });

  test("every GitLab link says to check the target project, not only a fork's", async () => {
    const h = harness({
      repo: repoWith({ remotes: [{ name: "origin", fetchUrl: "https://gitlab.com/me/r.git" }] })
        .repo,
    });
    await h.run();
    expect(h.infos.at(-1)?.msg).toContain("check the target project");
  });
});

describe("local fallback", () => {
  test("when the only pushed branch is the upstream, local branches are offered", async () => {
    const h = harness({
      repo: repoWith({ remoteBranches: { origin: ["feat/x"] }, local: ["feat/x", "main"] }).repo,
    });
    await h.run();
    expect(h.sent[0]?.meta.files).toEqual([{ name: "src/a.ts", note: "branch vs main" }]);
  });
});

describe("refusals", () => {
  test("disconnected → error before any git read", async () => {
    const r = repoWith();
    const h = harness({ repo: r.repo, connected: false });
    await h.run();
    expect(h.errors).toEqual(["Nimbus: not connected to Gateway."]);
    expect(r.calls).toEqual([]);
  });

  test("a missing git verb names the need for a newer Git extension", async () => {
    const h = harness({ repo: repoWith({ missing: "mergeBase" }).repo });
    await h.run();
    expect(h.errors).toEqual(["Nimbus: this needs a newer VS Code Git extension."]);
  });

  const cases: Array<[string, RepoOpts, string]> = [
    [
      "detached HEAD",
      { branch: undefined },
      "Nimbus: check out a branch to draft its pull request.",
    ],
    [
      "no candidates",
      { remoteBranches: { origin: [] }, local: ["feat/x"], upstream: undefined },
      "Nimbus: no branch to compare against.",
    ],
    [
      "no merge base",
      { mergeBase: undefined },
      "Nimbus: feat/x shares no history with origin/main.",
    ],
    [
      "no commits ahead",
      { mergeBase: "head", headCommit: "head" },
      "Nimbus: feat/x has no commits ahead of origin/main.",
    ],
    [
      "commits but no file changes",
      { files: [] },
      "Nimbus: feat/x changes no files relative to origin/main.",
    ],
  ];
  for (const [name, opts, message] of cases) {
    test(name, async () => {
      const h = harness({ repo: repoWith(opts).repo });
      await h.run();
      expect([...h.errors, ...h.infos.map((i) => i.msg)]).toContain(message);
      expect(h.sent).toEqual([]);
    });
  }

  test("every range file excluded → the shared cascade, nothing sent", async () => {
    const h = harness({
      repo: repoWith({ files: [{ path: ".env", status: "5" }], diffs: { ".env": "+K=1" } }).repo,
    });
    await h.run();
    expect(h.errors).toEqual([
      "Nimbus: nothing to describe — one or more changed files were skipped as possibly secret-bearing.",
    ]);
    expect(h.sent).toEqual([]);
  });
});

describe("what is sent", () => {
  test("a host that ignored the range: no commits sent, the note shown", async () => {
    const h = harness({
      repo: repoWith({
        log: [
          { hash: "c1", message: "feat: mine" },
          { hash: "mb", message: "main's" },
        ],
      }).repo,
    });
    await h.run();
    const meta = h.sent[0]?.meta;
    expect(meta?.inputs).toEqual(["pull-request template (.github/pull_request_template.md)"]);
    expect(meta?.omissions).toContain("Commit messages unavailable with this Git extension.");
    expect(h.sent[0]?.prompt).not.toContain("main's");
  });

  test("git's own range is asked for, one over the cap", async () => {
    const r = repoWith();
    await harness({ repo: r.repo }).run();
    expect(r.calls).toContain("rangeLog:mb:51");
  });

  test("a secret renamed to an innocent name is skipped and named", async () => {
    const h = harness({
      repo: repoWith({
        files: [
          { path: "src/a.ts", status: "5" },
          { path: "config.txt", status: "3", originalPath: ".env" },
        ],
        diffs: { "src/a.ts": "@@ -1 +1 @@\n+a\n", "config.txt": "@@ -0,0 +1 @@\n+TOKEN=1" },
      }).repo,
    });
    await h.run();
    expect(h.sent[0]?.prompt).not.toContain("TOKEN=1");
    expect(h.sent[0]?.meta.omissions.join(" ")).toContain("possible secret");
  });

  test("staged-only and unstaged-only changes each add the uncommitted note, in the preview and the result", async () => {
    for (const opts of [{ staged: ["a"] }, { unstaged: ["a"] }]) {
      const h = harness({ repo: repoWith(opts).repo });
      await h.run();
      expect(h.sent[0]?.meta.omissions).toContain("Uncommitted changes not included.");
      expect(h.infos.at(-1)?.msg).toContain("Uncommitted changes not included.");
    }
  });

  test("a clamped template adds its note", async () => {
    const h = harness({ template: `${"x".repeat(99)}\n`.repeat(90) });
    await h.run();
    expect(h.sent[0]?.meta.omissions).toContain(
      "Pull-request template clamped to 8,000 characters.",
    );
  });

  test("branch and base reach the preview only header-safe", async () => {
    const h = harness({
      repo: repoWith({
        branch: `feat/${RLO}x`,
        upstream: { remote: "origin", name: `feat/${RLO}x` },
      }).repo,
    });
    await h.run();
    expect(JSON.stringify(h.sent[0]?.meta)).not.toContain(RLO);
  });
});

describe("the hand-off, with the buffer edited before the click", () => {
  const edit = "New title\n\nNew body";

  test("an open PR: copy title and body, open the PR", async () => {
    const h = harness({
      state: readyState({ number: 7, state: "open" }),
      answers: ["Copy and open pull request #7"],
      edit,
    });
    await h.run();
    expect(h.infos.at(-1)?.items).toEqual(["Copy and open pull request #7"]);
    expect(h.copied).toEqual(["New title\n\nNew body"]);
    expect(h.externals).toEqual(["https://github.com/o/r/pull/7"]);
  });

  test("an open PR with no number", async () => {
    const h = harness({ state: readyState({ state: "OPEN" }) });
    await h.run();
    expect(h.infos.at(-1)?.items).toEqual(["Copy and open the pull request"]);
  });

  test("a merged PR, a PR for another branch, or one with an unsafe URL is ignored", async () => {
    for (const state of [
      readyState({ number: 7, state: "MERGED" }),
      readyState({ number: 7 }, { branch: "other" }),
      readyState({ number: 7, url: "javascript:alert(1)" }),
    ]) {
      const h = harness({ state });
      await h.run();
      expect(h.infos.at(-1)?.items).toEqual(["Copy and open on GitHub"]);
    }
  });

  test("same-repository GitHub: the URL carries the edited title, the clipboard the body", async () => {
    const h = harness({ answers: ["Copy and open on GitHub"], edit });
    await h.run();
    expect(h.copied).toEqual(["New body"]);
    expect(h.externals).toEqual([
      "https://github.com/o/r/compare/main...feat/x?expand=1&title=New+title",
    ]);
  });

  test("the head is the upstream branch's name, not the local one", async () => {
    const h = harness({
      repo: repoWith({
        upstream: { remote: "origin", name: "feat-remote" },
        remoteBranches: { origin: ["main", "feat-remote"] },
      }).repo,
      answers: ["Copy and open on GitHub"],
    });
    await h.run();
    expect(h.externals[0]).toContain("main...feat-remote?");
  });

  test("a fork: the URL is on the base repository", async () => {
    const { repo } = repoWith({
      remotes: [
        { name: "origin", fetchUrl: "https://github.com/me/r.git" },
        { name: "upstream", fetchUrl: "https://github.com/up/r.git" },
      ],
      remoteBranches: { origin: ["feat/x"], upstream: ["main"] },
    });
    const h = harness({ repo, answers: ["Copy and open on GitHub"] });
    await h.run();
    expect(h.externals[0]).toBe(
      "https://github.com/up/r/compare/main...me:r:feat/x?expand=1&title=Add+a+thing",
    );
  });

  test("a GitLab fork tells the user to check the target project", async () => {
    const { repo } = repoWith({
      remotes: [
        { name: "origin", fetchUrl: "https://gitlab.com/me/r.git" },
        { name: "upstream", fetchUrl: "https://gitlab.com/up/r.git" },
      ],
      remoteBranches: { origin: ["feat/x"], upstream: ["main"] },
    });
    const h = harness({ repo });
    await h.run();
    expect(h.infos.at(-1)?.msg).toContain("check the target project");
  });

  test("not pushed: Copy only, and say to push", async () => {
    const h = harness({ repo: repoWith({ upstream: undefined }).repo, answers: ["Copy"], edit });
    await h.run();
    expect(h.infos.at(-1)?.items).toEqual(["Copy"]);
    expect(h.infos.at(-1)?.msg).toContain("Push the branch first — the forge doesn't know it yet.");
    expect(h.copied).toEqual(["New title\n\nNew body"]);
    expect(h.externals).toEqual([]);
  });

  test("a local base: Copy only", async () => {
    const h = harness({
      repo: repoWith({ remoteBranches: { origin: [] }, local: ["main", "feat/x"] }).repo,
    });
    await h.run();
    expect(h.infos.at(-1)?.items).toEqual(["Copy"]);
  });

  test("Bitbucket same repository copies title and body", async () => {
    const h = harness({
      repo: repoWith({ remotes: [{ name: "origin", fetchUrl: "https://bitbucket.org/w/r.git" }] })
        .repo,
      answers: ["Copy and open on Bitbucket"],
      edit,
    });
    await h.run();
    expect(h.copied).toEqual(["New title\n\nNew body"]);
  });

  test("a title-only buffer copies the title, never an empty string", async () => {
    const h = harness({ answers: ["Copy and open on GitHub"], edit: "Just a title" });
    await h.run();
    expect(h.copied).toEqual(["Just a title"]);
  });

  test("an emptied buffer copies and opens nothing", async () => {
    const h = harness({ answers: ["Copy and open on GitHub"], edit: "   " });
    await h.run();
    expect(h.copied).toEqual([]);
    expect(h.externals).toEqual([]);
    expect(h.warns).toContain("Nimbus: the draft is empty.");
  });

  test("a browser that would not open is reported", async () => {
    const h = harness({ answers: ["Copy and open on GitHub"], openOk: false });
    await h.run();
    expect(h.warns.join(" ")).toContain("on the clipboard");
  });
});

describe("odd inputs", () => {
  test("an scm argument whose rootUri is not an object falls back to the active file", async () => {
    const r = repoWith();
    const h = harness({ repo: r.repo });
    await h.run({ rootUri: "file:///w/other" });
    expect(r.calls).toContain("mergeBase");
    expect(h.sent).toHaveLength(1);
  });

  test("an scm argument whose rootUri has no string fsPath falls back to the active file", async () => {
    const r = repoWith();
    const h = harness({ repo: r.repo });
    await h.run({ rootUri: { fsPath: 7 } });
    expect(r.calls).toContain("mergeBase");
    expect(h.sent).toHaveLength(1);
  });

  test("no repository: nothing is sent and nothing is opened", async () => {
    const h = harness({ repos: [] });
    await h.run();
    expect(h.sent).toEqual([]);
    expect(h.opened).toEqual([]);
  });

  test("an upstream remote with no fetch URL: Copy only, with no push-first note", async () => {
    const h = harness({
      repo: repoWith({ upstream: { remote: "gone", name: "feat/x" } }).repo,
    });
    await h.run();
    expect(h.infos.at(-1)?.items).toEqual(["Copy"]);
    expect(h.infos.at(-1)?.msg).not.toContain("Push the branch first");
  });

  test("a Bitbucket fork has no link, so only Copy is offered", async () => {
    const { repo } = repoWith({
      remotes: [
        { name: "origin", fetchUrl: "https://bitbucket.org/me/r.git" },
        { name: "upstream", fetchUrl: "https://bitbucket.org/up/r.git" },
      ],
      remoteBranches: { origin: ["feat/x"], upstream: ["main"] },
    });
    const h = harness({ repo });
    await h.run();
    expect(h.infos.at(-1)?.items).toEqual(["Copy"]);
  });

  test("a reply the splitter finds unusable is opened as written", async () => {
    const h = harness({ reply: "Title:" });
    await h.run();
    expect(h.opened[0]?.content).toBe("Title:");
  });

  test("a buffer the editor could not open ends the command before any offer", async () => {
    const h = harness({ noBuffer: true });
    await h.run();
    expect(h.opened).toHaveLength(1);
    expect(h.infos).toEqual([]);
  });

  test("an empty model reply is reported and nothing is opened", async () => {
    const h = harness({ reply: "   " });
    await h.run();
    expect(h.opened).toEqual([]);
    expect(h.infos.map((i) => i.msg)).toEqual(["Nimbus: the agent returned no reply."]);
  });

  test("an unexpected git failure is reported by name, not as a missing verb", async () => {
    const { repo } = repoWith();
    const h = harness({
      repo: {
        ...repo,
        mergeBase: async () => {
          throw new Error("boom");
        },
      },
    });
    await h.run();
    expect(h.errors).toHaveLength(1);
    expect(h.errors[0]).toContain("Draft Pull Request Description");
    expect(h.errors[0]).not.toContain("newer VS Code Git extension");
    expect(h.sent).toEqual([]);
  });
});
