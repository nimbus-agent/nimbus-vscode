// The attachments of the current conversation: the set, the chips that
// preview it, and the prompt it resolves to.

import {
  type AttachedContext,
  type Attachment,
  buildAttachedContext,
  type ResolvedAttachment,
} from "../attachments.js";
import type { ExtensionToWebview } from "../chat-protocol.js";

export interface AttachmentTrayDeps {
  post(m: ExtensionToWebview): void;
  /** Reads a repo-relative path, or undefined when it cannot be read. */
  readFile(path: string): string | undefined;
  onChanged(): void;
}

export interface AttachmentTray {
  /** Puts the set into the turn being sent and returns its prompt. */
  send(input: string): TurnAttachments;
  /** Drops every attachment and posts the now-empty set. */
  clear(): void;
  /** Returns false (changing nothing) for a duplicate file path or index item. */
  attach(attachment: Attachment): boolean;
  detach(id: string): void;
  attachments(): readonly Attachment[];
}

export interface TurnAttachments {
  prompt: string;
  /** A turn manifest was posted and needs retracting if the send fails. */
  posted: boolean;
}

// The one place a ResolvedAttachment becomes a wire chip, shared by the
// "attachments" (with id) and "turnAttachments" (without) posts below, so
// there is exactly one mapping to keep in sync with AttachmentOutcome.
function wireChipFields(c: ResolvedAttachment): {
  label: string;
  detail: string;
  state: ResolvedAttachment["outcome"]["state"];
  chars: number;
} {
  return {
    label: c.label,
    detail: c.detail,
    state: c.outcome.state,
    chars: c.outcome.state === "refused" ? 0 : c.outcome.chars,
  };
}

function sameThing(a: Attachment, b: Attachment): boolean {
  return (
    (a.kind === "file" && b.kind === "file" && b.path === a.path) ||
    (a.kind === "index" && b.kind === "index" && b.itemId === a.itemId)
  );
}

export function createAttachmentTray(deps: AttachmentTrayDeps): AttachmentTray {
  // Session-scoped, not turn-scoped: "now explain the other half" is the normal
  // second question, so a turn must not consume its own context.
  const attached = new Map<string, Attachment>();
  let attachSeq = 0;
  const post = (m: ExtensionToWebview): void => deps.post(m);

  // Posts an "attachments" message from an ALREADY-BUILT AttachedContext, so a
  // caller that just resolved `built` for the prompt can reuse that exact
  // traversal for the preview instead of triggering a second, possibly
  // divergent read of the same files. `entries` must be the same
  // attached-map snapshot `built` was built from (same order), since the id
  // lookup below zips by identity against it.
  const postAttachmentsFrom = (
    built: AttachedContext,
    entries: ReadonlyArray<readonly [string, Attachment]>,
    provisional: boolean,
  ): void => {
    // Zip by IDENTITY, not by index. Index alignment holds only while
    // buildAttachedContext returns exactly one chip per input in order — true
    // today, and a silent mis-mapping tomorrow if it ever filters. A chip whose
    // id belongs to a different attachment means the remove button deletes the
    // wrong one, which is the kind of bug nobody suspects the zip for.
    post({
      type: "attachments",
      provisional,
      totalChars: built.totalChars,
      chips: built.chips.map((c) => ({
        id: entries.find(([, a]) => a === c.attachment)?.[0] ?? "",
        ...wireChipFields(c),
      })),
    });
  };

  // Attach/detach have no already-built context to reuse: build one from the
  // live attachment set and post it.
  const postAttachments = (provisional: boolean): void => {
    const entries = [...attached.entries()];
    const built = buildAttachedContext(
      entries.map(([, a]) => a),
      deps.readFile,
    );
    postAttachmentsFrom(built, entries, provisional);
  };

  const changed = (): void => {
    postAttachments(true);
    deps.onChanged();
  };

  return {
    send(input) {
      // Resolve now, not at attach time, so a file edited since attaching sends
      // what the user is actually looking at. The manifest is posted BEFORE the
      // request goes out: the composer is this surface's pre-flight preview, so
      // it must show the resolved bytes rather than a stale estimate.
      //
      // ONE traversal for the prompt, the resolved-chip post, the permanent
      // turn record, and the provisional-chip post below — reusing `built`
      // and `entries` throughout (nothing attaches/detaches synchronously in
      // between) is what keeps the chips from drifting from the bytes that
      // actually leave: a second call to buildAttachedContext here could
      // re-read a file that changed between the two reads.
      const entries = [...attached.entries()];
      const built = buildAttachedContext(
        entries.map(([, a]) => a),
        deps.readFile,
      );
      if (built.chips.length > 0) {
        postAttachmentsFrom(built, entries, false);
        post({
          type: "turnAttachments",
          chips: built.chips.map(wireChipFields),
        });
      }
      // The resolved numbers belong to the turn just sent, and the turn keeps
      // them. For the composer they are already history: the attachments carry
      // into the follow-up, where they will be re-read, so anything shown now
      // is an estimate again. Posting this here rather than on stream-end keeps
      // it in the same tick as the send, so the chips never visibly flicker.
      const posted = built.chips.length > 0;
      if (posted) postAttachmentsFrom(built, entries, true);
      return {
        prompt: built.blocks.length > 0 ? `${built.blocks}\n${input}` : input,
        posted,
      };
    },
    clear() {
      attached.clear();
      changed();
    },
    attach(attachment) {
      for (const existing of attached.values()) {
        if (sameThing(attachment, existing)) return false;
      }
      attachSeq += 1;
      attached.set(`a${attachSeq}`, attachment);
      changed();
      return true;
    },
    detach(id) {
      // An unknown id changes nothing, so it posts nothing and fires no hook.
      if (!attached.delete(id)) return;
      changed();
    },
    attachments: () => [...attached.values()],
  };
}
