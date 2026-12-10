import { describe, expect, test } from "vitest";

import { baseCandidates, preselect } from "../../src/scm/base-branch.js";

describe("baseCandidates", () => {
  test("every remote's branches, labelled and fully qualified, minus the branch's own upstream", () => {
    const c = baseCandidates({
      remotes: [
        { remote: "origin", branches: ["main", "feat/x-remote"] },
        { remote: "upstream", branches: ["main"] },
      ],
      local: ["main", "feat/x"],
      current: "feat/x",
      upstream: { remote: "origin", name: "feat/x-remote" },
    });
    expect(c).toEqual([
      { remote: "origin", name: "main", label: "origin/main", ref: "refs/remotes/origin/main" },
      {
        remote: "upstream",
        name: "main",
        label: "upstream/main",
        ref: "refs/remotes/upstream/main",
      },
    ]);
  });

  test("with no remote branches at all, local branches minus the current one", () => {
    const c = baseCandidates({
      remotes: [{ remote: "origin", branches: [] }],
      local: ["main", "feat/x", "develop"],
      current: "feat/x",
    });
    expect(c).toEqual([
      { name: "main", label: "main", ref: "refs/heads/main" },
      { name: "develop", label: "develop", ref: "refs/heads/develop" },
    ]);
  });

  test("nothing to compare against → empty", () => {
    expect(baseCandidates({ remotes: [], local: ["feat/x"], current: "feat/x" })).toEqual([]);
  });
});

describe("preselect", () => {
  const cand = (remote: string, name: string) => ({
    remote,
    name,
    label: `${remote}/${name}`,
    ref: `refs/remotes/${remote}/${name}`,
  });

  test("upstream's main beats origin's", () => {
    const c = [cand("origin", "main"), cand("upstream", "main")];
    expect(preselect(c, "origin")?.label).toBe("upstream/main");
  });

  test("upstream's master when it has no main", () => {
    const c = [cand("origin", "main"), cand("upstream", "master")];
    expect(preselect(c, "origin")?.label).toBe("upstream/master");
  });

  test("then the branch's own remote: main, master, develop", () => {
    expect(preselect([cand("fork", "develop"), cand("fork", "master")], "fork")?.label).toBe(
      "fork/master",
    );
    expect(preselect([cand("fork", "develop"), cand("origin", "main")], "fork")?.label).toBe(
      "fork/develop",
    );
  });

  test("origin's main when the branch's own remote has no main, master or develop", () => {
    // A branch pushed to a fork remote that holds only that branch: the
    // first candidate is whatever getRefs returned first, often a feature.
    const c = [cand("origin", "feat/other"), cand("origin", "main"), cand("fork", "x")];
    expect(preselect(c, "fork")?.label).toBe("origin/main");
  });

  test("origin when the branch has no upstream", () => {
    expect(preselect([cand("other", "main"), cand("origin", "main")], undefined)?.label).toBe(
      "origin/main",
    );
  });

  test("else the first candidate; none → undefined", () => {
    expect(preselect([cand("origin", "trunk"), cand("origin", "x")], "origin")?.label).toBe(
      "origin/trunk",
    );
    expect(preselect([], "origin")).toBeUndefined();
  });
});
