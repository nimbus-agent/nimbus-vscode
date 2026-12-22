/**
 * Everything that attaches context to Ask: the file cache, the shared attach path,
 * the index items, the active-editor suggestion and the picker.
 */

import { createAttachEntry, type IndexHit } from "../chat/attach-entry.js";
import { createAttachmentCache } from "../chat/attachment-cache.js";
import { toRepoRelative } from "../chat/attachment-paths.js";
import type { ChatController } from "../chat/chat-controller.js";
import { errMsg } from "../logging.js";
import { isSecretPath } from "../scm/diff.js";
import { buildIndexMetadataBlock, type IndexItem } from "../sidebar/index.js";
import { defaultAttachFs } from "./attach-fs.js";
import type { ChatSession } from "./chat-session.js";
import type { Core } from "./core.js";
import type { ActivateDeps } from "./deps.js";

// The workspace walk every file source of Ask shares: the picker and the
// mention list. Passing `undefined` instead would fall back to the user's
// `files.exclude`, whose default covers only VCS metadata.
const ATTACH_FILE_EXCLUDE = "**/{node_modules,dist,out,build,.git,coverage}/**";

export function createChatAttachments(core: Core, session: ChatSession, fs: ActivateDeps["fs"]) {
  const { ctx, window, workspace, settings, log, nimbus } = core;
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

  // Index attachments carry no path, so `buildAttachedContext`'s secret check
  // (which only ever looks at `a.path`) never runs on them — an indexed item
  // whose name looks like a secret would otherwise be sent unscreened. This is
  // the one place index Attachments are created, so this is the one place that
  // can catch it: refuse with a message BEFORE the attachment ever reaches the
  // controller, rather than attaching it and hoping the assembler notices (it
  // cannot). File and selection attachments stay covered by the assembler's
  // own path-based check.
  //
  // Neither call site (the picker's index rows, nor the Index view's context
  // menu) reliably has a snippet: `RankedSearchItem.semanticSnippet` is
  // computed relative to a QUERY, and `searchRanked({limit})` with no `name`
  // (a browse, not a search) plausibly returns rows with none; `NimbusItem` —
  // what the tree row carries — has no snippet field at all, ever. So this is
  // also the one place that fills one in, in two steps: try a named
  // `searchRanked` lookup for a real semantic snippet, and if that still
  // yields nothing, fall back to a neutral metadata block (name, service,
  // type, URL) rather than attaching emptiness. A metadata-only attachment
  // still lets the turn say which indexed item is being asked about — it is
  // not file content, and nothing here claims it is. NOT `buildAskPrompt`:
  // that helper opens with an imperative written to seed a fresh chat turn
  // on its own ("Tell me about this indexed item:"), and this block is
  // prepended AHEAD of whatever the user actually typed — the user's own
  // text must read last, as the instruction, matching every other
  // attachment.
  const attachIndexItem = async (
    ctl: ChatController,
    item: IndexItem,
    known: string,
    opts?: { preserveFocus?: boolean },
  ): Promise<void> => {
    if (isSecretPath(item.name)) {
      void window.showWarningMessage(
        `Nimbus: "${item.name}" looks like it may hold a secret and was not attached.`,
      );
      return;
    }
    // Checked before the snippet lookup, so attaching the same item again from
    // any entry point costs no RPC; it still reveals, as a fresh attach would.
    if (ctl.attachments().some((a) => a.kind === "index" && a.itemId === item.id)) {
      chatPanelFactory.current()?.reveal(opts);
      return;
    }
    let snippet = known;
    if (snippet.trim().length === 0) {
      const client = nimbus();
      if (client !== undefined) {
        try {
          const hits = await client.searchRanked({
            name: item.name,
            limit: settings.searchLimit(),
          });
          const found = hits.find((h) => h.indexPrimaryKey === item.id)?.semanticSnippet;
          if (found !== undefined && found.trim().length > 0) snippet = found;
        } catch (e) {
          log.warn(`attach index item: snippet lookup failed: ${errMsg(e)}`);
        }
      }
    }
    if (snippet.trim().length === 0) snippet = buildIndexMetadataBlock(item);
    ctl.attach({ kind: "index", itemId: item.id, name: item.name, service: item.service, snippet });
    // ensureChatController() only creates+reveals the panel on FIRST use; for
    // an already-open panel (the common case here — attaching implies a chat
    // already exists) it returns the cached controller with no reveal, so an
    // attach from a background tab group would otherwise look like nothing
    // happened.
    chatPanelFactory.current()?.reveal(opts);
  };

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

  // service · itemType, so a same-named hit from two services (or a doc vs a
  // PR of the same title) is never ambiguous in the list — and so
  // matchOnDescription actually has something to match against.
  const describeIndexItem = (item: IndexItem): string =>
    item.itemType !== undefined ? `${item.service} · ${item.itemType}` : item.service;

  // The picker blends two sources into one Quick Pick — indexed workspace files
  // (via findFiles) and hits from the local index (via searchRanked) — each row
  // carrying its own icon so the two are never confused. A file pick is primed
  // into the attachment cache BEFORE it is attached: attach() posts a
  // provisional chip synchronously, and an unprimed cache would render a
  // perfectly readable file as "unreadable · not sent" on that first render.
  //
  // A non-selectable status row (mirroring `statusPick` in search.ts —
  // selectable in the QuickPick's own terms, but a no-op in the handler
  // below) covers the two degraded states the attach design names: no Gateway
  // connection, or a `searchRanked` that throws. Both leave the picker
  // showing files only; without this row that looks identical to "the index
  // has nothing for this workspace", which is a different and much less
  // actionable fact.
  const attachPicker = async (): Promise<void> => {
    // Unfocused, as Search's attach button opens it: a panel created with
    // focus takes it as its webview loads, which closes the Quick Pick shown
    // below. Attaching reveals the panel, with focus, once a pick is made.
    const ctl = ensureChatController({ preserveFocus: true });
    if (ctl === undefined) return;
    // A literal exclude glob, not `undefined`: passing `undefined` here falls
    // back to the user's `files.exclude` setting, whose out-of-the-box default
    // covers only VCS metadata (.git, .svn, .hg) — not node_modules, dist,
    // out, build or coverage. `max` bounds the result COUNT, not what fills
    // it; the exclude is what keeps that count meaningful in a large
    // repository, where VS Code fills the 200 slots in walk order rather than
    // by relevance.
    const files = await workspace.findFiles("**/*", ATTACH_FILE_EXCLUDE, 200);
    const root = workspaceRoot();
    const fileItems = files.map((f) => {
      const path = toRepoRelative(root, f.fsPath);
      return {
        label: `$(file) ${path}`,
        pickKind: "file" as const,
        path,
        // The absolute path is what attaches: attachFilePath realpaths it
        // against folder 0, so the label is display only.
        fsPath: f.fsPath,
      };
    });
    let indexItems: Array<{
      label: string;
      description: string;
      pickKind: "index";
      item: IndexItem;
      snippet: string;
    }> = [];
    // Degraded-state row: distinct from an empty `indexItems` (the index
    // genuinely has nothing for this workspace, which needs no explanation)
    // versus the index being unreachable altogether.
    const statusItems: Array<{ label: string; description: string; pickKind: "status" }> = [];
    const client = nimbus();
    if (client === undefined) {
      statusItems.push({
        label: "$(warning) Index unavailable",
        description: "Nimbus is not connected to the Gateway — showing files only",
        pickKind: "status",
      });
    } else {
      try {
        const hits = await client.searchRanked({ limit: settings.searchLimit() });
        indexItems = hits.map((h) => {
          const item: IndexItem = {
            id: h.indexPrimaryKey,
            name: h.name,
            service: h.service,
            itemType: h.itemType,
          };
          if (h.url !== undefined) item.url = h.url;
          return {
            label: `$(database) ${item.name}`,
            description: describeIndexItem(item),
            pickKind: "index" as const,
            item,
            snippet: h.semanticSnippet ?? "",
          };
        });
      } catch (e) {
        log.warn(`attach picker: index unavailable: ${errMsg(e)}`);
        statusItems.push({
          label: "$(warning) Index unavailable",
          description: "The local index could not be reached — showing files only",
          pickKind: "status",
        });
      }
    }
    const chosen = await window.showQuickPick([...fileItems, ...statusItems, ...indexItems], {
      placeHolder: "Attach a file or an indexed item to your question",
      matchOnDescription: true,
    });
    if (chosen === undefined || chosen.pickKind === "status") return;
    if (chosen.pickKind === "file") {
      // The shared path: realpath containment, the secret-link refusal, dedup,
      // and a secret-shaped file attached unread (refused chip) — then reveal.
      const result = await attachEntry.attachFilePath(chosen.fsPath, ctl);
      if (result === "outside") {
        void window.showWarningMessage(
          `Nimbus: "${chosen.path}" resolves outside the workspace folder and was not attached.`,
        );
      } else if (result === "unresolved") {
        void window.showWarningMessage(
          `Nimbus: "${chosen.path}" could not be found and was not attached.`,
        );
      }
    } else {
      await attachIndexItem(ctl, chosen.item, chosen.snippet);
    }
  };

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
