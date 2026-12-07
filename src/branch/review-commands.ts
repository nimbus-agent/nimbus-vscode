import { reportCommandFailure } from "../command-failure.js";
import type { GatedAgentInvoke } from "../egress/gated-client.js";
import type { Logger } from "../logging.js";
import { oneShotInvokeOptions, replyOrNotify } from "../quick-ask.js";
import { isSecretPath } from "../scm/diff.js";
import { extractCode, isWholeFileRewrite, spliceSelection } from "../scm/generate.js";
import type { WindowApi } from "../vscode-shim.js";
import { forgeLabel, stepAnchor } from "./card.js";
import {
  buildExcerpt,
  buildFixPrompt,
  buildReplyPrompt,
  type CodeExcerpt,
  formatThread,
  headerSafe,
  type ReviewContext,
  reviewMeta,
} from "./review-context.js";
import { safeExternalUrl } from "./safety.js";
import type { BranchState } from "./state.js";
import type { ReviewThread } from "./threads.js";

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
  fileChanged(repoRoot: string, path: string): boolean;
  openDiff(opts: { title: string; left: string; right: string; fileName: string }): Promise<void>;
  /** Resolves to a reader of the buffer's current text, if the opener can give one. */
  openUntitled(opts: { fileName: string; content: string }): Promise<(() => string) | undefined>;
  copy(text: string): Promise<void>;
  openExternal(url: string): Promise<void>;
  window: WindowApi;
  log: Logger;
}

export interface ReviewCommands {
  suggestFix(key: string): Promise<void>;
  draftReply(key: string): Promise<void>;
}

/** A fix needs a line of code inside the repository to diff against. */
export function canSuggestFix(repoRoot: string, t: ReviewThread): boolean {
  return stepAnchor(repoRoot, t).kind === "line";
}

const GONE = "Nimbus: that review thread is no longer on this branch.";
const NOT_CONNECTED = "Nimbus: not connected to Gateway.";
const NO_ANCHOR =
  "Nimbus: this comment is not on a line of code in your checkout, so there is nothing to suggest a fix for. Draft reply still works.";
const DRAFTED = "Nimbus: reply drafted — post it yourself.";

type Ready = Extract<BranchState, { kind: "ready" }>;
interface Found {
  s: Ready & { pr: NonNullable<Ready["pr"]> };
  t: ReviewThread;
}

function isBinary(text: string): boolean {
  return text.includes("\0");
}

/** A name safe for an untitled buffer: the author reduced to [A-Za-z0-9._-]. */
function bufferName(author: string | null): string {
  const safe = (author ?? "").replace(/[^A-Za-z0-9._-]/g, "");
  return `Reply to ${safe.length > 0 ? safe : "reviewer"}.md`;
}

