import { containCommand } from "../command-failure.js";
import type { GatedAgentInvoke } from "../egress/gated-client.js";
import type { Logger } from "../logging.js";
import { personLabel } from "../people/known-people.js";
import { oneShotInvokeOptions, replyOrNotify } from "../quick-ask.js";
import { containPath } from "../scm/contain-path.js";
import { isSecretPath } from "../scm/diff.js";
import { spliceSelection } from "../scm/generate.js";
import type { WindowApi } from "../vscode-shim.js";
import { forgeLabel, stepAnchor } from "./card.js";
import {
  buildExcerpt,
  buildFixPrompt,
  buildReplyPrompt,
  type CodeExcerpt,
  fencedBlock,
  formatThread,
  headerSafe,
  type ReviewContext,
  reviewMeta,
} from "./review-context.js";
import { safeExternalUrl } from "./safety.js";
import type { BranchState } from "./state.js";
import type { ReviewThread } from "./threads.js";

export { canSuggestFix } from "./card.js";

// Suggest a fix and Draft reply on a review thread. Both are model calls, and
// both go through the injected gated invoke (kind "review") — never a raw
// client. The output is only ever a suggestion: a diff the user applies, or a
// buffer the user posts. Every file read goes through stepAnchor, so a path a
// reviewer wrote is read only when it resolves inside the repository.

export interface ReviewCommandDeps {
  state(): BranchState;
  /** undefined = disconnected. */
  invoke(): GatedAgentInvoke<unknown> | undefined;
  agent(): string;
  /** The live buffer if open, else the file on disk; undefined when unreadable. */
  textOf(absPath: string): Promise<string | undefined>;
  /** The path with every symlink resolved; undefined when it cannot be resolved. */
  realpath(absPath: string): Promise<string | undefined>;
  /**
   * Whether a file `textOf` could not read holds binary data. VS Code will not
   * open a binary file as text, so `isBinary` on the text never sees one.
   */
  looksBinary(absPath: string): Promise<boolean>;
  fileChanged(repoRoot: string, path: string): boolean;
  /** Whether an open buffer of that repo-relative path has unsaved edits. */
  fileDirty(repoRoot: string, path: string): boolean;
  openDiff(opts: { title: string; left: string; right: string; fileName: string }): Promise<void>;
  /** Resolves to a reader of the buffer's current text, if the opener can give one. */
  openUntitled(opts: { fileName: string; content: string }): Promise<(() => string) | undefined>;
  copy(text: string): Promise<void>;
  /** false when the browser could not be opened. */
  openExternal(url: string): Promise<boolean>;
  window: WindowApi;
  log: Logger;
}

export interface ReviewCommands {
  suggestFix(key: string): Promise<void>;
  draftReply(key: string): Promise<void>;
}

const GONE = "Nimbus: that review thread is no longer on this branch.";
const NOT_CONNECTED = "Nimbus: not connected to Gateway.";
const NO_ANCHOR =
  "Nimbus: this comment is not on a line of code in your checkout, so there is nothing to suggest a fix for. Draft reply still works.";
const DRAFTED = "Nimbus: reply drafted — post it yourself.";
const NO_BLOCK = "Nimbus: the reply did not contain a code block, so no diff was opened.";

type Ready = Extract<BranchState, { kind: "ready" }>;
interface Found {
  s: Ready & { pr: NonNullable<Ready["pr"]> };
  t: ReviewThread;
}

type LineAnchor = Extract<ReturnType<typeof stepAnchor>, { kind: "line" }>;

function isBinary(text: string): boolean {
  return text.includes("\0");
}

/**
 * The model answers in LF; a CRLF file keeps CRLF on the lines it replaces. The
 * region ends before its last "\n" but after that line's "\r", so the
 * replacement must end with one too, or a bare "\n" follows it.
 */
function matchLineEndings(block: string, text: string, excerpt: CodeExcerpt): string {
  if (!text.includes("\r\n")) return block;
  const crlf = block.replace(/\r?\n/g, "\r\n");
  return excerpt.fixText.endsWith("\r") && !crlf.endsWith("\r") ? `${crlf}\r` : crlf;
}

/** A name safe for an untitled buffer: the author reduced to [A-Za-z0-9._-]. */
function bufferName(author: string | null): string {
  // Blank and e-mail-shaped names come back "" so no address reaches the file name.
  const safe = personLabel(author, "").replace(/[^A-Za-z0-9._-]/g, "");
  return `Reply to ${safe.length > 0 ? safe : "reviewer"}.md`;
}

function info(deps: ReviewCommandDeps, msg: string): void {
  void deps.window.showInformationMessage(msg, {});
}

function warn(deps: ReviewCommandDeps, msg: string): void {
  void deps.window.showWarningMessage(msg);
}

