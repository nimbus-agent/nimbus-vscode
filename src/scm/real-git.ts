import * as vscode from "vscode";
import { errMsg, type Logger } from "../logging.js";
import {
  type ChangedFile,
  type DiffScope,
  type GitApiLike,
  type GitRepositoryLike,
  GitVerbMissing,
} from "./git-types.js";
import { relativeOrBasename } from "./paths.js";
import { type StatusedPath, untrackedPathsFrom } from "./untracked.js";

// Thin vscode-git glue — mirrors real-participant.ts. The pure modules carry the
// logic; test/unit/scm-real-git.test.ts drives this adapter through the vscode
// stub, so it is measured by vitest and Sonar alike.
//
// The git extension's API is not typed on our side. Resolving the API itself is
// guarded here and degrades to "git unavailable" rather than throwing; a shape
// mismatch discovered later, on a per-repository call, is not caught here —
// commands.ts catches it, at the per-command level.

interface RawChange {
  uri: { fsPath: string };
  // Set by the git extension on every change; on a rename it is the old path.
  originalUri?: { fsPath: string };
  renameUri?: { fsPath: string };
  status: number;
}

// Ref as git.d.ts declares it: type 0 = head, 1 = remote head, 2 = tag. `name`
// of a remote ref carries its remote prefix ("origin/main").
interface RawRef {
  type: number;
  name?: string;
}

interface RawRepository {
  rootUri: { fsPath: string };
  inputBox: { value: string };
  // Both groups are optional: which one holds untracked entries depends on the
  // user's `git.untrackedChanges` setting — see untracked.ts.
  state: {
    HEAD?: { name?: string; commit?: string; upstream?: { remote: string; name: string } };
    remotes?: Array<{ name: string; fetchUrl?: string }>;
    untrackedChanges?: RawChange[];
    workingTreeChanges?: RawChange[];
    indexChanges?: RawChange[];
    onDidChange(listener: () => void): { dispose(): void };
  };
  diffIndexWithHEAD(): Promise<RawChange[]>;
  diffIndexWithHEAD(path: string): Promise<string>;
  diffWithHEAD(): Promise<RawChange[]>;
  diffWithHEAD(path: string): Promise<string>;
  // Optional for the same reason as the verbs below; without it the two sides are read apart.
  diffWith?(ref: string): Promise<RawChange[]>;
  diffWith?(ref: string, path: string): Promise<string>;
  log(opts: {
    maxEntries: number;
    range?: string;
  }): Promise<Array<{ hash?: string; message: string }>>;
  // Present in git.d.ts at the engines.vscode floor (1.95), but typed optional:
  // the adapter checks each at call time and throws GitVerbMissing instead of a
  // TypeError, so a command can say what is missing.
  getRefs?(query: { pattern?: string }): Promise<RawRef[]>;
  getMergeBase?(ref1: string, ref2: string): Promise<string | undefined>;
  diffBetween?(ref1: string, ref2: string, path?: string): Promise<RawChange[] | string>;
}

function need<K extends "getRefs" | "getMergeBase" | "diffBetween">(
  raw: RawRepository,
  method: K,
): NonNullable<RawRepository[K]> {
  const fn = raw[method];
  if (typeof fn !== "function") throw new GitVerbMissing(method);
  return fn.bind(raw) as NonNullable<RawRepository[K]>;
}

interface RawGitApi {
  repositories: RawRepository[];
  onDidOpenRepository(listener: () => void): { dispose(): void };
}

