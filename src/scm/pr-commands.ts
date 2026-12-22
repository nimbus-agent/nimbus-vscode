import { forgeLabel } from "../branch/card.js";
import { type ForgeRepo, parseRemote } from "../branch/remote.js";
import { headerSafe } from "../branch/review-context.js";
import { safeExternalUrl } from "../branch/safety.js";
import type { BranchState } from "../branch/state.js";
import { sameFile } from "../briefs/params.js";
import { reportCommandFailure } from "../command-failure.js";
import type { GatedAgentInvoke } from "../egress/gated-client.js";
import type { Logger } from "../logging.js";
import { oneShotInvokeOptions, replyOrNotify } from "../quick-ask.js";
import type { WindowApi } from "../vscode-shim.js";
import { type BaseCandidate, baseCandidates, preselect } from "./base-branch.js";
import {
  type CollectedDiff,
  collectDiff,
  collectedToFiles,
  collectedToOmissions,
  type NothingReviewableReason,
  selectNothingReviewableReason,
  warnCollectedOmissions,
} from "./commands.js";
import { type GitApiLike, type GitRepositoryLike, GitVerbMissing } from "./git-types.js";
import {
  buildPrDescriptionPrompt,
  type CommitWindow,
  commitWindow,
  type Draft,
  draftText,
  PR_COMMITS_MAX,
  splitDraft,
} from "./pr-description.js";
import { type PrSide, prCompareUrl } from "./pr-url.js";
import { resolveRepository } from "./repo-select.js";
import { findTemplate, PR_TEMPLATE_MAX_CHARS, type Template, type TemplateFs } from "./template.js";

// Draft Pull Request Description: the branch's diff against a base, its commit
// messages and the repository's template, sent behind the pre-flight gate; the
// reply lands in an untitled buffer the user edits, then copies to the forge.

export interface PrCommandDeps {
  git(): Promise<GitApiLike | undefined>;
  /** Bound to the "prDescription" gate kind; undefined while disconnected. */
  invoke(): GatedAgentInvoke<unknown> | undefined;
  agent(): string;
  skipSecretFiles(): boolean;
  forgeHosts(): Readonly<Record<string, unknown>>;
  branchState(): BranchState;
  templateFs: TemplateFs;
  activeFile(): string | undefined;
  /** Opens the draft; resolves to a reader of the live buffer. */
  openUntitled(opts: { fileName: string; content: string }): Promise<(() => string) | undefined>;
  copy(text: string): Promise<void>;
  openExternal(url: string): Promise<boolean>;
  window: WindowApi;
  log: Logger;
}

export const PR_BUFFER_NAME = "Pull request description.md";
const UNCOMMITTED_NOTE = "Uncommitted changes not included.";
const PUSH_FIRST = "Push the branch first — the forge doesn't know it yet.";
const HEAD_MOVED = "Nimbus: the branch changed while drafting — run the command again.";
// A GitLab new-MR page carries no target project the extension can name (that
// needs a numeric id), and in a fork GitLab may default to the parent.
const GITLAB_TARGET =
  "GitLab chooses where the request goes — check the target project before creating it.";

const NOTHING_TO_DESCRIBE: Record<NothingReviewableReason, string> = {
  secret: "one or more changed files were skipped as possibly secret-bearing",
  "non-textual": "every changed file is binary or non-textual",
  "too-large": "the branch's diff is too large to describe",
};

const CLOSED_STATES = new Set(["closed", "merged", "declined", "superseded"]);

/** What the action button does, decided once when the buffer opens. */
type HandOff =
  | { kind: "pr"; label: string; url: string }
  | { kind: "compare"; label: string; base: PrSide; head: PrSide; titleInUrl: boolean }
  | { kind: "copy" };

function scmRoot(arg: unknown): string | undefined {
  if (typeof arg !== "object" || arg === null) return undefined;
  const rootUri = (arg as { rootUri?: unknown }).rootUri;
  if (typeof rootUri !== "object" || rootUri === null) return undefined;
  const fsPath = (rootUri as { fsPath?: unknown }).fsPath;
  return typeof fsPath === "string" ? fsPath : undefined;
}