function find(deps: ReviewCommandDeps, key: string): Found | undefined {
  const s = deps.state();
  if (s.kind !== "ready" || s.pr === undefined) return undefined;
  const t = s.reviews?.threads.find((x) => x.key === key);
  return t === undefined ? undefined : { s: { ...s, pr: s.pr }, t };
}

// The thread, then the connection: both are checked before any file is read.
function start(
  deps: ReviewCommandDeps,
  key: string,
): { f: Found; send: GatedAgentInvoke<unknown> } | undefined {
  const f = find(deps, key);
  if (f === undefined) {
    info(deps, GONE);
    return undefined;
  }
  const send = deps.invoke();
  if (send === undefined) {
    void deps.window.showErrorMessage(NOT_CONNECTED);
    return undefined;
  }
  return { f, send };
}

function baseContext(deps: ReviewCommandDeps, f: Found, path: string | null): ReviewContext {
  return {
    prTitle: f.s.pr.title,
    service: f.s.forge.service,
    thread: formatThread(f.t),
    path,
    excerpt: undefined,
    codeWithheld: undefined,
    drift:
      path !== null && (deps.fileChanged(f.s.repoRoot, path) || deps.fileDirty(f.s.repoRoot, path)),
  };
}

async function ask(
  deps: ReviewCommandDeps,
  send: GatedAgentInvoke<unknown>,
  prompt: string,
  meta: ReturnType<typeof reviewMeta>,
  title: string,
): Promise<string | undefined> {
  deps.log.debug(`Your branch: sending ${prompt.length} chars for ${meta.action}`);
  return replyOrNotify(
    await send(prompt, oneShotInvokeOptions(deps.agent()), meta, title),
    deps.window,
  );
}

// stepAnchor checks only the path as written; a symlink inside the repository
// can still lead out of it, or to a secret file under an innocent name.
// Phase 1 of Suggest a fix: the file text that may be sent. Refuses, in this
// order: a secret-named path, a path that resolves outside the repository, a
// symlink to a secret, a file that cannot be read, a binary file.
async function readFixSource(
  deps: ReviewCommandDeps,
  f: Found,
  anchor: LineAnchor,
  path: string,
  shown: string,
): Promise<string | undefined> {
  const secretMsg = `Nimbus: ${shown} may hold a secret (possible secret · code not sent), so no fix was requested.`;
  if (isSecretPath(path)) {
    warn(deps, secretMsg);
    return undefined;
  }
  const where = await containPath(deps.realpath, f.s.repoRoot, anchor.absPath);
  if (where === "outside") {
    warn(deps, `Nimbus: ${shown} resolves outside the repository, so no fix was requested.`);
    return undefined;
  }
  if (where === "secret") {
    warn(deps, secretMsg);
    return undefined;
  }
  const text = where === "ok" ? await deps.textOf(anchor.absPath) : undefined;
  if (text === undefined) {
    const binary = where === "ok" && (await deps.looksBinary(anchor.absPath));
    warn(
      deps,
      `Nimbus: ${shown} ${binary ? "looks binary" : "could not be read"}, so no fix was requested.`,
    );
    return undefined;
  }
  if (isBinary(text)) {
    warn(deps, `Nimbus: ${shown} looks binary, so no fix was requested.`);
    return undefined;
  }
  return text;
}

// Phase 3: the file may have changed while the request was in flight; then
// the offsets point at lines that moved, and the diff would lie.
async function unchangedSince(
  deps: ReviewCommandDeps,
  absPath: string,
  text: string,
  shown: string,
): Promise<boolean> {
  const live = await deps.textOf(absPath);
  if (live === undefined) {
    warn(
      deps,
      `Nimbus: ${shown} could not be re-read, so the fix could not be checked against the current file. Re-run the action.`,
    );
    return false;
  }
  if (live !== text) {
    warn(
      deps,
      `Nimbus: ${shown} changed while the fix was being generated, so the diff would be misleading. Re-run the action.`,
    );
    return false;
  }
  return true;
}

