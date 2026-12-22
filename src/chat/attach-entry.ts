// The shared attach path, plus the host side of every quick entry point into
// Ask: `@` mentions, the suggested chip for the active file, and files dropped
// on the composer. Host-only (it uses node:path) but never imports `vscode`:
// every editor or disk touch arrives through AttachEntryDeps.

import type { Logger } from "../logging.js";
import { isSecretPath } from "../scm/diff.js";
import type { IndexItem } from "../sidebar/index.js";
import { createMentions } from "./attach-entry/mentions.js";
import { isInsideRel, lexicalRel, pathFor, toSlash } from "./attach-entry/paths.js";
import type { Attachment } from "./attachments.js";
import type { ExtensionToWebview } from "./chat-protocol.js";
import { checkDropUri, type DropSkip, describeSkips } from "./drop.js";

export type AttachFileResult =
  | "attached"
  | "duplicate"
  | "secret-target"
  | "outside"
  | "unresolved"
  | "no-folder"
  | "folder"
  | "no-controller"
  /** A reset (New Conversation, a resumed session, the panel closing) ran during the attach. */
  | "superseded";

export interface ControllerLike {
  attach(a: Attachment): boolean;
  attachments(): readonly Attachment[];
}

export type DropEntry = { scheme: string; authority: string; fsPath: string } | "invalid";

export type IndexHit = {
  indexPrimaryKey: string;
  name: string;
  service: string;
  itemType?: string;
  url?: string;
  semanticSnippet?: string;
};

export interface AttachEntryDeps {
  /** Folder 0's fsPath. */
  root(): string | undefined;
  /** undefined on any error. */
  realpath(p: string): Promise<string | undefined>;
  /** false on any error. */
  isDirectory(p: string): Promise<boolean>;
  /** Absolute paths across all folders; only folder 0's are kept. */
  listFiles(): Promise<string[]>;
  cacheFile(repoRelative: string): Promise<void>;
  /** ensureChatController(); undefined = can't attach (the user was already told). */
  controller(): ControllerLike | undefined;
  /** The current controller's file paths, [] when there is no panel; never creates one. */
  attachedPaths(): readonly string[];
  reveal(opts?: { preserveFocus?: boolean }): void;
  attachIndexItem(item: IndexItem, snippet: string): Promise<void>;
  /** undefined = disconnected. */
  searchRanked(query: string, limit: number): Promise<readonly IndexHit[] | undefined>;
  post(msg: Extract<ExtensionToWebview, { type: "mentionResults" | "suggestion" }>): void;
  warn(message: string): void;
  info(message: string): void;
  log: Logger;
  now(): number;
}

export interface AttachEntry {
  attachFilePath(absPath: string, ctl?: ControllerLike): Promise<AttachFileResult>;
  mentionQuery(seq: number, query: string): Promise<void>;
  mentionPick(key: string): Promise<void>;
  /** Calls postSuggestion(); a path outside the root clears the suggestion. */
  setActiveEditor(absPath: string): void;
  /** Clears and posts if it was the tracked document. */
  documentClosed(absPath: string): void;
  postSuggestion(): void;
  acceptSuggestion(gen: number): Promise<void>;
  dropFiles(entries: readonly DropEntry[]): Promise<void>;
  reset(): void;
}

function partitionDropEntries(
  entries: readonly DropEntry[],
  root: string | undefined,
): { accepted: string[]; skips: DropSkip[] } {
  const skips: DropSkip[] = [];
  const accepted: string[] = [];
  for (const entry of entries) {
    if (entry === "invalid") {
      skips.push("not-file");
      continue;
    }
    const check = checkDropUri(entry, root);
    if (check.ok) accepted.push(entry.fsPath);
    else skips.push(check.reason);
  }
  return { accepted, skips };
}

function attachResultToSkip(result: AttachFileResult): DropSkip | undefined {
  if (result === "outside" || result === "unresolved") return "outside";
  if (result === "folder") return "folder";
  if (result === "no-folder") return "no-folder";
  // "secret-target" was already warned about; "duplicate" is not a skip.
  return undefined;
}

