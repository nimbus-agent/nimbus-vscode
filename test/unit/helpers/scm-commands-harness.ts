// A fake repository and the SCM command dependencies built around it.

import type { Logger } from "../../../src/logging.js";
import type { ScmCommandDeps } from "../../../src/scm/commands.js";
import type {
  ChangedFile,
  DiffScope,
  GitApiLike,
  GitRepositoryLike,
} from "../../../src/scm/git-types.js";
import { NO_RANGE_VERBS } from "./range-verbs.js";

export const silentLog: Logger = {
  error: () => undefined,
  warn: () => undefined,
  info: () => undefined,
  debug: () => undefined,
} as unknown as Logger;

interface FakeRepoOpts {
  rootPath?: string;
  files?: readonly ChangedFile[];
  diffs?: Record<string, string>;
  untracked?: readonly string[];
  log?: readonly string[];
  inputBoxValue?: string;
}

export function fakeRepo(opts: FakeRepoOpts = {}): GitRepositoryLike {
  const files = opts.files ?? [{ path: "src/a.ts", status: "modified" }];
  const diffs = opts.diffs ?? { "src/a.ts": "@@ -1 +1 @@\n+const a = 1;\n" };
  return {
    rootPath: opts.rootPath ?? "/home/dev/proj",
    changedFiles: async (_scope: DiffScope) => files,
    // The state-backed read the context panel uses; the SCM trio still goes
    // through changedFiles, so this only has to be shaped right.
    changedPathsNow: () => files.map((f) => f.path),
    // The SCM trio never reads this; only the context panel's union does.
    stagedPathsNow: () => [],
    remotes: () => [],
    upstreamRemote: () => undefined,
    ...NO_RANGE_VERBS,
    fileDiff: async (_scope: DiffScope, path: string) => diffs[path] ?? "",
    untrackedPaths: () => opts.untracked ?? [],
    log: async () => opts.log ?? ["feat: earlier change"],
    inputBox: { value: opts.inputBoxValue ?? "" },
    branch: () => "main",
    onDidChange: () => ({ dispose: () => undefined }),
  };
}

interface Harness {
  deps: ScmCommandDeps;
  errors: string[];
  warns: string[];
  infos: string[];
  modalAnswers: string[];
  invoked: string[];
  opened: Array<{ title: string; content: string }>;
}

export function harness(
  over: Partial<ScmCommandDeps> = {},
  repos: GitRepositoryLike[] = [fakeRepo()],
): Harness {
  const errors: string[] = [];
  const warns: string[] = [];
  const infos: string[] = [];
  const invoked: string[] = [];
  const opened: Array<{ title: string; content: string }> = [];
  const modalAnswers: string[] = [];
  const api: GitApiLike = {
    repositories: () => repos,
    onDidOpenRepository: () => ({ dispose: () => undefined }),
  };
  // Recording message methods plus a bare (no active editor) default. Fixtures
  // that only need to stub activeTextEditor (e.g. editorDeps) pass a partial
  // `window` here, which is merged on top of this rather than replacing it —
  // otherwise showErrorMessage/showWarningMessage/showInformationMessage stop
  // recording into the errors/warns/infos arrays below.
  const defaultWindow = {
    showErrorMessage: async (msg: string) => {
      errors.push(msg);
      return undefined;
    },
    showWarningMessage: async (msg: string) => {
      warns.push(msg);
      return modalAnswers.shift();
    },
    showInformationMessage: async (msg: string) => {
      infos.push(msg);
      return undefined;
    },
    showQuickPick: async (items: readonly { label: string }[]) => items[0],
    // As real VS Code calls it: `task(progress, token)`. The SCM bodies take no
    // arguments, but the fake should not be the reason a mismatch stays hidden.
    withProgress: async <R>(_o: unknown, task: (progress: unknown, token: unknown) => Promise<R>) =>
      task(
        { report: () => undefined },
        { onCancellationRequested: () => ({ dispose: () => undefined }) },
      ),
    activeTextEditor: undefined,
  } as unknown as ScmCommandDeps["window"];
  const { window: windowOverride, ...restOver } = over;
  const window: ScmCommandDeps["window"] = {
    ...defaultWindow,
    ...windowOverride,
  } as ScmCommandDeps["window"];
  const deps: ScmCommandDeps = {
    git: async () => api,
    client: () => ({
      agentInvoke: async (input: string) => {
        invoked.push(input);
        return { reply: "feat: add a" };
      },
    }),
    window,
    agent: () => "",
    skipSecretFiles: () => true,
    egressProofTrailer: () => false,
    selectionOffsets: () => undefined,
    openReadonly: async (title: string, content: string) => {
      opened.push({ title, content });
    },
    openUntitled: async () => undefined,
    openDiff: async () => undefined,
    log: silentLog,
    ...restOver,
  };
  return { deps, errors, warns, infos, modalAnswers, invoked, opened };
}
