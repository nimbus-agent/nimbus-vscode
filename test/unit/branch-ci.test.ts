import type { IndexedItem, RefCandidate } from "@nimbus-dev/client";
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

const meta = (conclusion: string, headSha = "sha-new", workflowName = "wf") => ({
  conclusion,
  headSha,
  workflowName,
});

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

  it("considers at most the 10 newest runs", async () => {
    const runs = Array.from({ length: 15 }, (_, i) => cand(`r${i}`, T + 100 - i));
    const { client, calls } = fake([]);
    await chooseRun(client, runs);
    expect(calls).toHaveLength(10);
    expect(calls.at(-1)).toMatchObject({ sinceMs: T + 91 });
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