export function createAttachEntry(deps: AttachEntryDeps): AttachEntry {
  let tracked: string | undefined;
  let gen = 0;
  // Advanced by reset(). Every operation captures it before its first await
  // and commits nothing if it moved: a reset clears the conversation's
  // attachments (and, on a closed panel, the webview's seq numbering), so
  // work begun before it belongs to a conversation that is gone.
  let epoch = 0;

  async function attachFilePath(
    absPath: string,
    given?: ControllerLike,
  ): Promise<AttachFileResult> {
    const root = deps.root();
    if (root === undefined) return "no-folder";
    const ctl = given ?? deps.controller();
    if (ctl === undefined) return "no-controller";
    const at = epoch;
    const realRoot = await deps.realpath(root);
    const target = await deps.realpath(absPath);
    if (realRoot === undefined || target === undefined) return "unresolved";
    const p = pathFor(root);
    const realRel = p.relative(realRoot, target);
    if (realRel === "") return "folder";
    if (!isInsideRel(p, realRel)) return "outside";
    if (await deps.isDirectory(target)) return "folder";
    const lexRel = toSlash(p.relative(root, absPath));
    if (isSecretPath(realRel) !== isSecretPath(lexRel)) {
      deps.warn(
        `Nimbus: "${lexRel}" is a link involving a file that may hold a secret and was not attached.`,
      );
      return "secret-target";
    }
    // The attachment is identified by the RESOLVED path, not the one picked.
    // The file is re-read by this path at every send, long after this check,
    // and the containment proven here holds for the target only: keyed by the
    // link, a link retargeted after attach would send whatever it then points
    // at, outside folder 0 included. The cost: unsaved edits in an editor open
    // on the link itself are not sent (the target's own buffer and disk are),
    // and a link and its target attach once, as one file.
    const rel = toSlash(realRel);
    if (ctl.attachments().some((a) => a.kind === "file" && a.path === rel)) {
      deps.reveal();
      return "duplicate";
    }
    if (at !== epoch) return "superseded";
    // A secret-shaped file is attached unread: the assembler refuses it as
    // `possible secret · not sent`, so the user sees why rather than nothing.
    if (!isSecretPath(rel)) await deps.cacheFile(rel);
    if (at !== epoch) return "superseded";
    const added = ctl.attach({ kind: "file", path: rel });
    deps.reveal();
    return added ? "attached" : "duplicate";
  }

  const mentions = createMentions({
    deps,
    epoch: () => epoch,
    tracked: () => tracked,
    attach: (absPath) => attachFilePath(absPath),
  });

  function postSuggestion(): void {
    gen++;
    const root = deps.root();
    const label =
      tracked !== undefined && root !== undefined ? lexicalRel(root, tracked) : undefined;
    if (label === undefined || deps.attachedPaths().includes(label)) {
      deps.post({ type: "suggestion", gen });
    } else {
      deps.post({ type: "suggestion", gen, chip: { label } });
    }
  }

  function setActiveEditor(absPath: string): void {
    const root = deps.root();
    tracked = root !== undefined && lexicalRel(root, absPath) !== undefined ? absPath : undefined;
    postSuggestion();
  }

  function documentClosed(absPath: string): void {
    if (tracked === undefined || tracked !== absPath) return;
    tracked = undefined;
    postSuggestion();
  }

  async function acceptSuggestion(g: number): Promise<void> {
    if (g !== gen) {
      postSuggestion();
      return;
    }
    if (tracked === undefined) return;
    await attachFilePath(tracked);
  }

  async function dropFiles(entries: readonly DropEntry[]): Promise<void> {
    const { accepted, skips } = partitionDropEntries(entries, deps.root());
    if (accepted.length > 0) {
      const ctl = deps.controller();
      if (ctl === undefined) return;
      const at = epoch;
      for (const fsPath of accepted) {
        if (at !== epoch) return;
        const skip = attachResultToSkip(await attachFilePath(fsPath, ctl));
        if (skip !== undefined) skips.push(skip);
      }
    }
    const summary = describeSkips(skips);
    if (summary !== undefined) deps.info(summary);
  }

  function reset(): void {
    epoch++;
    mentions.reset();
  }

  return {
    attachFilePath,
    mentionQuery: mentions.query,
    mentionPick: mentions.pick,
    setActiveEditor,
    documentClosed,
    postSuggestion,
    acceptSuggestion,
    dropFiles,
    reset,
  };
}
