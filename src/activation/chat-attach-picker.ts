/**
 * The Attach picker: workspace files and local-index hits in one Quick Pick.
 */

import type { createAttachEntry } from "../chat/attach-entry.js";
import { toRepoRelative } from "../chat/attachment-paths.js";
import type { ChatController } from "../chat/chat-controller.js";
import { errMsg } from "../logging.js";
import type { IndexItem } from "../sidebar/index.js";
import { ATTACH_FILE_EXCLUDE } from "./attach-exclude.js";
import type { ChatSession } from "./chat-session.js";
import type { Core } from "./core.js";

export function createAttachPicker(deps: {
  core: Core;
  ensureChatController: ChatSession["ensure"];
  workspaceRoot: () => string | undefined;
  attachEntry: ReturnType<typeof createAttachEntry>;
  attachIndexItem: (ctl: ChatController, item: IndexItem, known: string) => Promise<void>;
}): () => Promise<void> {
  const { core, ensureChatController, workspaceRoot, attachEntry, attachIndexItem } = deps;
  const { window, workspace, settings, log, nimbus } = core;

  // service · itemType, so a same-named hit from two services (or a doc vs a
  // PR of the same title) is never ambiguous in the list — and so
  // matchOnDescription actually has something to match against.
  const describeIndexItem = (item: IndexItem): string =>
    item.itemType !== undefined ? `${item.service} · ${item.itemType}` : item.service;

  // Degraded-state row: distinct from an empty `indexItems` (the index
  // genuinely has nothing for this workspace, which needs no explanation)
  // versus the index being unreachable altogether.
  const unavailable = (description: string) => ({
    indexItems: [],
    statusItems: [
      { label: "$(warning) Index unavailable", description, pickKind: "status" as const },
    ],
  });
  const indexRows = async () => {
    const client = nimbus();
    if (client === undefined) {
      return unavailable("Nimbus is not connected to the Gateway — showing files only");
    }
    try {
      const hits = await client.searchRanked({ limit: settings.searchLimit() });
      const indexItems = hits.map((h) => {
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
      return { indexItems, statusItems: [] };
    } catch (e) {
      log.warn(`attach picker: index unavailable: ${errMsg(e)}`);
      return unavailable("The local index could not be reached — showing files only");
    }
  };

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
    const { indexItems, statusItems } = await indexRows();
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

  return attachPicker;
}
