// The draft state of the pull request.

import { describe, expect, it } from "vitest";
import { createBranchWatcher } from "../../src/branch/watcher.js";
import {
  client,
  deferred,
  found,
  harness,
  pr,
  ready,
  repo,
  run,
} from "./helpers/branch-watcher-harness.js";

// ---- tests -----------------------------------------------------------------

describe("createBranchWatcher", () => {
  describe("draft state", () => {
    it("publishes prDraft true for a GitHub PR whose indexed item is a draft", async () => {
      const c = client();
      c.draft = true;
      const w = createBranchWatcher(harness(c).deps);
      await w.tick();
      expect(ready(w.current()).prDraft).toBe(true);
    });

    it("reads the draft once per (pr.id, modified_at)", async () => {
      const c = client();
      c.draft = true;
      const w = createBranchWatcher(harness(c).deps);
      await w.tick();
      await w.tick();
      expect(c.prQueries).toBe(1);
      c.resolve = async (p) =>
        found("type" in p && p.type === "ci_run" ? run() : pr({ modified_at: 5000 }));
      await w.tick();
      expect(c.prQueries).toBe(2);
    });

    it("a draft converted to ready replaces the cached true", async () => {
      const c = client();
      c.draft = true;
      const w = createBranchWatcher(harness(c).deps);
      await w.tick();
      c.draft = false;
      c.resolve = async (p) =>
        found("type" in p && p.type === "ci_run" ? run() : pr({ modified_at: 5000 }));
      await w.tick();
      expect(ready(w.current()).prDraft).toBe(false);
    });

    it("a rejected draft read publishes ready with prDraft undefined and retries next tick", async () => {
      const c = client();
      c.draftError = new Error("socket closed");
      const h = harness(c);
      const w = createBranchWatcher(h.deps);
      await w.tick();
      const s = ready(w.current());
      expect(s.prDraft).toBeUndefined();
      expect(s.pr?.id).toBe("github:pr-1");
      expect(s.error).toBeUndefined();
      expect(h.debugs.some((m) => m.includes("draft read failed: socket closed"))).toBe(true);
      c.draftError = undefined;
      c.draft = true;
      await w.tick();
      expect(c.prQueries).toBe(2);
      expect(ready(w.current()).prDraft).toBe(true);
    });

    it("onFailure keeps the previous prDraft", async () => {
      const c = client();
      c.draft = true;
      const w = createBranchWatcher(harness(c).deps);
      await w.tick();
      c.resolve = async () => {
        throw new Error("boom");
      };
      await w.tick();
      const s = ready(w.current());
      expect(s.error).toBe("boom");
      expect(s.prDraft).toBe(true);
    });

    it("onFailure after a branch switch does not carry the old branch's prDraft", async () => {
      const c = client();
      c.draft = true;
      const h = harness(c);
      const w = createBranchWatcher(h.deps);
      await w.tick();
      const r0 = h.repos[0];
      if (r0 === undefined) throw new Error("no repo");
      r0.branchName = "feat/y";
      c.resolve = async () => {
        throw new Error("boom");
      };
      await w.tick();
      const s = ready(w.current());
      expect(s.branch).toBe("feat/y");
      expect(s.prDraft).toBeUndefined();
    });

    it("reset() clears the draft cache", async () => {
      const c = client();
      c.draft = true;
      const w = createBranchWatcher(harness(c).deps);
      await w.tick();
      w.reset();
      await w.tick();
      expect(c.prQueries).toBe(2);
    });

    it("no draft query without a PR, or for a gitlab remote", async () => {
      const c = client();
      c.resolve = async (p) =>
        "type" in p && p.type === "ci_run" ? found(run()) : { found: false };
      const w = createBranchWatcher(harness(c).deps);
      await w.tick();
      expect(c.prQueries).toBe(0);
      expect(ready(w.current()).prDraft).toBeUndefined();

      const g = client();
      g.draft = true;
      const r = repo("/w/g");
      r.remoteList = [{ name: "origin", fetchUrl: "git@gitlab.com:acme/widgets.git" }];
      const wg = createBranchWatcher(harness(g, [r]).deps);
      await wg.tick();
      expect(g.prQueries).toBe(0);
      expect(ready(wg.current()).prDraft).toBeUndefined();
    });
  });
  it("a draft read still pending at reset() does not refill the cache", async () => {
    const c = client();
    c.draft = true;
    const gate = deferred<void>();
    const base = c.queryItems;
    let hold = true;
    c.queryItems = async (p) => {
      if (hold && p.types?.includes("pr")) {
        hold = false;
        await gate.promise;
      }
      return base(p);
    };
    const w = createBranchWatcher(harness(c).deps);
    const first = w.tick();
    await Promise.resolve();
    w.reset();
    gate.resolve();
    await first;
    const before = c.prQueries;
    await w.tick();
    expect(c.prQueries).toBe(before + 1);
  });
});
