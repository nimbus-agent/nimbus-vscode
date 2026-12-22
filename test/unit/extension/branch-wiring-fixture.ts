// An activation watching a fake git repository on `feat/x`, with a Gateway whose index holds that
// branch's pull request and CI run.
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import type { StepPresenter } from "../../../src/branch/walk-controller.js";
import { activateWithDeps } from "../../../src/extension.js";
import type { GitApiLike, GitRepositoryLike } from "../../../src/scm/git-types.js";
import type {
  ConfigurationChangeEventLike,
  StatusBarItemHandle,
} from "../../../src/vscode-shim.js";
import { NO_RANGE_VERBS } from "../helpers/range-verbs.js";
import { flush, makeFixture } from "./activation-fixture.js";
import { type ActivateDeps, type ClientLike, makeFakeClient } from "./fake-gateway-client.js";

export const ROOT = join(tmpdir(), "nimbus-branch-repo");

export const OTHER_ROOT = join(tmpdir(), "nimbus-branch-other");

// A repository on `feat/x` whose origin is a github.com remote; `fire()`
// stands in for the git extension's onDidChange.
export function branchRepo(rootPath: string = ROOT): GitRepositoryLike & {
  fire(): void;
  setBranch(b: string | undefined): void;
  setStaged(paths: string[]): void;
} {
  let branch: string | undefined = "feat/x";
  let staged: string[] = [];
  const listeners: Array<() => void> = [];
  return {
    rootPath,
    changedFiles: async () => [],
    changedPathsNow: () => [],
    stagedPathsNow: () => staged,
    fileDiff: async () => "",
    untrackedPaths: () => [],
    log: async () => [],
    inputBox: { value: "" },
    branch: () => branch,
    remotes: () => [{ name: "origin", fetchUrl: "git@github.com:acme/widgets.git" }],
    upstreamRemote: () => "origin",
    ...NO_RANGE_VERBS,
    onDidChange: (l) => {
      listeners.push(l);
      return { dispose: () => listeners.splice(listeners.indexOf(l), 1) };
    },
    fire: () => {
      for (const l of [...listeners]) l();
    },
    setBranch: (b) => {
      branch = b;
    },
    setStaged: (paths) => {
      staged = paths;
    },
  };
}

// A Gateway whose index holds one PR and one CI run for the branch; the
// run's conclusion is whatever `state.conclusion` says at read time.
export function branchClient(state: {
  conclusion: string;
  resolveCalls: number;
  resolveError?: Error;
  modifiedAt?: number;
}): () => Promise<ClientLike> {
  const candidate = (type: string) => ({
    id: type === "pr" ? "github:pr-1" : "github_actions:run-1",
    service: type === "pr" ? "github" : "github_actions",
    type,
    title: type === "pr" ? "Add widgets" : "build",
    url: "https://github.com/acme/widgets/actions/runs/1",
    modified_at: state.modifiedAt ?? Date.now(),
  });
  return makeFakeClient({
    connectorListStatus: async () => [],
    itemsResolveRef: async (p: { type: string }) => {
      state.resolveCalls += 1;
      if (state.resolveError !== undefined) throw state.resolveError;
      const match = candidate(p.type);
      return { found: true, match, candidates: [match] };
    },
    itemsReviews: async () => ({ found: false }),
    queryItems: async () => ({
      items: [
        { indexPrimaryKey: "github_actions:run-1", rawMeta: { conclusion: state.conclusion } },
      ],
    }),
  } as never);
}

export async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await flush();
}

export function watchBranch(
  opts: {
    cfg?: Record<string, unknown>;
    client?: () => Promise<ClientLike>;
    secondRepo?: boolean;
    activeFile?: string;
    /** Seeded into workspaceState before activation. */
    showHandled?: boolean;
    /** The replies the information-message mock gives, in order. */
    infoMessageClicks?: Array<string | undefined>;
    /** Merged over the fixture's deps before activation (injected openers, clipboard). */
    deps?: Partial<ActivateDeps>;
  } = {},
) {
  const state: {
    conclusion: string;
    resolveCalls: number;
    resolveError?: Error;
    modifiedAt?: number;
  } = {
    conclusion: "running",
    resolveCalls: 0,
  };
  const f = makeFixture({
    ...(opts.cfg === undefined ? {} : { cfg: opts.cfg }),
    ...(opts.activeFile === undefined
      ? {}
      : { activeEditor: { text: "", fileName: opts.activeFile } }),
    openClient: opts.client ?? branchClient(state),
    ...(opts.infoMessageClicks === undefined ? {} : { infoMessageClicks: opts.infoMessageClicks }),
  });
  Object.assign(f.deps, opts.deps);
  const repo = branchRepo();
  const repos = opts.secondRepo === true ? [repo, branchRepo(OTHER_ROOT)] : [repo];
  f.deps.git = async (): Promise<GitApiLike> => ({
    repositories: () => repos,
    onDidOpenRepository: () => ({ dispose: () => undefined }),
  });
  const items = new Map<number, StatusBarItemHandle & { visible: boolean }>();
  f.deps.window.createStatusBarItem = (_alignment, priority) => {
    const item = {
      text: "",
      tooltip: undefined as string | undefined,
      command: undefined as string | undefined,
      backgroundColor: undefined,
      visible: false,
      show: () => {
        item.visible = true;
      },
      hide: () => {
        item.visible = false;
      },
      dispose: () => undefined,
    };
    items.set(priority, item);
    return item;
  };
  // The walkthrough's editor side, recorded: reveal lands on the line asked for.
  const presenter = {
    reveal: vi.fn(async (_abs: string, line: number) => ({
      line0: line - 1,
      clamped: false,
      dirty: false,
    })),
    showHover: vi.fn(async () => undefined),
    showDocument: vi.fn(async (_title: string, _content: string) => undefined),
    clear: vi.fn(),
  } satisfies StepPresenter;
  f.deps.stepPresenter = presenter;
  const hover: { card?: (absPath: string, line0: number) => unknown } = {};
  f.deps.registerBranchHover = (card) => {
    hover.card = card;
    return { dispose: () => undefined };
  };
  if (opts.showHandled !== undefined) {
    void f.ctx.workspaceState.update("nimbus.branch.showHandled", opts.showHandled);
  }
  activateWithDeps(f.ctx, f.deps);
  return { f, state, repo, items, presenter, hover };
}

export const affects =
  (key: string): ConfigurationChangeEventLike["affectsConfiguration"] =>
  (section) =>
    key === section || key.startsWith(`${section}.`);
