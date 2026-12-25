// The git extension API the adapter is tested against.

import { vi } from "vitest";
import type { Logger } from "../../../src/logging.js";
import { extensions } from "../vscode-stub.js";

// real-git.ts is the one file that touches VS Code's built-in git extension.
// Its API is untyped on our side, so what is worth pinning here is the ADAPTER:
// resolving the API degrades to "git unavailable" instead of throwing, every
// path it hands on is repo-relative (never the absolute root), and each verb
// reads the git extension member it claims to.

export function recordingLog(): Logger & { warnings: string[] } {
  const warnings: string[] = [];
  return {
    warnings,
    error: () => undefined,
    warn: (m: string) => warnings.push(m),
    info: () => undefined,
    debug: () => undefined,
  };
}

interface FakeChange {
  uri: { fsPath: string };
  status: number;
}

export const ROOT = "/work/repo";
export const change = (rel: string, status = 5): FakeChange => ({
  uri: { fsPath: `${ROOT}/${rel}` },
  status,
});

// The structural subset of the git extension's Repository that real-git.ts reads.
export function fakeRepository(
  over: {
    diffWith?: boolean;
    head?: { name?: string; commit?: string; upstream?: { remote: string; name: string } };
    remotes?: Array<{ name: string; fetchUrl?: string }>;
    untrackedChanges?: FakeChange[];
    workingTreeChanges?: FakeChange[];
    indexChanges?: FakeChange[];
  } = {},
) {
  const calls: Array<[string, ...unknown[]]> = [];
  const changeListeners: Array<() => void> = [];
  const repo = {
    rootUri: { fsPath: ROOT },
    inputBox: { value: "" },
    state: {
      ...(over.head === undefined ? {} : { HEAD: over.head }),
      ...(over.remotes === undefined ? {} : { remotes: over.remotes }),
      ...(over.untrackedChanges === undefined ? {} : { untrackedChanges: over.untrackedChanges }),
      ...(over.workingTreeChanges === undefined
        ? {}
        : { workingTreeChanges: over.workingTreeChanges }),
      ...(over.indexChanges === undefined ? {} : { indexChanges: over.indexChanges }),
      onDidChange: (listener: () => void) => {
        changeListeners.push(listener);
        return { dispose: () => undefined };
      },
    },
    diffIndexWithHEAD: async (path?: string): Promise<unknown> => {
      calls.push(["diffIndexWithHEAD", path]);
      return path === undefined ? [change("src/staged.ts", 0)] : `index diff of ${path}`;
    },
    diffWithHEAD: async (path?: string): Promise<unknown> => {
      calls.push(["diffWithHEAD", path]);
      return path === undefined ? [change("src/edited.ts", 5)] : `worktree diff of ${path}`;
    },
    ...(over.diffWith === true
      ? {
          diffWith: async (ref: string, path?: string): Promise<unknown> => {
            calls.push(["diffWith", ref, path]);
            return path === undefined
              ? [change("src/staged.ts", 0), change("src/edited.ts", 5)]
              : `diff of ${path} against ${ref}`;
          },
        }
      : {}),
    log: async (opts: { maxEntries: number }) => {
      calls.push(["log", opts]);
      return [{ message: "feat: newest" }, { message: "fix: older" }];
    },
  };
  return { repo, calls, changeListeners };
}

export function fakeApi(repositories: unknown[]) {
  const openListeners: Array<() => void> = [];
  return {
    api: {
      repositories,
      onDidOpenRepository: (listener: () => void) => {
        openListeners.push(listener);
        return { dispose: () => undefined };
      },
    },
    openListeners,
  };
}

// An extension whose exports carry getAPI(1) → `api`, recording how it was called.
export function fakeExtension(api: unknown, opts: { active?: boolean } = {}) {
  const getApiCalls: Array<{ self: unknown; version: unknown }> = [];
  const exports = {
    getAPI(this: unknown, version: unknown): unknown {
      getApiCalls.push({ self: this, version });
      return api;
    },
  };
  const activate = vi.fn(async () => exports);
  return {
    ext: {
      isActive: opts.active ?? true,
      exports: opts.active === false ? undefined : exports,
      activate,
    },
    exports,
    activate,
    getApiCalls,
  };
}

export function useExtension(ext: unknown): ReturnType<typeof vi.spyOn> {
  return vi.spyOn(extensions, "getExtension").mockReturnValue(ext);
}
