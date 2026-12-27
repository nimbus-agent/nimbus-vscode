// What a secret scan covers, and what a source costs to scan. Pure: no `vscode`.

import type { ConnectorSyncStatus, SecurityFinding, SecurityScanParams } from "@nimbus-dev/client";
import { codeUnitCompare } from "../services/repo-urn.js";

export type ScanScope =
  | { kind: "code" }
  /** One folder's indexed code. `root` is absolute and only ever sent; `name` is what is shown. */
  | { kind: "folder"; root: string; name: string }
  | { kind: "source"; service: string; items: number }
  | { kind: "all" };

/** The request for a scope. `extended` is never sent: nimbus.toml's `[security]` decides the tier. */
export function scopeParams(s: ScanScope): SecurityScanParams {
  switch (s.kind) {
    case "code":
      return { service: "filesystem" };
    case "folder":
      return { root: s.root };
    case "source":
      return { service: s.service };
    case "all":
      return {};
  }
}

export function scopeLabel(s: ScanScope): string {
  switch (s.kind) {
    case "code":
      return "code (filesystem)";
    case "folder":
      return `folder ${s.name}`;
    case "source":
      return s.service;
    case "all":
      return "everything indexed";
  }
}

/** A window folder as a scope, named by its last path segment. */
export function folderScope(root: string): ScanScope {
  const segments = root.split(/[\\/]/).filter((part) => part !== "");
  const name = segments.at(-1) ?? root;
  return { kind: "folder", root, name };
}

/**
 * The scope a scan really had. A Gateway that ignored `root` scanned everything
 * and echoes none, so its result must not be shown as the folder's.
 */
export function scannedScope(asked: ScanScope, outcome: { root?: string }): ScanScope {
  return asked.kind === "folder" && outcome.root === undefined ? { kind: "all" } : asked;
}

/**
 * Said instead of "no likely secrets" when a finished folder scan had nothing
 * to read: an index with no code from the folder says nothing about it.
 */
export function nothingIndexed(
  scope: ScanScope,
  outcome: { items_scanned: number; cancelled?: true },
): string | undefined {
  if (scope.kind !== "folder" || outcome.items_scanned > 0 || outcome.cancelled === true) {
    return undefined;
  }
  return `Nimbus holds no indexed code in ${scope.name}, so nothing was scanned.`;
}

/** One scope per connector that has ever worked, by `serviceId`. */
export function sourceScopes(rows: readonly ConnectorSyncStatus[]): ScanScope[] {
  return rows
    .filter((r) => r.lastSyncAt !== null || r.itemCount > 0)
    .map((r): ScanScope => ({ kind: "source", service: r.serviceId, items: r.itemCount }))
    .sort((a, b) =>
      codeUnitCompare(a.kind === "source" ? a.service : "", b.kind === "source" ? b.service : ""),
    );
}

export type ScanFinding = Omit<SecurityFinding, "context_snippet">;

/** Copies the named fields only, so `context_snippet` and any pass-through key are dropped. */
export function dropSnippets(findings: readonly SecurityFinding[]): ScanFinding[] {
  return findings.map((f) => ({
    item_id: f.item_id,
    service: f.service,
    type: f.type,
    title: f.title,
    pattern_name: f.pattern_name,
    pattern_category: f.pattern_category,
    match_redacted: f.match_redacted,
    match_offset: f.match_offset,
    modified_at_ms: f.modified_at_ms,
    url: f.url,
    fingerprint: f.fingerprint,
    external_id: f.external_id,
    ...(f.line === undefined ? {} : { line: f.line }),
    blame:
      f.blame === null
        ? null
        : {
            commit_sha: f.blame.commit_sha,
            author_name: f.blame.author_name,
            author_email: f.blame.author_email,
            author_time_ms: f.blame.author_time_ms,
          },
  }));
}