async function suggestFix(deps: ReviewCommandDeps, key: string): Promise<void> {
  const started = start(deps, key);
  if (started === undefined) return;
  const { f, send } = started;
  const anchor = stepAnchor(f.s.repoRoot, f.t);
  if (anchor.kind !== "line" || f.t.path === null) {
    info(deps, NO_ANCHOR);
    return;
  }
  const path = f.t.path;
  const shown = headerSafe(path);
  const text = await readFixSource(deps, f, anchor, path, shown);
  if (text === undefined) return;
  const excerpt: CodeExcerpt = buildExcerpt(text, path, anchor.line);
  if (excerpt.truncated) {
    warn(
      deps,
      "Nimbus: the code around this comment is too long to send whole, so no fix was requested.",
    );
    return;
  }
  const ctx = { ...baseContext(deps, f, path), excerpt };
  const reply = await ask(
    deps,
    send,
    buildFixPrompt(ctx),
    reviewMeta(ctx, "Suggest a Fix"),
    "Nimbus: suggesting a fix…",
  );
  if (reply === undefined) return;
  if (!(await unchangedSince(deps, anchor.absPath, text, shown))) return;
  // Prose ("no change needed") spliced over the region would be a lying diff.
  const block = fencedBlock(reply);
  if (block === undefined) {
    warn(deps, NO_BLOCK);
    return;
  }
  const { start: from, end: to } = excerpt.offsets;
  // Always spliced: the model never saw the whole file, so its reply is never
  // a whole-file rewrite, and a heuristic saying otherwise only misfires.
  await deps.openDiff({
    title: `${shown} ↔ Nimbus fix`,
    left: text,
    right: spliceSelection(text, from, to, matchLineEndings(block, text, excerpt)),
    fileName: shown,
  });
}

// What code (if any) a drafted reply may quote: nothing from a secret or
// binary file, and only the path when the file cannot be resolved or read.
async function withReplyCode(
  deps: ReviewCommandDeps,
  ctx: ReviewContext,
  f: Found,
  anchor: LineAnchor,
  path: string,
): Promise<ReviewContext> {
  const where = isSecretPath(path)
    ? "secret"
    : await containPath(deps.realpath, f.s.repoRoot, anchor.absPath);
  if (where === "secret") return { ...ctx, codeWithheld: "secret" };
  if (where !== "ok") {
    deps.log.debug(
      `Your branch: the commented file ${where === "outside" ? "resolves outside the repository" : "could not be resolved"}; drafting from the path`,
    );
    return ctx;
  }
  const text = await deps.textOf(anchor.absPath);
  if (text === undefined) {
    if (await deps.looksBinary(anchor.absPath)) return { ...ctx, codeWithheld: "binary" };
    deps.log.debug("Your branch: the commented file could not be read; drafting from the path");
    return ctx;
  }
  if (isBinary(text)) return { ...ctx, codeWithheld: "binary" };
  return { ...ctx, excerpt: buildExcerpt(text, path, anchor.line) };
}

/** Opens the drafted reply, and offers to copy it and open where it would be posted. */
async function offerDraft(deps: ReviewCommandDeps, f: Found, reply: string): Promise<void> {
  const current = await deps.openUntitled({
    fileName: bufferName(f.t.root.authorName),
    content: reply,
  });
  const url = safeExternalUrl(f.t.root.url) ?? safeExternalUrl(f.s.pr.url);
  const label = `Copy and open on ${forgeLabel(f.s.forge.service)}`;
  const picked = await deps.window.showInformationMessage(
    DRAFTED,
    {},
    ...(url === undefined ? [] : [label]),
  );
  if (picked !== label || url === undefined) return;
  // The user may have edited the draft before clicking: copy what is there now.
  await deps.copy(current?.() ?? reply);
  if (!(await deps.openExternal(url))) {
    warn(
      deps,
      `Nimbus: the reply is on the clipboard, but ${forgeLabel(f.s.forge.service)} could not be opened.`,
    );
  }
}

async function draftReply(deps: ReviewCommandDeps, key: string): Promise<void> {
  const started = start(deps, key);
  if (started === undefined) return;
  const { f, send } = started;
  const anchor = stepAnchor(f.s.repoRoot, f.t);
  // A conversation comment or a refused path names no file at all.
  const path = anchor.kind === "none" ? null : f.t.path;
  const base = baseContext(deps, f, path);
  const read =
    anchor.kind === "line" && path !== null
      ? await withReplyCode(deps, base, f, anchor, path)
      : base;
  // Re-read after the code is: an edit made while it was being read is in
  // the excerpt, so the note must be too.
  const ctx = { ...read, drift: baseContext(deps, f, path).drift };
  const reply = await ask(
    deps,
    send,
    buildReplyPrompt(ctx),
    reviewMeta(ctx, "Draft Reply"),
    "Nimbus: drafting a reply…",
  );
  if (reply === undefined) return;
  await offerDraft(deps, f, reply);
}

export function createReviewCommands(deps: ReviewCommandDeps): ReviewCommands {
  const contain = (
    internalName: string,
    humanName: string,
    body: (deps: ReviewCommandDeps, key: string) => Promise<void>,
  ) =>
    containCommand(
      {
        internalName: `branch.${internalName}`,
        humanName,
        window: deps.window,
        log: deps.log,
      },
      (key: string) => body(deps, key),
    );

  return {
    suggestFix: contain("suggestFix", "suggest a fix", suggestFix),
    draftReply: contain("draftReply", "draft reply", draftReply),
  };
}
