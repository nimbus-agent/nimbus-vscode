// Related: ranked neighbours from the local index, and where each one leads.

import { join, relative, sep } from "node:path";
import type { RankedSearchItem } from "@nimbus-dev/client";
import { safeRepoPath } from "../../branch/safety.js";
import { sameFile } from "../../briefs/params.js";
import { errMsg } from "../../logging.js";
import { resolveContained } from "../../scm/contain-path.js";
import { lineFromIndex, type RowAction, urlAction } from "../row-actions.js";
import type { ContextSnapshot } from "../snapshot.js";
import {
  NEEDS_GATEWAY,
  SECTION_TITLES,
  type SignalDeps,
  type SignalRow,
  type SignalSection,
} from "./shapes.js";

/** Whether `target` sits below a directory holding its own `.git` under `realRoot`. */
async function inNestedCheckout(
  fs: { hasGitDir(dir: string): Promise<boolean> },
  realRoot: string,
  target: string,
): Promise<boolean> {
  const segments = relative(realRoot, target).split(sep);
  for (let k = 1; k < segments.length; k++) {
    if (await fs.hasGitDir(join(realRoot, ...segments.slice(0, k)))) return true;
  }
  return false;
}

/**
 * Where a Related item leads, or "drop" when it should not be listed at all.
 * An item with a file is code: it is listed only when the file is in THIS
 * repository — not another root in a multi-root window, and not a nested
 * checkout inside it, which is how `.claude/worktrees/<name>/…` copies arrive
 * (the index gives them this repository's root and a path beneath it). A
 * secret or unresolvable file is listed but never opened, and never falls back
 * to its link. An item without a file opens its link, if it is http(s).
 */
async function placeItem(
  i: RankedSearchItem,
  file: string | undefined,
  snapshot: ContextSnapshot,
  deps: SignalDeps,
): Promise<"drop" | { action?: RowAction }> {
  if (file === undefined) {
    const action = urlAction(i.canonicalUrl ?? i.url);
    return action === undefined ? {} : { action };
  }
  const root = snapshot.git?.repoRoot;
  const fs = deps.files;
  if (root === undefined || fs === undefined) return {};
  const realRoot = await fs.realpath(root);
  if (realRoot === undefined) return {};
  // An item that does not say which repository it came from is listed but
  // never opened: joining its path onto this repository would open whatever
  // file here happens to share that relative path.
  const itemRoot = i.rawMeta?.["repoRoot"];
  if (typeof itemRoot !== "string") return {};
  const realItemRoot = await fs.realpath(itemRoot);
  if (realItemRoot === undefined || !sameFile(realItemRoot, realRoot)) return "drop";
  const abs = safeRepoPath(root, file);
  if (abs === undefined) return "drop";
  const { where, target } = await resolveContained(fs.realpath, root, abs);
  if (where === "outside") return "drop";
  // A file no longer on disk here (a worktree removed since it was indexed,
  // a file deleted or moved) is dropped, not listed as a row that does
  // nothing: on a real install, stale worktree copies filled the section.
  if (where === "unresolved") return "drop";
  if (where !== "ok" || target === undefined) return {};
  // Checked on the resolved target, so a symlink into a nested checkout is
  // caught as surely as a direct path.
  if (await inNestedCheckout(fs, realRoot, target)) return "drop";
  const symbol = i.rawMeta?.["name"];
  return {
    action: {
      kind: "file",
      root,
      relPath: file,
      line: lineFromIndex(i.rawMeta?.["excerptStartLine"]),
      ...(typeof symbol === "string" && symbol.length > 0 ? { symbol } : {}),
    },
  };
}

// The file an item came from, when the Gateway recorded one. Typed as
// unknown because rawMeta is Record<string, unknown> — an index that stores
// something other than a string here must not throw.
function fileOf(i: RankedSearchItem): string | undefined {
  const raw = i.rawMeta?.["file"];
  return typeof raw === "string" ? raw : undefined;
}

