/**
 * Attaching an item from the local index to Ask: the secret-name refusal, the
 * snippet lookup and the reveal.
 */

import type { ChatController } from "../chat/chat-controller.js";
import { errMsg } from "../logging.js";
import { isSecretPath } from "../scm/diff.js";
import { buildIndexMetadataBlock, type IndexItem } from "../sidebar/index.js";
import type { ChatSession } from "./chat-session.js";
import type { Core } from "./core.js";

export function createIndexAttach(
  core: Core,
  chatPanelFactory: ChatSession["panels"],
): (
  ctl: ChatController,
  item: IndexItem,
  known: string,
  opts?: { preserveFocus?: boolean },
) => Promise<void> {
  const { window, settings, log, nimbus } = core;

  /** A named search for the item's snippet; `known` when it yields none. */
  const lookUpSnippet = async (item: IndexItem, known: string): Promise<string> => {
    const client = nimbus();
    if (client === undefined) return known;
    try {
      const hits = await client.searchRanked({ name: item.name, limit: settings.searchLimit() });
      const found = hits.find((h) => h.indexPrimaryKey === item.id)?.semanticSnippet;
      if (found !== undefined && found.trim().length > 0) return found;
    } catch (e) {
      log.warn(`attach index item: snippet lookup failed: ${errMsg(e)}`);
    }
    return known;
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
  return async (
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
    if (snippet.trim().length === 0) snippet = await lookUpSnippet(item, known);
    if (snippet.trim().length === 0) snippet = buildIndexMetadataBlock(item);
    ctl.attach({ kind: "index", itemId: item.id, name: item.name, service: item.service, snippet });
    // ensureChatController() only creates+reveals the panel on FIRST use; for
    // an already-open panel (the common case here — attaching implies a chat
    // already exists) it returns the cached controller with no reveal, so an
    // attach from a background tab group would otherwise look like nothing
    // happened.
    chatPanelFactory.current()?.reveal(opts);
  };
}
