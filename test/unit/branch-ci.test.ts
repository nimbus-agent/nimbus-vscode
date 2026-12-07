import type { IndexedItem, QueryItemsCursor, RefCandidate } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { type CiConclusion, type CiQueryLike, chooseRun, isFinal } from "../../src/branch/ci.js";

const T = 1_700_000_000_000;

function cand(id: string, at: number, service = "github_actions"): RefCandidate {
  return { id, service, type: "ci_run", title: `run ${id}`, url: null, modified_at: at };
}

function item(key: string, rawMeta?: Record<string, unknown>): IndexedItem {
  return {
    id: key,
    indexPrimaryKey: key,
    service: "github_actions",
    itemType: "ci_run",
    name: key,
    ...(rawMeta ? { rawMeta } : {}),
  } as IndexedItem;
}

function fake(items: IndexedItem[]): { client: CiQueryLike; calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    client: {
      queryItems: async (p) => {
        calls.push(p);
        return { items };
      },
    },
  };
}

const meta = (conclusion: string, headSha = "sha-new", repo = "o/r") => ({
  conclusion,
  headSha,
  repo,
});

type Page = { items: IndexedItem[]; hasMore?: boolean; nextCursor?: QueryItemsCursor | null };

/** Exact-time reads answer from `exact`; a window read (since < until) pages through `pages`. */
function routed(exact: IndexedItem[], pages: Page[]): { client: CiQueryLike; windows: unknown[] } {
  const windows: unknown[] = [];
  return {
    windows,
    client: {
      queryItems: async (p) => {
        if (p.sinceMs === p.untilMs) return { items: exact };
        windows.push(p);
        return pages[windows.length - 1] ?? { items: [] };
      },
    },
  };
}

const at = (key: string, t: number, rawMeta: Record<string, unknown>): IndexedItem =>
  ({ ...item(key, rawMeta), modifiedAt: t, url: `https://ci/${key}` }) as IndexedItem;