function adaptRepository(raw: RawRepository): GitRepositoryLike {
  const root = raw.rootUri.fsPath;
  // `path` here doubles as both the agent-safe display path AND the key
  // `fileDiff` below queries git with. When relativeOrBasename falls back to
  // a bare basename (root mismatch — see paths.ts), that basename is what
  // gets passed to `diffIndexWithHEAD`/`diffWithHEAD` too, which git will not
  // resolve to the real file. In practice this yields an empty diff, so the
  // file is reported (harmlessly) as non-textual rather than by its real path.
  // A rename keeps its old name too, so the secret check sees both: renaming
  // .env to config.txt must not carry its contents out under the new name.
  const toChangedFile = (c: RawChange): ChangedFile => {
    const path = relativeOrBasename(root, (c.renameUri ?? c.uri).fsPath);
    const before =
      c.originalUri === undefined ? undefined : relativeOrBasename(root, c.originalUri.fsPath);
    return {
      path,
      status: String(c.status),
      ...(before === undefined || before === path ? {} : { originalPath: before }),
    };
  };
  // Despite its name, `diffWithHEAD` runs `git diff` with no ref: the working tree against the
  // INDEX, so everything staged is missing from it. `diffWith("HEAD")` is the real comparison. It
  // needs a commit to compare with; before the first one, or without the verb, the index side and
  // the working-tree side are read separately and joined.
  const hasHead = (): boolean =>
    typeof raw.diffWith === "function" && raw.state.HEAD?.commit !== undefined;
  const allChanges = async (): Promise<ChangedFile[]> => {
    if (hasHead() && raw.diffWith !== undefined) {
      return (await raw.diffWith("HEAD")).map(toChangedFile);
    }
    const byPath = new Map<string, ChangedFile>();
    for (const c of [...(await raw.diffIndexWithHEAD()), ...(await raw.diffWithHEAD())]) {
      const file = toChangedFile(c);
      if (!byPath.has(file.path)) byPath.set(file.path, file);
    }
    return [...byPath.values()];
  };
  const allFileDiff = async (path: string): Promise<string> => {
    if (hasHead() && raw.diffWith !== undefined) return raw.diffWith("HEAD", path);
    return (await raw.diffIndexWithHEAD(path)) + (await raw.diffWithHEAD(path));
  };
  const listing = async (scope: DiffScope): Promise<readonly ChangedFile[]> =>
    scope === "staged" ? (await raw.diffIndexWithHEAD()).map(toChangedFile) : allChanges();
  return {
    rootPath: root,
    changedFiles: listing,
    // The same state `untrackedPaths` below reads, and the same relativiser —
    // but no diff subprocess, because the context panel asks on every tick.
    // Working tree UNION the dedicated untracked group: under the default
    // git.untrackedChanges: "mixed" untracked files sit in workingTreeChanges
    // already, but under "separate"/"hidden" VS Code moves them into
    // untrackedChanges instead — reading workingTreeChanges alone then misses
    // them entirely. Mirrors untrackedPaths' own merge below. The caller's
    // Set dedupe absorbs the "mixed" case where both would double-count.
    changedPathsNow: () =>
      [...(raw.state.workingTreeChanges ?? []), ...(raw.state.untrackedChanges ?? [])].map((c) =>
        relativeOrBasename(root, c.uri.fsPath),
      ),
    // Same state, same relativiser, same no-subprocess discipline — but the
    // INDEX-vs-HEAD side, which changedPathsNow does not cover.
    stagedPathsNow: () =>
      (raw.state.indexChanges ?? []).map((c) => relativeOrBasename(root, c.uri.fsPath)),
    fileDiff: async (scope, path) =>
      scope === "staged" ? raw.diffIndexWithHEAD(path) : allFileDiff(path),
    untrackedPaths: () => {
      const statused = (changes: RawChange[] | undefined): StatusedPath[] =>
        (changes ?? []).map((c) => ({
          path: relativeOrBasename(root, c.uri.fsPath),
          status: c.status,
        }));
      return untrackedPathsFrom(
        statused(raw.state.untrackedChanges),
        statused(raw.state.workingTreeChanges),
      );
    },
    log: async (maxEntries) => (await raw.log({ maxEntries })).map((c) => c.message),
    inputBox: raw.inputBox,
    branch: () => raw.state.HEAD?.name,
    remotes: () => (raw.state.remotes ?? []).map((r) => ({ name: r.name, fetchUrl: r.fetchUrl })),
    upstreamRemote: () => raw.state.HEAD?.upstream?.remote,
    upstream: () => {
      const up = raw.state.HEAD?.upstream;
      return up === undefined ? undefined : { remote: up.remote, name: up.name };
    },
    headCommit: () => raw.state.HEAD?.commit,
    remoteBranches: async (remote) => {
      // RefQuery.pattern is a for-each-ref pattern; a trailing "/" matches every
      // ref under that remote. The ref's name keeps its "<remote>/" prefix.
      const refs = await need(raw, "getRefs")({ pattern: `refs/remotes/${remote}/` });
      const prefix = `${remote}/`;
      return refs
        .map((r) => r.name ?? "")
        .filter((n) => n.startsWith(prefix))
        .map((n) => n.slice(prefix.length))
        .filter((n) => n !== "" && n !== "HEAD");
    },
    localBranches: async () => {
      const refs = await need(raw, "getRefs")({ pattern: "refs/heads/" });
      return refs.map((r) => r.name ?? "").filter((n) => n !== "");
    },
    mergeBase: async (ref) => need(raw, "getMergeBase")(ref, "HEAD"),
    rangeFiles: async (mergeBase) => {
      const changes = await need(raw, "diffBetween")(mergeBase, "HEAD");
      if (!Array.isArray(changes)) return [];
      return changes.map(toChangedFile);
    },
    rangeFileDiff: async (mergeBase, path) => {
      const diff = await need(raw, "diffBetween")(mergeBase, "HEAD", path);
      return typeof diff === "string" ? diff : "";
    },
    rangeLog: async (mergeBase, max) =>
      (await raw.log({ range: `${mergeBase}..HEAD`, maxEntries: max })).map((c) => ({
        hash: c.hash ?? "",
        message: c.message,
      })),
    onDidChange: (listener: () => void) => raw.state.onDidChange(listener),
  };
}

// Resolved lazily on first use: the git extension may activate after us.
export function createRealGitApi(log: Logger): () => Promise<GitApiLike | undefined> {
  return async () => {
    try {
      const ext = vscode.extensions.getExtension("vscode.git");
      if (ext === undefined) return undefined;
      const exports: unknown = ext.isActive ? ext.exports : await ext.activate();
      if (typeof exports !== "object" || exports === null) return undefined;
      const getApi = (exports as { getAPI?: (v: number) => unknown }).getAPI;
      if (typeof getApi !== "function") return undefined;
      const api = getApi.call(exports, 1) as RawGitApi | undefined;
      if (api === undefined || !Array.isArray(api.repositories)) return undefined;
      return {
        repositories: () => api.repositories.map(adaptRepository),
        onDidOpenRepository: (listener: () => void) => api.onDidOpenRepository(listener),
      };
    } catch (e) {
      log.warn(`scm: git extension unavailable: ${errMsg(e)}`);
      return undefined;
    }
  };
}
