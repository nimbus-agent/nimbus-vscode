/**
 * Everything that attaches context to Ask: the file cache, the shared attach path,
 * the index items, the active-editor suggestion and the picker.
 */

import { createAttachEntry, type IndexHit } from "../chat/attach-entry.js";
import { createAttachmentCache } from "../chat/attachment-cache.js";
import type { ChatController } from "../chat/chat-controller.js";
import { isSecretPath } from "../scm/diff.js";
import { ATTACH_FILE_EXCLUDE } from "./attach-exclude.js";
import { defaultAttachFs } from "./attach-fs.js";
import { createIndexAttach } from "./chat-attach-index.js";
import { createAttachPicker } from "./chat-attach-picker.js";
import type { ChatSession } from "./chat-session.js";
import type { Core } from "./core.js";
import type { ActivateDeps } from "./deps.js";

export function createChatAttachments(core: Core, session: ChatSession, fs: ActivateDeps["fs"]) {
  const { ctx, window, workspace, log, nimbus } = core;
  const { panels: chatPanelFactory, ensure: ensureChatController } = session;

  // First workspace folder only, matching egressRoots()/the leak-check needles
  // above. With no folder open, paths pass through unchanged — a loose file is
  // still attachable, it just has no root to be relative to.
  const workspaceRoot = (): string | undefined => workspace.workspaceFolders?.[0]?.uri.fsPath;

  // Repo-relative path -> contents. Primed when a file is ATTACHED and
  // refreshed before each send. Priming at attach is not an optimisation: the
  // controller renders provisional chips the moment attach() is called, and an
  // unprimed cache would render a perfectly good file as "unreadable · not
  // sent". A provisional chip shows an estimated size from the moment a file
  // is attached, which needs a real measurement then. The cache logic itself lives
  // in attachment-cache.ts, pure and unit-tested with an injected
  // openTextDocument — nothing here but the vscode-facing wiring.
  const attachmentCache = createAttachmentCache({
    workspaceRoot,
    openTextDocument: (fsPath) => workspace.openTextDocument(fsPath),
  });
  const readAttachment = attachmentCache.read;
  const cacheFile = attachmentCache.cacheFile;

  /**
   * Re-reads every currently attached FILE before a turn goes out, so a file
   * attached a while ago sends what is on screen now rather than what it held
   * at attach time. `selection` and `index` attachments carry their own text
   * and need no priming.
   */
  const primeAttachments = async (ctl: ChatController): Promise<void> => {
    // No `attachmentCache.clear()` here: `cacheFile` already overwrites or
    // deletes its own path per call, and the assembler only ever reads paths
    // that are actually attached — a clear buys nothing. It used to run
    // first and race a file attached DURING this function's awaits:
    // that entry got wiped by the clear() that ran before its own cacheFile()
    // had a chance to land, and it resolved as "unreadable · not sent" despite
    // being perfectly readable.
    //
    // The reads run together: each cacheFile() touches only its own path's
    // entry and never rejects (a failed read clears that entry instead).
    // A secret-shaped file is attached unread (the assembler refuses it), so it
    // is not read here either.
    const reads = ctl
      .attachments()
      .flatMap((a) => (a.kind === "file" && !isSecretPath(a.path) ? [cacheFile(a.path)] : []));
    // Most turns attach no file. Awaiting an empty Promise.all would still
    // cost every one of those sends an extra microtask turn, so skip it.
    if (reads.length > 0) await Promise.all(reads);
  };

  const attachIndexItem = createIndexAttach(core, chatPanelFactory);

  // The shared attach path for files (and the host side of `@` mentions, the
  // suggested chip and drop). Every file attach — picker, mention, suggestion,
  // drop — goes through `attachEntry.attachFilePath`, which realpaths the
  // target against folder 0 before anything is read; every index attach goes
  // through `attachIndexItem` above.
  const attachFs = fs ?? defaultAttachFs;
  const attachEntry = createAttachEntry({
    root: workspaceRoot,
    realpath: (p) => attachFs.realpath(p),
    isDirectory: (p) => attachFs.isDirectory(p),
    listFiles: async () => {
      const found = await workspace.findFiles("**/*", ATTACH_FILE_EXCLUDE, 5000);
      if (found.length >= 5000) {
        log.info("attach mentions: file list hit the 5,000-file cap; results may be incomplete");
      }
      return found.map((f) => f.fsPath);
    },
    cacheFile,
    controller: () => ensureChatController(),
    attachedPaths: () =>
      session
        .current()
        ?.attachments()
        .flatMap((a) => (a.kind === "file" ? [a.path] : [])) ?? [],
    reveal: (opts) => chatPanelFactory.current()?.reveal(opts),
    attachIndexItem: async (item, snippet) => {
      const ctl = ensureChatController();
      if (ctl !== undefined) await attachIndexItem(ctl, item, snippet);
    },
    searchRanked: async (query, limit) => {
      const client = nimbus();
      if (client === undefined) return undefined;
      const hits = await client.searchRanked({ name: query, limit });
      return hits.map((h): IndexHit => {
        const hit: IndexHit = {
          indexPrimaryKey: h.indexPrimaryKey,
          name: h.name,
          service: h.service,
        };
        if (h.itemType !== undefined) hit.itemType = h.itemType;
        if (h.url !== undefined) hit.url = h.url;
        if (h.semanticSnippet !== undefined) hit.semanticSnippet = h.semanticSnippet;
        return hit;
      });
    },
    post: (msg) => {
      void chatPanelFactory.current()?.postMessage(msg);
    },
    warn: (message) => void window.showWarningMessage(message),
    info: (message) => void window.showInformationMessage(message, {}),
    log,
    now: () => Date.now(),
  });

  // The suggested chip tracks the last `file:` editor. Seeded here because the
  // change event does not fire for an editor already open at activation; an
  // `undefined` editor (the chat webview itself took focus) and a non-file one
  // leave the last file in place.
  const trackActiveEditor = (): void => {
    const editor = window.activeTextEditor;
    if (editor?.document.uri.scheme !== "file") return;
    attachEntry.setActiveEditor(editor.document.fileName);
  };
  trackActiveEditor();
  ctx.subscriptions.push(window.onDidChangeActiveTextEditor(trackActiveEditor));
  const closeDocSub = workspace.onDidCloseTextDocument?.((d) => {
    if (d.uri.scheme === "file") attachEntry.documentClosed(d.uri.fsPath);
  });
  if (closeDocSub !== undefined) ctx.subscriptions.push(closeDocSub);

  const attachPicker = createAttachPicker({
    core,
    ensureChatController,
    workspaceRoot,
    attachEntry,
    attachIndexItem,
  });

  return {
    workspaceRoot,
    readAttachment,
    primeAttachments,
    attachIndexItem,
    attachEntry,
    attachPicker,
  };
}

export type ChatAttachments = ReturnType<typeof createChatAttachments>;
