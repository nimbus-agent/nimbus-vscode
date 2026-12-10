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
  collectDiff,
  collectedToFiles,
  collectedToOmissions,
  type NothingReviewableReason,
  selectNothingReviewableReason,
} from "./commands.js";
import { type GitApiLike, type GitRepositoryLike, GitVerbMissing } from "./git-types.js";
import {
  buildPrDescriptionPrompt,
  commitWindow,
  type Draft,
  draftText,
  PR_COMMITS_MAX,
  splitDraft,
} from "./pr-description.js";
import { type PrSide, prCompareUrl } from "./pr-url.js";
import { resolveRepository } from "./repo-select.js";
import { findTemplate, PR_TEMPLATE_MAX_CHARS, type TemplateFs } from "./template.js";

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

export function createPrCommands(deps: PrCommandDeps): {
  draftPrDescription(arg?: unknown): Promise<void>;
} {
  const handOff = (
    repo: GitRepositoryLike,
    branch: string,
    base: BaseCandidate,
  ): { mode: HandOff; notes: string[] } => {
    const pr = openPr(deps.branchState(), repo.rootPath, branch);
    if (pr !== undefined) return { mode: pr, notes: [] };
    const upstream = repo.upstream();
    if (upstream === undefined) return { mode: { kind: "copy" }, notes: [PUSH_FIRST] };
    const hosts = deps.forgeHosts();
    const baseForge = forgeOf(repo, base.remote, hosts);
    const headForge = forgeOf(repo, upstream.remote, hosts);
    if (baseForge === undefined || headForge === undefined) {
      return { mode: { kind: "copy" }, notes: [] };
    }
    const baseSide = { forge: baseForge, branch: base.name };
    const headSide = { forge: headForge, branch: upstream.name };
    // A probe with a placeholder title: does this pair produce a link at all?
    const probe = prCompareUrl({ base: baseSide, head: headSide, title: "x" });
    if (probe === undefined) return { mode: { kind: "copy" }, notes: [] };
    const service = baseForge.service;
    const notes =
      probe.fork && service === "gitlab"
        ? ["GitLab opens the request on your fork — check the target project before creating it."]
        : [];
    return {
      mode: {
        kind: "compare",
        label: `Copy and open on ${forgeLabel(service)}`,
        base: baseSide,
        head: headSide,
        titleInUrl: service !== "bitbucket",
      },
      notes,
    };
  };

  const act = async (mode: HandOff, read: () => string, branch: string): Promise<void> => {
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
      if (mode.titleInUrl && draft.body !== "") text = draft.body;
    }
    await deps.copy(text);
    if (url === undefined) return;
    if (!(await deps.openExternal(url))) {
      void deps.window.showWarningMessage(
        "Nimbus: the draft is on the clipboard, but the browser could not be opened.",
      );
    }
  };

  const run = async (arg?: unknown): Promise<void> => {
    const root = scmRoot(arg);
    const file = deps.activeFile();
    const repo = await resolveRepository(deps, {
      ...(root === undefined ? {} : { root }),
      ...(file === undefined ? {} : { file }),
    });
    if (repo === undefined) return;
    const send = deps.invoke();
    if (send === undefined) {
      void deps.window.showErrorMessage("Nimbus: not connected to Gateway.");
      return;
    }
    const rawBranch = repo.branch();
    if (rawBranch === undefined) {
      void deps.window.showErrorMessage("Nimbus: check out a branch to draft its pull request.");
      return;
    }
    const branch = headerSafe(rawBranch);
    const upstream = repo.upstream();
    const remotes: { remote: string; branches: readonly string[] }[] = [];
    for (const r of repo.remotes()) {
      remotes.push({ remote: r.name, branches: await repo.remoteBranches(r.name) }); // NOSONAR S9382: one getRefs per remote, a handful at most
    }
    const candidateInput = {
      remotes,
      current: rawBranch,
      ...(upstream === undefined ? {} : { upstream }),
    };
    // Local branches only when no remote one is left once the branch's own
    // upstream is excluded — a fresh repo may have pushed nothing else.
    let cands = baseCandidates({ ...candidateInput, local: [] });
    if (cands.length === 0) {
      cands = baseCandidates({ ...candidateInput, local: await repo.localBranches() });
    }
    if (cands.length === 0) {
      void deps.window.showErrorMessage("Nimbus: no branch to compare against.");
      return;
    }
    let chosen = cands[0];
    if (cands.length > 1) {
      const first = preselect(cands, upstream?.remote);
      const ordered = first === undefined ? cands : [first, ...cands.filter((c) => c !== first)];
      const picked = await deps.window.showQuickPick(
        ordered.map((c, i) => ({ label: c.label, picked: i === 0, cand: c })),
        { placeHolder: `Compare ${branch} against…` },
      );
      chosen = picked?.cand;
    }
    if (chosen === undefined) return;
    const base = headerSafe(chosen.label);
    const mergeBase = await repo.mergeBase(chosen.ref);
    if (mergeBase === undefined) {
      void deps.window.showErrorMessage(`Nimbus: ${branch} shares no history with ${base}.`);
      return;
    }
    if (mergeBase === repo.headCommit()) {
      void deps.window.showInformationMessage(
        `Nimbus: ${branch} has no commits ahead of ${base}.`,
        {},
      );
      return;
    }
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
      return;
    }
    if (collected.reviewed.length === 0) {
      const detail = NOTHING_TO_DESCRIBE[selectNothingReviewableReason(collected)];
      void deps.window.showErrorMessage(`Nimbus: nothing to describe — ${detail}.`);
      return;
    }
    const template = await findTemplate(deps.templateFs, repo.rootPath);
    const uncommitted = repo.changedPathsNow().length > 0 || repo.stagedPathsNow().length > 0;
    const inputs: string[] = [];
    if (commits.messages.length > 0) {
      const n = commits.messages.length;
      inputs.push(`${n} commit message${n === 1 ? "" : "s"} (${base}..${branch})`);
    }
    if (template !== undefined) inputs.push(`pull-request template (${template.path})`);
    const omissions = [
      ...collectedToOmissions(collected),
      ...(commits.note === undefined ? [] : [commits.note]),
      ...(template?.clamped
        ? [
            `Pull-request template clamped to ${PR_TEMPLATE_MAX_CHARS.toLocaleString("en-US")} characters.`,
          ]
        : []),
      ...(uncommitted ? [UNCOMMITTED_NOTE] : []),
    ];
    const prompt = buildPrDescriptionPrompt({
      branch,
      base,
      diffBlock: collected.block,
      commits,
      ...(template === undefined ? {} : { template: template.text }),
    });
    deps.log.debug(`Draft PR Description: sending ${prompt.length} chars`);
    const reply = replyOrNotify(
      await send(
        prompt,
        oneShotInvokeOptions(deps.agent()),
        {
          action: "Draft PR Description",
          files: collectedToFiles(collected, `branch vs ${base}`),
          omissions,
          inputs,
        },
        "Nimbus: drafting the pull-request description…",
      ),
      deps.window,
    );
    if (reply === undefined) return;
    const draft = splitDraft(reply, rawBranch) ?? { title: reply, body: "" };
    const read = await deps.openUntitled({ fileName: PR_BUFFER_NAME, content: draftText(draft) });
    if (read === undefined) return;
    const { mode, notes } = handOff(repo, rawBranch, chosen);
    const message = [
      "Nimbus: drafted — edit the description, then hand it off.",
      ...notes,
      ...(uncommitted ? [UNCOMMITTED_NOTE] : []),
    ].join(" ");
    const label = mode.kind === "copy" ? "Copy" : mode.label;
    const clicked = await deps.window.showInformationMessage(message, {}, label);
    if (clicked !== label) return;
    await act(mode, read, rawBranch);
  };

  return {
    draftPrDescription: async (arg?: unknown): Promise<void> => {
      try {
        await run(arg);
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
