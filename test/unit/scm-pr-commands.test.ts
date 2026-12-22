import { describe, expect, test } from "vitest";
import { harness, type RepoOpts, ROOT, repoWith } from "./helpers/scm-pr-commands-harness.js";

// A right-to-left override, written as a code point so no bidi character sits in the source.
const RLO = String.fromCodePoint(0x202e);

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