describe("chooseRun", () => {
  it("is undefined with no candidates, without a query", async () => {
    const { client, calls } = fake([]);
    expect(await chooseRun(client, [])).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it("reads each distinct timestamp exactly, in the newest run's service", async () => {
    const { client, calls } = fake([]);
    await chooseRun(client, [
      cand("a", T + 5),
      cand("b", T),
      cand("c", T + 5),
      cand("x", T + 2, "circleci"),
    ]);
    const q = (t: number) => ({
      services: ["github_actions"],
      types: ["ci_run"],
      sinceMs: t,
      untilMs: t,
      limit: 50,
    });
    expect(calls).toEqual([q(T + 5), q(T)]);
  });

  it("a push's runs read as one build: success only when every run succeeded", async () => {
    const runs = [cand("cla", T), cand("ci", T), cand("lint", T)];
    const { client } = fake([
      item("cla", meta("success")),
      item("ci", meta("success")),
      item("lint", meta("success")),
    ]);
    expect(await chooseRun(client, runs)).toEqual({ candidate: runs[0], conclusion: "success" });
  });

  it("any failed run makes the build failed, and that run is the one shown", async () => {
    const runs = [cand("cla", T), cand("ci", T), cand("lint", T)];
    const { client } = fake([
      item("cla", meta("success")),
      item("ci", meta("failure")),
      item("lint", meta("running")),
    ]);
    expect(await chooseRun(client, runs)).toEqual({ candidate: runs[1], conclusion: "failure" });
  });

  it("running beats cancelled and success; cancelled beats success", async () => {
    const runs = [cand("a", T), cand("b", T), cand("c", T)];
    const one = fake([
      item("a", meta("success")),
      item("b", meta("cancelled")),
      item("c", meta("running")),
    ]);
    expect(await chooseRun(one.client, runs)).toEqual({
      candidate: runs[2],
      conclusion: "running",
    });
    const two = fake([item("a", meta("success")), item("b", meta("cancelled"))]);
    expect(await chooseRun(two.client, runs)).toEqual({
      candidate: runs[1],
      conclusion: "cancelled",
    });
  });

  it("only the newest run's commit counts: an older push's failure is history", async () => {
    const runs = [cand("new", T + 10), cand("old", T)];
    const { client } = fake([
      item("new", meta("success", "sha-new")),
      item("old", meta("failure", "sha-old")),
    ]);
    expect(await chooseRun(client, runs)).toEqual({ candidate: runs[0], conclusion: "success" });
  });

  it("a skipped or unrecognised run is left out, unless nothing else is known", async () => {
    const runs = [cand("skip", T + 1), cand("ci", T)];
    const mixed = fake([item("skip", meta("skipped")), item("ci", meta("success"))]);
    expect(await chooseRun(mixed.client, runs)).toEqual({
      candidate: runs[1],
      conclusion: "success",
    });
    const allSkipped = fake([item("skip", meta("skipped")), item("ci", meta("neutral"))]);
    expect(await chooseRun(allSkipped.client, runs)).toEqual({
      candidate: runs[0],
      conclusion: "unknown",
    });
  });

  it("without a headSha (an older Gateway or client), falls back to the newest run alone", async () => {
    const runs = [cand("new", T + 1), cand("old", T)];
    const { client } = fake([
      item("new", { conclusion: "success" }),
      item("old", { conclusion: "failure" }),
    ]);
    expect(await chooseRun(client, runs)).toEqual({ candidate: runs[0], conclusion: "success" });
  });

  it("with no rawMeta at all, the newest run reads unknown", async () => {
    const runs = [cand("new", T)];
    expect(await chooseRun(fake([item("new")]).client, runs)).toEqual({
      candidate: runs[0],
      conclusion: "unknown",
    });
    expect(await chooseRun(fake([]).client, runs)).toEqual({
      candidate: runs[0],
      conclusion: "unknown",
    });
  });

  it("matches on indexPrimaryKey, and ignores items that are not candidates", async () => {
    const runs = [cand("ci", T)];
    const { client } = fake([item("stranger", meta("failure")), item("ci", meta("success"))]);
    expect(await chooseRun(client, runs)).toEqual({ candidate: runs[0], conclusion: "success" });
  });

  describe("a branch lookup lists at most 5 runs", () => {
    const five = ["a", "b", "c", "d", "e"].map((k) => cand(k, T));
    const fiveOk = five.map((c) => item(c.id, meta("success", "sha-x")));

    it("with 5 on one commit, pages the 10 minutes before them for the rest of that commit's runs", async () => {
      const { client, windows } = routed(fiveOk, [
        {
          items: [
            at("other-repo", T - 1, meta("failure", "sha-x", "fork/r")),
            at("other-sha", T - 2, meta("failure", "sha-y")),
            at("a", T, meta("success", "sha-x")),
          ],
          hasMore: true,
          nextCursor: { modifiedAt: T - 2, indexPrimaryKey: "other-sha" },
        },
        { items: [at("sixth", T - 3, meta("failure", "sha-x"))], hasMore: false, nextCursor: null },
      ]);
      expect(await chooseRun(client, five)).toEqual({
        candidate: {
          id: "sixth",
          service: "github_actions",
          type: "ci_run",
          title: "sixth",
          url: "https://ci/sixth",
          modified_at: T - 3,
        },
        conclusion: "failure",
      });
      expect(windows).toEqual([
        {
          services: ["github_actions"],
          types: ["ci_run"],
          sinceMs: T - 600_000,
          untilMs: T,
          limit: 100,
        },
        {
          services: ["github_actions"],
          types: ["ci_run"],
          sinceMs: T - 600_000,
          untilMs: T,
          limit: 100,
          cursor: { modifiedAt: T - 2, indexPrimaryKey: "other-sha" },
        },
      ]);
    });

    it("stops paging after 5 pages", async () => {
      const page: Page = {
        items: [],
        hasMore: true,
        nextCursor: { modifiedAt: T, indexPrimaryKey: "k" },
      };
      const { client, windows } = routed(
        fiveOk,
        Array.from({ length: 9 }, () => page),
      );
      expect(await chooseRun(client, five)).toMatchObject({ conclusion: "success" });
      expect(windows).toHaveLength(5);
    });

    it("does not widen when fewer than 5 came back, or they span commits", async () => {
      const four = routed(fiveOk.slice(0, 4), []);
      await chooseRun(four.client, five.slice(0, 4));
      expect(four.windows).toEqual([]);
      const mixed = routed([...fiveOk.slice(0, 4), item("e", meta("success", "sha-old"))], []);
      await chooseRun(mixed.client, five);
      expect(mixed.windows).toEqual([]);
    });
  });

  it("takes the commit from the newest run that has one", async () => {
    const runs = [cand("nometa", T + 2), cand("ci", T + 1), cand("old", T)];
    const { client } = fake([
      item("ci", meta("success", "sha-new")),
      item("old", meta("failure", "sha-old")),
    ]);
    expect(await chooseRun(client, runs)).toEqual({ candidate: runs[1], conclusion: "success" });
  });

  it("skipped runs on the push's commit (a bot's comment) do not hide its build", async () => {
    const runs = [cand("cla-skip", T + 9), cand("cla-skip2", T + 8), cand("ci", T)];
    const { client } = fake([
      item("cla-skip", meta("skipped", "sha-main")),
      item("cla-skip2", meta("skipped", "sha-main")),
      item("ci", meta("success", "sha-main")),
    ]);
    expect(await chooseRun(client, runs)).toEqual({ candidate: runs[2], conclusion: "success" });
  });
});

describe("isFinal", () => {
  it("is true for exactly success, failure, cancelled", () => {
    const all: CiConclusion[] = ["success", "failure", "cancelled", "running", "unknown"];
    expect(all.filter(isFinal)).toEqual(["success", "failure", "cancelled"]);
  });
});
