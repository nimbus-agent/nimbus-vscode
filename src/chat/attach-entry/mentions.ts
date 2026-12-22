// `@` mentions: the composer's query answered from the workspace's files and the
// index, and the row the user picked attached. A query or an answer that is out
// of date is dropped.

import { errMsg } from "../../logging.js";
import type { IndexItem } from "../../sidebar/index.js";
import type { AttachEntryDeps, IndexHit } from "../attach-entry.js";
import type { IndexState, MentionItem } from "../chat-protocol.js";
import {
  MENTION_FILE_LIMIT,
  MENTION_INDEX_LIMIT,
  MENTION_INDEX_MIN_QUERY,
  MENTION_KEY_RE,
  MENTION_QUERY_MAX,
  rankFileCandidates,
} from "../mention.js";
import { lexicalRel, pathFor } from "./paths.js";

const FILE_LIST_TTL_MS = 30_000;

type StoredRow = { kind: "file"; rel: string } | { kind: "index"; hit: IndexHit };

/** What the mentions need from the attach path that owns them. */
export interface MentionHost {
  deps: AttachEntryDeps;
  /** Advanced when the conversation is reset. */
  epoch(): number;
  /** The active document, when it lies inside the root. */
  tracked(): string | undefined;
  attach(absPath: string): Promise<unknown>;
}

interface MentionState {
  highestSeq: number;
  stored: { seq: number; rows: Map<string, StoredRow> } | undefined;
  fileCache: { root: string; at: number; rels: string[] } | undefined;
}

/** Present and non-empty: the one test for an optional hit field, everywhere. */
function present(v: string | undefined): v is string {
  return v !== undefined && v !== "";
}

function describeHit(hit: IndexHit): string {
  return present(hit.itemType) ? `${hit.service} · ${hit.itemType}` : hit.service;
}

async function fileRels(
  deps: AttachEntryDeps,
  state: MentionState,
  root: string,
): Promise<string[]> {
  const now = deps.now();
  if (state.fileCache?.root === root && now - state.fileCache.at < FILE_LIST_TTL_MS) {
    return state.fileCache.rels;
  }
  const all = await deps.listFiles();
  const rels: string[] = [];
  for (const abs of all) {
    const rel = lexicalRel(root, abs);
    if (rel !== undefined) rels.push(rel);
  }
  state.fileCache = { root, at: now, rels };
  return rels;
}

async function searchMentionIndex(
  deps: AttachEntryDeps,
  query: string,
): Promise<{ indexState: IndexState; hits: readonly IndexHit[] }> {
  if (query.length < MENTION_INDEX_MIN_QUERY) return { indexState: "skipped", hits: [] };
  try {
    const r = await deps.searchRanked(query, MENTION_INDEX_LIMIT);
    if (r === undefined) return { indexState: "unavailable", hits: [] };
    return { indexState: "ok", hits: r.slice(0, MENTION_INDEX_LIMIT) };
  } catch (e) {
    deps.log.warn(`mention: index search failed: ${errMsg(e)}`);
    return { indexState: "unavailable", hits: [] };
  }
}

function buildMentionResults(
  seq: number,
  files: readonly string[],
  hits: readonly IndexHit[],
): { rows: Map<string, StoredRow>; items: MentionItem[] } {
  const rows = new Map<string, StoredRow>();
  const items: MentionItem[] = [];
  let n = 0;
  for (const rel of files) {
    const key = `m${seq}:${n++}`;
    rows.set(key, { kind: "file", rel });
    items.push({ key, kind: "file", label: rel, description: "" });
  }
  for (const hit of hits) {
    const key = `m${seq}:${n++}`;
    rows.set(key, { kind: "index", hit });
    items.push({ key, kind: "index", label: hit.name, description: describeHit(hit) });
  }
  return { rows, items };
}

async function mentionQuery(
  host: MentionHost,
  state: MentionState,
  seq: number,
  query: string,
): Promise<void> {
  const { deps } = host;
  if (!Number.isInteger(seq) || seq < 0 || seq < state.highestSeq) return;
  if (query.length > MENTION_QUERY_MAX) return;
  state.highestSeq = seq;
  const at = host.epoch();

  const root = deps.root();
  let files: string[] = [];
  if (root !== undefined) {
    try {
      const tracked = host.tracked();
      const activeRel = tracked === undefined ? undefined : lexicalRel(root, tracked);
      files = rankFileCandidates(
        await fileRels(deps, state, root),
        query,
        MENTION_FILE_LIMIT,
        activeRel,
      );
    } catch (e) {
      deps.log.warn(`mention: listing files failed: ${errMsg(e)}`);
    }
  }

  const { indexState, hits } = await searchMentionIndex(deps, query);
  if (at !== host.epoch() || seq !== state.highestSeq) return;
  const { rows, items } = buildMentionResults(seq, files, hits);
  state.stored = { seq, rows };
  deps.post({ type: "mentionResults", seq, items, indexState });
}

async function mentionPick(host: MentionHost, state: MentionState, key: string): Promise<void> {
  const { deps } = host;
  const row = MENTION_KEY_RE.test(key) ? state.stored?.rows.get(key) : undefined;
  if (row === undefined) {
    deps.log.debug(`mention: ignoring unknown or stale key ${key.slice(0, 40)}`);
    return;
  }
  if (row.kind === "file") {
    const root = deps.root();
    if (root === undefined) return;
    await host.attach(pathFor(root).join(root, row.rel));
    return;
  }
  const { hit } = row;
  const item: IndexItem = {
    id: hit.indexPrimaryKey,
    name: hit.name,
    service: hit.service,
    ...(present(hit.itemType) ? { itemType: hit.itemType } : {}),
    ...(present(hit.url) ? { url: hit.url } : {}),
  };
  await deps.attachIndexItem(item, hit.semanticSnippet ?? "");
}

export function createMentions(host: MentionHost): {
  query(seq: number, query: string): Promise<void>;
  pick(key: string): Promise<void>;
  reset(): void;
} {
  const state: MentionState = { highestSeq: -1, stored: undefined, fileCache: undefined };
  return {
    query: (seq, query) => mentionQuery(host, state, seq, query),
    pick: (key) => mentionPick(host, state, key),
    reset: () => {
      state.stored = undefined;
      state.highestSeq = -1;
    },
  };
}