// Self-exclusion, the version that actually fires. An item's `name` is a
// SYMBOL name ("runOpsCommand (function)"), never a repo-relative path, so the
// old `i.name !== snapshot.path` rule never matched anything and the panel
// filled with the open file's own symbols. rawMeta.file is the field that
// carries the path, compared against both projections of the open file since
// either can be the one the index used (rawMeta.file is REPO-root-relative,
// snapshot.path WORKSPACE-root-relative; they diverge in a git worktree or a
// monorepo package opened as a subfolder, and an exact comparison — not a
// suffix match — is what keeps two different files with a shared tail apart).
// The name comparison stays as a second rule for services that key an item by
// its path.
function isOpenFile(
  i: RankedSearchItem,
  file: string | undefined,
  snapshot: ContextSnapshot,
): boolean {
  if (file !== undefined && (file === snapshot.repoPath || file === snapshot.path)) return true;
  return i.name === snapshot.path;
}

// The index can hold several rows for one symbol (a re-index that did not
// supersede the old row, a duplicate chunk); one row per (name, file) does not
// waste the section.
//
// The fallback for an item with no file is its SERVICE, not "". The index
// really does return same-named rows with no file — five github_actions rows
// for one commit's re-runs, differing only by run id — and collapsing those is
// the point. An empty fallback would also collapse a Jira ticket and a Slack
// message that happen to share a title.
//
// "\u0000" as the separator, written as an escape and never as a raw byte: a
// name containing the separator must not be able to collide with a different
// (name, file) pair.
function relatedKey(i: RankedSearchItem, file: string | undefined): string {
  return `${i.name}\u0000${file ?? i.service}`;
}

async function relatedRows(
  items: readonly RankedSearchItem[],
  snapshot: ContextSnapshot,
  deps: SignalDeps,
): Promise<{ rows: SignalRow[]; dropped: number }> {
  const candidates = items
    .map((item) => ({ item, file: fileOf(item) }))
    .filter(({ item, file }) => !isOpenFile(item, file, snapshot));
  // placeItem only reads (realpath / .git probes), so the lookups run together;
  // the dedupe below still walks the results in rank order, so which duplicate
  // wins is unchanged.
  const places = await Promise.all(
    candidates.map(({ item, file }) => placeItem(item, file, snapshot, deps)),
  );
  const seen = new Set<string>();
  const rows: SignalRow[] = [];
  let dropped = 0;
  candidates.forEach(({ item: i, file }, idx) => {
    const key = relatedKey(i, file);
    if (seen.has(key)) return;
    const place = places[idx];
    if (place === undefined) return;
    if (place === "drop") {
      dropped += 1;
      return;
    }
    seen.add(key);
    rows.push({
      label: i.name,
      ...(i.service.length > 0 ? { detail: i.service } : {}),
      iconId: "file",
      ...(place.action === undefined ? {} : { action: place.action }),
    });
  });
  return { rows, dropped };
}

// Ranked neighbours from the LOCAL index. Reaches no model, exactly as Find
// related and the diagnostics' prior-occurrences search do; it still needs the
// Gateway socket, and is only ever as good as what has been indexed.
export async function relatedSection(
  snapshot: ContextSnapshot,
  deps: SignalDeps,
): Promise<SignalSection> {
  const base = { id: "related" as const, title: SECTION_TITLES.related };
  const query = snapshot.selection ?? snapshot.path;
  if (query === undefined) return { ...base, rows: [], empty: "No file open." };
  const client = deps.client();
  // transient: see blameSection's — a dropped socket is not this file's answer.
  if (client === undefined) return { ...base, rows: [], empty: NEEDS_GATEWAY, transient: true };
  try {
    const items = await client.searchRanked({ name: query, limit: deps.searchLimit() });
    const { rows, dropped } = await relatedRows(items, snapshot, deps);
    if (rows.length === 0) {
      // Hits that were all in another checkout (a worktree window, whose
      // items the index files under the main repository) or another root are
      // not "nothing related" — say why the list is empty.
      if (dropped > 0) {
        return {
          ...base,
          rows,
          empty:
            "The related items in the local index are in another checkout or repository, or no longer on disk, so they are not listed.",
        };
      }
      // Says what is true after the exclusion above: the index may well hold
      // this file, just nothing ELSE that ranks against it.
      return { ...base, rows, empty: "Nothing else in the local index looks related." };
    }
    return { ...base, rows };
  } catch (e: unknown) {
    // transient: see blameSection's catch — a dropped RPC should be retried,
    // not remembered as this line's answer.
    return {
      ...base,
      rows: [{ label: `Search unavailable: ${errMsg(e)}`, iconId: "error" }],
      transient: true,
    };
  }
}
