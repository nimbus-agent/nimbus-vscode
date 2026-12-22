// Draft Pull Request Description over a fake repository and faked dependencies.

import type { BranchState } from "../../../src/branch/state.js";
import type { EgressMeta } from "../../../src/egress/preflight.js";
import type { Logger } from "../../../src/logging.js";
import {
  type ChangedFile,
  type GitApiLike,
  type GitRepositoryLike,
  GitVerbMissing,
  type RemoteLike,
} from "../../../src/scm/git-types.js";
import { createPrCommands, type PrCommandDeps } from "../../../src/scm/pr-commands.js";
import type { TemplateFs } from "../../../src/scm/template.js";
import type { WindowApi } from "../../../src/vscode-shim.js";

export const ROOT = "/w/repo";
const log: Logger = {
  error: () => undefined,
  warn: () => undefined,
  info: () => undefined,
  debug: () => undefined,
};

export interface RepoOpts {
  branch?: string | undefined;
  upstream?: { remote: string; name: string } | undefined;
  headCommit?: string;
  remotes?: RemoteLike[];
  remoteBranches?: Record<string, string[]>;
  local?: string[];
  mergeBase?: string | undefined;
  files?: ChangedFile[];
  diffs?: Record<string, string>;
  log?: { hash: string; message: string }[];
  unstaged?: string[];
  staged?: string[];
  missing?: string;
}

export function repoWith(o: RepoOpts = {}) {
  const calls: string[] = [];
  const has = (k: string) => k in o;
  const verb = <T>(name: string, value: T): T => {
    calls.push(name);
    if (o.missing === name) throw new GitVerbMissing(name);
    return value;
  };
  const files = o.files ?? [{ path: "src/a.ts", status: "5" }];
  const diffs = o.diffs ?? { "src/a.ts": "@@ -1 +1 @@\n+const a = 2;\n" };
  const repo: GitRepositoryLike = {
    rootPath: ROOT,
    changedFiles: async () => [],
    changedPathsNow: () => o.unstaged ?? [],
    stagedPathsNow: () => o.staged ?? [],
    fileDiff: async () => "",
    untrackedPaths: () => [],
    log: async () => [],
    inputBox: { value: "" },
    branch: () => (has("branch") ? o.branch : "feat/x"),
    remotes: () => o.remotes ?? [{ name: "origin", fetchUrl: "https://github.com/o/r.git" }],
    upstreamRemote: () => (has("upstream") ? o.upstream?.remote : "origin"),
    upstream: () => (has("upstream") ? o.upstream : { remote: "origin", name: "feat/x" }),
    headCommit: () => o.headCommit ?? "head",
    remoteBranches: async (r) =>
      verb("remoteBranches", (o.remoteBranches ?? { origin: ["main", "feat/x"] })[r] ?? []),
    localBranches: async () => verb("localBranches", o.local ?? ["feat/x", "main"]),
    mergeBase: async () => verb("mergeBase", has("mergeBase") ? o.mergeBase : "mb"),
    rangeFiles: async () => verb("rangeFiles", files),
    rangeFileDiff: async (_mb, p) => verb("rangeFileDiff", diffs[p] ?? ""),
    rangeLog: async (mb, max) => {
      calls.push(`rangeLog:${mb}:${max}`);
      return (
        o.log ?? [
          { hash: "c3", message: "feat(x): three" },
          { hash: "c2", message: "fix: two" },
          { hash: "c1", message: "feat: one" },
        ]
      );
    },
    onDidChange: () => ({ dispose: () => undefined }),
  };
  return { repo, calls };
}

interface HarnessOpts {
  repo?: GitRepositoryLike;
  repos?: GitRepositoryLike[];
  connected?: boolean;
  reply?: string;
  state?: BranchState;
  template?: string | undefined;
  answers?: (string | undefined)[];
  pick?: string;
  edit?: string;
  openOk?: boolean;
  /** The editor could not open the draft buffer. */
  noBuffer?: boolean;
  activeFile?: string;
  skipSecrets?: boolean;
  /** Runs while the model request is in flight. */
  onSend?: () => void;
}

export function harness(o: HarnessOpts = {}) {
  const repos = o.repos ?? [o.repo ?? repoWith().repo];
  const sent: Array<{ prompt: string; meta: EgressMeta }> = [];
  const infos: Array<{ msg: string; items: string[] }> = [];
  const warns: string[] = [];
  const errors: string[] = [];
  const picks: Array<readonly { label: string }[]> = [];
  const opened: Array<{ fileName: string; content: string }> = [];
  const copied: string[] = [];
  const externals: string[] = [];
  const answers = [...(o.answers ?? [])];
  let buffer = "";
  const api: GitApiLike = {
    repositories: () => repos,
    onDidOpenRepository: () => ({ dispose: () => undefined }),
  };
  const templateFs: TemplateFs = {
    realpath: async (p) => p.replaceAll("\\", "/"),
    readRegularFile: async (p) => {
      if (o.template === undefined && "template" in o) return undefined;
      return p.replaceAll("\\", "/").endsWith(".github/pull_request_template.md")
        ? new TextEncoder().encode(o.template ?? "## Summary\n\n- [ ] tests")
        : undefined;
    },
  };
  const window = {
    showInformationMessage: async (msg: string, _o: unknown, ...items: string[]) => {
      infos.push({ msg, items });
      return answers.shift();
    },
    showWarningMessage: async (msg: string) => {
      warns.push(msg);
      return undefined;
    },
    showErrorMessage: async (msg: string) => {
      errors.push(msg);
      return undefined;
    },
    showQuickPick: async (items: readonly { label: string }[]) => {
      picks.push(items);
      return o.pick === undefined ? items[0] : items.find((i) => i.label === o.pick);
    },
  } as unknown as WindowApi;
  const deps: PrCommandDeps = {
    git: async () => api,
    invoke: () =>
      o.connected === false
        ? undefined
        : async (prompt, _opts, meta) => {
            sent.push({ prompt, meta });
            o.onSend?.();
            return { reply: o.reply ?? "Add a thing\n\nIt adds a thing." };
          },
    agent: () => "",
    skipSecretFiles: () => o.skipSecrets ?? true,
    forgeHosts: () => ({}),
    branchState: () => o.state ?? { kind: "idle", reason: { kind: "no-repo" }, checkedAt: 0 },
    templateFs,
    activeFile: () => o.activeFile ?? `${ROOT}/src/a.ts`,
    openUntitled: async (opts) => {
      opened.push(opts);
      if (o.noBuffer) return undefined;
      buffer = opts.content;
      if (o.edit !== undefined) buffer = o.edit;
      return () => buffer;
    },
    copy: async (t) => {
      copied.push(t);
    },
    openExternal: async (u) => {
      externals.push(u);
      return o.openOk ?? true;
    },
    window,
    log,
  };
  return {
    run: (arg?: unknown) => createPrCommands(deps).draftPrDescription(arg),
    sent,
    infos,
    warns,
    errors,
    picks,
    opened,
    copied,
    externals,
  };
}