function forgeOf(
  repo: GitRepositoryLike,
  remote: string | undefined,
  hosts: Readonly<Record<string, unknown>>,
): ForgeRepo | undefined {
  if (remote === undefined) return undefined;
  const url = repo.remotes().find((r) => r.name === remote)?.fetchUrl;
  return url ? parseRemote(url, hosts) : undefined;
}

function openPr(state: BranchState, root: string, branch: string): HandOff | undefined {
  if (state.kind !== "ready" || !sameFile(state.repoRoot, root) || state.branch !== branch) {
    return undefined;
  }
  const pr = state.pr;
  if (pr === undefined || CLOSED_STATES.has(pr.state?.toLowerCase() ?? "")) return undefined;
  const url = safeExternalUrl(pr.url);
  if (url === undefined) return undefined;
  const label =
    pr.number === undefined
      ? "Copy and open the pull request"
      : `Copy and open pull request #${pr.number}`;
  return { kind: "pr", label, url };
}

/** Everything gathered for one draft, before anything is sent. */
interface Gathered {
  readonly collected: CollectedDiff;
  readonly commits: CommitWindow;
  readonly template: Template | undefined;
  readonly uncommitted: boolean;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function egressMeta(g: Gathered, branch: string, base: string) {
  const inputs: string[] = [];
  if (g.commits.messages.length > 0) {
    inputs.push(`${plural(g.commits.messages.length, "commit message")} (${base}..${branch})`);
  }
  if (g.template !== undefined) inputs.push(`pull-request template (${g.template.path})`);
  const omissions = [...collectedToOmissions(g.collected)];
  if (g.commits.note !== undefined) omissions.push(g.commits.note);
  if (g.template?.clamped) {
    omissions.push(
      `Pull-request template clamped to ${PR_TEMPLATE_MAX_CHARS.toLocaleString("en-US")} characters.`,
    );
  }
  if (g.uncommitted) omissions.push(UNCOMMITTED_NOTE);
  return {
    action: "Draft PR Description",
    files: collectedToFiles(g.collected, `branch vs ${base}`),
    omissions,
    inputs,
  };
}

type Planned = { mode: HandOff; notes: string[] };

function copyOnly(notes: string[] = []): Planned {
  return { mode: { kind: "copy" }, notes };
}

// Decided before the request is sent, from the branch being drafted: a
// checkout while the model works must not retarget the link.
function handOff(
  deps: PrCommandDeps,
  repo: GitRepositoryLike,
  branch: string,
  base: BaseCandidate,
): Planned {
  const pr = openPr(deps.branchState(), repo.rootPath, branch);
  if (pr !== undefined) return { mode: pr, notes: [] };
  const upstream = repo.upstream();
  if (upstream === undefined) return copyOnly([PUSH_FIRST]);
  const hosts = deps.forgeHosts();
  const baseForge = forgeOf(repo, base.remote, hosts);
  const headForge = forgeOf(repo, upstream.remote, hosts);
  if (baseForge === undefined || headForge === undefined) return copyOnly();
  const baseSide = { forge: baseForge, branch: base.name };
  const headSide = { forge: headForge, branch: upstream.name };
  // A probe with a placeholder title: does this pair produce a link at all?
  if (prCompareUrl({ base: baseSide, head: headSide, title: "x" }) === undefined) {
    return copyOnly();
  }
  const service = baseForge.service;
  return {
    mode: {
      kind: "compare",
      label: `Copy and open on ${forgeLabel(service)}`,
      base: baseSide,
      head: headSide,
      titleInUrl: service !== "bitbucket",
    },
    notes: service === "gitlab" ? [GITLAB_TARGET] : [],
  };
}

async function act(
  deps: PrCommandDeps,
  mode: HandOff,
  read: () => string,
  branch: string,
): Promise<void> {
  const draft: Draft | undefined = splitDraft(read(), branch);
  if (draft === undefined) {
    void deps.window.showWarningMessage("Nimbus: the draft is empty.");
    return;
  }
  let url: string | undefined;
  let text = draftText(draft);
  if (mode.kind === "pr") {
    url = mode.url;
  } else if (mode.kind === "compare") {
    url = prCompareUrl({ base: mode.base, head: mode.head, title: draft.title })?.url;
    if (url !== undefined && mode.titleInUrl && draft.body !== "") text = draft.body;
  }
  await deps.copy(text);
  if (url === undefined) return;
  if (!(await deps.openExternal(url))) {
    // The page that would have carried the title never opened.
    await deps.copy(draftText(draft));
    void deps.window.showWarningMessage(
      "Nimbus: the draft is on the clipboard, but the browser could not be opened.",
    );
  }
}

/** Opens the draft, then offers the hand-off fixed before the request. */
async function present(
  deps: PrCommandDeps,
  reply: string,
  branch: string,
  mode: HandOff,
  notes: readonly string[],
): Promise<void> {
  const draft = splitDraft(reply, branch) ?? { title: reply, body: "" };
  const read = await deps.openUntitled({ fileName: PR_BUFFER_NAME, content: draftText(draft) });
  if (read === undefined) return;
  const message = ["Nimbus: drafted — edit the description, then hand it off.", ...notes].join(" ");
  const label = mode.kind === "copy" ? "Copy" : mode.label;
  const clicked = await deps.window.showInformationMessage(message, {}, label);
  if (clicked !== label) return;
  await act(deps, mode, read, branch);
}

async function candidates(repo: GitRepositoryLike, current: string): Promise<BaseCandidate[]> {
  const upstream = repo.upstream();
  // One read per remote, independent of each other; Promise.all keeps the
  // remotes in the order the repository lists them.
  const remotes = await Promise.all(
    repo.remotes().map(async (r) => ({
      remote: r.name,
      branches: await repo.remoteBranches(r.name),
    })),
  );
  const input = { remotes, current, ...(upstream === undefined ? {} : { upstream }) };
  // Local branches only when no remote one is left once the branch's own
  // upstream is excluded — a fresh repo may have pushed nothing else.
  const remote = baseCandidates({ ...input, local: [] });
  return remote.length > 0
    ? remote
    : baseCandidates({ ...input, local: await repo.localBranches() });
}

async function pickBase(
  deps: PrCommandDeps,
  repo: GitRepositoryLike,
  current: string,
  branch: string,
): Promise<BaseCandidate | undefined> {
  const cands = await candidates(repo, current);
  if (cands.length === 0) {
    void deps.window.showErrorMessage("Nimbus: no branch to compare against.");
    return undefined;
  }
  if (cands.length === 1) return cands[0];
  const first = preselect(cands, repo.upstream()?.remote);
  const ordered = first === undefined ? cands : [first, ...cands.filter((c) => c !== first)];
  const picked = await deps.window.showQuickPick(
    ordered.map((c) => ({ label: c.label, cand: c })),
    { placeHolder: `Compare ${branch} against…` },
  );
  return picked?.cand;
}

/** The branch's diff, commits and template; undefined once a message was shown. */
async function gather(
  deps: PrCommandDeps,
  repo: GitRepositoryLike,
  mergeBase: string,
  branch: string,
  base: string,
): Promise<Gathered | undefined> {
  const commits = commitWindow(await repo.rangeLog(mergeBase, PR_COMMITS_MAX + 1), mergeBase);
  const collected = await collectDiff(
    { list: () => repo.rangeFiles(mergeBase), diff: (p) => repo.rangeFileDiff(mergeBase, p) },
    deps.skipSecretFiles(),
  );
  if (collected.empty) {
    void deps.window.showInformationMessage(
      `Nimbus: ${branch} changes no files relative to ${base}.`,
      {},
    );
    return undefined;
  }
  if (collected.reviewed.length === 0) {
    const detail = NOTHING_TO_DESCRIBE[selectNothingReviewableReason(collected)];
    void deps.window.showErrorMessage(`Nimbus: nothing to describe — ${detail}.`);
    return undefined;
  }
  const template = await findTemplate(deps.templateFs, repo.rootPath);
  const uncommitted = repo.changedPathsNow().length > 0 || repo.stagedPathsNow().length > 0;
  return { collected, commits, template, uncommitted };
}

/** The repository to draft for, the send, and its branch; undefined once a message was shown. */
async function target(deps: PrCommandDeps, arg: unknown) {
  const root = scmRoot(arg);
  const file = deps.activeFile();
  const repo = await resolveRepository(deps, {
    ...(root === undefined ? {} : { root }),
    ...(file === undefined ? {} : { file }),
  });
  if (repo === undefined) return undefined;
  const send = deps.invoke();
  if (send === undefined) {
    void deps.window.showErrorMessage("Nimbus: not connected to Gateway.");
    return undefined;
  }
  const rawBranch = repo.branch();
  if (rawBranch === undefined) {
    void deps.window.showErrorMessage("Nimbus: check out a branch to draft its pull request.");
    return undefined;
  }
  return { repo, send, rawBranch };
}

/** The base picked and where the branch left it; undefined when there is nothing to draft. */
async function range(
  deps: PrCommandDeps,
  repo: GitRepositoryLike,
  rawBranch: string,
  head: string | undefined,
) {
  const branch = headerSafe(rawBranch);
  const chosen = await pickBase(deps, repo, rawBranch, branch);
  if (chosen === undefined) return undefined;
  const base = headerSafe(chosen.label);
  const mergeBase = await repo.mergeBase(chosen.ref);
  if (mergeBase === undefined) {
    void deps.window.showErrorMessage(`Nimbus: ${branch} shares no history with ${base}.`);
    return undefined;
  }
  if (mergeBase === head) {
    void deps.window.showInformationMessage(
      `Nimbus: ${branch} has no commits ahead of ${base}.`,
      {},
    );
    return undefined;
  }
  return { branch, base, chosen, mergeBase };
}

async function draftPr(deps: PrCommandDeps, arg: unknown): Promise<void> {
  const to = await target(deps, arg);
  if (to === undefined) return;
  const { repo, send, rawBranch } = to;
  // Every range read is against the live HEAD; this pins which one.
  const head = repo.headCommit();
  const drafted = await range(deps, repo, rawBranch, head);
  if (drafted === undefined) return;
  const { branch, base, chosen, mergeBase } = drafted;
  const g = await gather(deps, repo, mergeBase, branch, base);
  if (g === undefined) return;
  if (repo.headCommit() !== head || repo.branch() !== rawBranch) {
    void deps.window.showErrorMessage(HEAD_MOVED);
    return;
  }
  warnCollectedOmissions(deps.window, g.collected);
  const { mode, notes } = handOff(deps, repo, rawBranch, chosen);
  const prompt = buildPrDescriptionPrompt({
    branch,
    base,
    diffBlock: g.collected.block,
    commits: g.commits,
    ...(g.template === undefined ? {} : { template: g.template.text }),
  });
  deps.log.debug(`Draft PR Description: sending ${prompt.length} chars`);
  const reply = replyOrNotify(
    await send(
      prompt,
      oneShotInvokeOptions(deps.agent()),
      egressMeta(g, branch, base),
      "Nimbus: drafting the pull-request description…",
    ),
    deps.window,
  );
  if (reply === undefined) return;
  if (g.uncommitted) notes.push(UNCOMMITTED_NOTE);
  await present(deps, reply, rawBranch, mode, notes);
}

export function createPrCommands(deps: PrCommandDeps): {
  draftPrDescription(arg?: unknown): Promise<void>;
} {
  return {
    draftPrDescription: async (arg?: unknown): Promise<void> => {
      try {
        await draftPr(deps, arg);
      } catch (e) {
        if (e instanceof GitVerbMissing) {
          deps.log.error(`nimbus.draftPrDescription: git API lacks ${e.method}`);
          void deps.window.showErrorMessage("Nimbus: this needs a newer VS Code Git extension.");
          return;
        }
        reportCommandFailure(e, {
          internalName: "draftPrDescription",
          humanName: "Draft Pull Request Description",
          window: deps.window,
          log: deps.log,
        });
      }
    },
  };
}
