// A branch watcher over a fake repository and a scripted index client.

import type {
  IndexedItem,
  ItemsResolveRefParams,
  ItemsResolveRefResult,
  ItemsReviewsResult,
  RefCandidate,
} from "@nimbus-dev/client";
import type { BranchState } from "../../../src/branch/state.js";
import type { BranchClientLike, BranchWatcherDeps } from "../../../src/branch/watcher.js";
import type { GitRepositoryLike, RemoteLike } from "../../../src/scm/git-types.js";
import { NO_RANGE_VERBS } from "./range-verbs.js";

// ---- fakes -----------------------------------------------------------------

interface FakeRepo extends GitRepositoryLike {
  branchName: string | undefined;
  remoteList: RemoteLike[];
}

export function repo(rootPath: string, branchName: string | undefined = "feat/x"): FakeRepo {
  const r: FakeRepo = {
    rootPath,
    branchName,
    remoteList: [{ name: "origin", fetchUrl: "git@github.com:acme/widgets.git" }],
    changedFiles: async () => [],
    changedPathsNow: () => [],
    stagedPathsNow: () => [],
    fileDiff: async () => "",
    untrackedPaths: () => [],
    log: async () => [],
    inputBox: { value: "" },
    branch: () => r.branchName,
    remotes: () => r.remoteList,
    upstreamRemote: () => undefined,
    ...NO_RANGE_VERBS,
    onDidChange: () => ({ dispose: () => undefined }),
  };
  return r;
}

export function pr(over: Partial<RefCandidate> = {}): RefCandidate {
  return {
    id: "github:pr-1",
    service: "github",
    type: "pr",
    title: "Add widgets",
    url: "https://github.com/acme/widgets/pull/1",
    modified_at: 1000,
    number: 1,
    state: "open",
    ...over,
  };
}

export function run(over: Partial<RefCandidate> = {}): RefCandidate {
  return {
    id: "github:run-1",
    service: "github",
    type: "ci_run",
    title: "CI",
    url: "https://github.com/acme/widgets/actions/runs/1",
    modified_at: 2000,
    ...over,
  };
}

const NO_REVIEWS: ItemsReviewsResult = {
  found: true,
  pr: { id: "github:pr-1", service: "github", title: "Add widgets", url: null },
  reviews: [],
  reviewsTruncated: false,
  comments: [],
  truncated: false,
};

interface FakeClient extends BranchClientLike {
  resolveCalls: ItemsResolveRefParams[];
  reviewCalls: string[];
  resolve: (p: ItemsResolveRefParams) => Promise<ItemsResolveRefResult>;
  reviews: (id: string) => Promise<ItemsReviewsResult>;
  conclusion: string;
  /** rawMeta.draft of the PR's own item; undefined ⇒ the key is absent. */
  draft: unknown;
  /** When set, a `pr`-typed queryItems rejects with it. */
  draftError: Error | undefined;
  prQueries: number;
}

export function found(match: RefCandidate): ItemsResolveRefResult {
  return { found: true, match, candidates: [match] };
}

export function client(): FakeClient {
  const c: FakeClient = {
    resolveCalls: [],
    reviewCalls: [],
    conclusion: "success",
    draft: undefined,
    draftError: undefined,
    prQueries: 0,
    resolve: async (p) => found("type" in p && p.type === "ci_run" ? run() : pr()),
    reviews: async () => NO_REVIEWS,
    itemsResolveRef: (p) => {
      c.resolveCalls.push(p);
      return c.resolve(p);
    },
    itemsReviews: (id) => {
      c.reviewCalls.push(id);
      return c.reviews(id);
    },
    queryItems: async (p) => {
      if (p.types?.includes("pr")) {
        c.prQueries++;
        if (c.draftError !== undefined) throw c.draftError;
        return {
          items: [
            {
              id: "pr-1",
              indexPrimaryKey: "github:pr-1",
              rawMeta: c.draft === undefined ? {} : { draft: c.draft },
            } as unknown as IndexedItem,
          ],
        };
      }
      return {
        items: [
          {
            id: "run-1",
            indexPrimaryKey: "github:run-1",
            rawMeta: { conclusion: c.conclusion },
          } as unknown as IndexedItem,
        ],
      };
    },
  };
  return c;
}

interface Harness {
  deps: BranchWatcherDeps;
  timers: { ms: number; fn: () => void; disposed: boolean }[];
  warns: string[];
  debugs: string[];
  repos: FakeRepo[];
  setClient(c: FakeClient | undefined): void;
  setFile(f: string | undefined): void;
  setForgeHosts(h: Record<string, unknown>): void;
}

export function harness(c: FakeClient | undefined, repos: FakeRepo[] = [repo("/w/a")]): Harness {
  let current: FakeClient | undefined = c;
  let file: string | undefined = repos[0] ? `${repos[0].rootPath}/src/x.ts` : undefined;
  let hosts: Record<string, unknown> = {};
  let clock = 0;
  const h: Harness = {
    timers: [],
    warns: [],
    debugs: [],
    repos,
    setClient: (n) => {
      current = n;
    },
    setFile: (f) => {
      file = f;
    },
    setForgeHosts: (n) => {
      hosts = n;
    },
    deps: {
      client: () => current,
      repositories: () => h.repos,
      activeFileName: () => file,
      forgeHosts: () => hosts,
      now: () => ++clock,
      setTimer: (fn, ms) => {
        const t = { ms, fn, disposed: false };
        h.timers.push(t);
        return {
          dispose: () => {
            t.disposed = true;
          },
        };
      },
      log: {
        debug: (m) => h.debugs.push(m),
        warn: (m) => h.warns.push(m),
      },
    },
  };
  return h;
}

export function deferred<T>(): {
  promise: Promise<T>;
  resolve(v: T): void;
  reject(e: unknown): void;
} {
  let resolve: (v: T) => void = () => undefined;
  let reject: (e: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export function ready(s: BranchState): Extract<BranchState, { kind: "ready" }> {
  if (s.kind !== "ready") throw new Error(`expected ready, got ${JSON.stringify(s)}`);
  return s;
}

export function liveTimers(h: Harness): number[] {
  return h.timers.filter((t) => !t.disposed).map((t) => t.ms);
}