export function createReviewCommands(deps: ReviewCommandDeps): ReviewCommands {
  const info = (msg: string): void => {
    void deps.window.showInformationMessage(msg, {});
  };
  const warn = (msg: string): void => {
    void deps.window.showWarningMessage(msg);
  };

  const find = (key: string): Found | undefined => {
    const s = deps.state();
    if (s.kind !== "ready" || s.pr === undefined) return undefined;
    const t = s.reviews?.threads.find((x) => x.key === key);
    return t === undefined ? undefined : { s: { ...s, pr: s.pr }, t };
  };

  const contain =
    (internalName: string, humanName: string, body: (key: string) => Promise<void>) =>
    async (key: string): Promise<void> => {
      try {
        await body(key);
      } catch (e) {
        reportCommandFailure(e, {
          internalName: `branch.${internalName}`,
          humanName,
          window: deps.window,
          log: deps.log,
        });
      }
    };

  // The thread, then the connection: both are checked before any file is read.
  const start = (key: string): { f: Found; send: GatedAgentInvoke<unknown> } | undefined => {
    const f = find(key);
    if (f === undefined) {
      info(GONE);
      return undefined;
    }
    const send = deps.invoke();
    if (send === undefined) {
      void deps.window.showErrorMessage(NOT_CONNECTED);
      return undefined;
    }
    return { f, send };
  };

  const baseContext = (f: Found, path: string | null): ReviewContext => ({
    prTitle: f.s.pr.title,
    service: f.s.forge.service,
    thread: formatThread(f.t),
    path,
    excerpt: undefined,
    codeWithheld: undefined,
    drift: path !== null && deps.fileChanged(f.s.repoRoot, path),
  });

  const ask = async (
    send: GatedAgentInvoke<unknown>,
    prompt: string,
    meta: ReturnType<typeof reviewMeta>,
    title: string,
  ): Promise<string | undefined> => {
    deps.log.debug(`Your branch: sending ${prompt.length} chars for ${meta.action}`);
    return replyOrNotify(
      await send(prompt, oneShotInvokeOptions(deps.agent()), meta, title),
      deps.window,
    );
  };

  const suggestFix = async (key: string): Promise<void> => {
    const started = start(key);
    if (started === undefined) return;
    const { f, send } = started;
    const anchor = stepAnchor(f.s.repoRoot, f.t);
    if (anchor.kind !== "line" || f.t.path === null) {
      info(NO_ANCHOR);
      return;
    }
    const path = f.t.path;
    const shown = headerSafe(path);
    if (isSecretPath(path)) {
      warn(
        `Nimbus: ${shown} may hold a secret (possible secret · code not sent), so no fix was requested.`,
      );
      return;
    }
    const text = await deps.textOf(anchor.absPath);
    if (text === undefined) {
      warn(`Nimbus: ${shown} could not be read, so no fix was requested.`);
      return;
    }
    if (isBinary(text)) {
      warn(`Nimbus: ${shown} looks binary, so no fix was requested.`);
      return;
    }
    const excerpt: CodeExcerpt = buildExcerpt(text, path, anchor.line);
    if (excerpt.truncated) {
      warn(
        "Nimbus: the code around this comment is too long to send whole, so no fix was requested.",
      );
      return;
    }
    const ctx = { ...baseContext(f, path), excerpt };
    const reply = await ask(
      send,
      buildFixPrompt(ctx),
      reviewMeta(ctx, "Suggest Fix"),
      "Nimbus: suggesting a fix…",
    );
    if (reply === undefined) return;

    // The file may have changed while the request was in flight: then the
    // offsets point at lines that moved, and the diff would lie.
    const live = await deps.textOf(anchor.absPath);
    if (live === undefined) {
      warn(
        `Nimbus: ${shown} could not be re-read, so the fix could not be checked against the current file. Re-run the action.`,
      );
      return;
    }
    if (live !== text) {
      warn(
        `Nimbus: ${shown} changed while the fix was being generated, so the diff would be misleading. Re-run the action.`,
      );
      return;
    }
    const { start: from, end: to } = excerpt.offsets;
    let rewritten = extractCode(reply);
    // The model answers in LF; a CRLF file keeps CRLF on the lines it replaces.
    // The region ends before its last "\n" but after that line's "\r", so the
    // replacement must end with one too, or a bare "\n" follows it.
    if (text.includes("\r\n")) {
      rewritten = rewritten.replace(/\r?\n/g, "\r\n");
      if (excerpt.fixText.endsWith("\r") && !rewritten.endsWith("\r")) rewritten += "\r";
    }
    const whole = isWholeFileRewrite(rewritten, text, from, to);
    if (whole) deps.log.debug("Your branch: fix reply looks whole-file; diffing without splicing");
    await deps.openDiff({
      title: `${shown} ↔ Nimbus fix`,
      left: text,
      right: whole ? rewritten : spliceSelection(text, from, to, rewritten),
      fileName: shown,
    });
  };

  const draftReply = async (key: string): Promise<void> => {
    const started = start(key);
    if (started === undefined) return;
    const { f, send } = started;
    const anchor = stepAnchor(f.s.repoRoot, f.t);
    // A conversation comment or a refused path names no file at all.
    const path = anchor.kind === "none" ? null : f.t.path;
    let ctx = baseContext(f, path);
    if (anchor.kind === "line" && path !== null) {
      if (isSecretPath(path)) {
        ctx = { ...ctx, codeWithheld: "secret" };
      } else {
        const text = await deps.textOf(anchor.absPath);
        if (text === undefined) {
          deps.log.debug(
            "Your branch: the commented file could not be read; drafting from the path",
          );
        } else if (isBinary(text)) {
          ctx = { ...ctx, codeWithheld: "binary" };
        } else {
          ctx = { ...ctx, excerpt: buildExcerpt(text, path, anchor.line) };
        }
      }
    }
    const reply = await ask(
      send,
      buildReplyPrompt(ctx),
      reviewMeta(ctx, "Draft Reply"),
      "Nimbus: drafting a reply…",
    );
    if (reply === undefined) return;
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
    await deps.openExternal(url);
  };

  return {
    suggestFix: contain("suggestFix", "suggest a fix", suggestFix),
    draftReply: contain("draftReply", "draft reply", draftReply),
  };
}
