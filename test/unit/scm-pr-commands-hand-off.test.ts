// Handing the drafted description off, and odd inputs.

import { describe, expect, test } from "vitest";
import type { BranchState } from "../../src/branch/state.js";
import { harness, ROOT, repoWith } from "./helpers/scm-pr-commands-harness.js";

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
