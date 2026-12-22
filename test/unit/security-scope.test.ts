import type { ConnectorSyncStatus, SecurityFinding } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import {
  dropSnippets,
  folderScope,
  nothingIndexed,
  scannedScope,
  scopeLabel,
  scopeParams,
  sourceScopes,
} from "../../src/security/scope.js";

function row(serviceId: string, lastSyncAt: number | null, itemCount: number): ConnectorSyncStatus {
  return {
    serviceId,
    status: "ok",
    lastSyncAt,
    nextSyncAt: null,
    intervalMs: 1000,
    itemCount,
    lastError: null,
    consecutiveFailures: 0,
    depth: "full",
    enabled: true,
  };
}

describe("scope", () => {
  it("builds params per kind and never sends extended", () => {
    expect(scopeParams({ kind: "code" })).toEqual({ service: "filesystem" });
    expect(scopeParams({ kind: "source", service: "github", items: 3 })).toEqual({
      service: "github",
    });
    expect(scopeParams({ kind: "all" })).toEqual({});
    for (const s of [
      { kind: "code" },
      { kind: "source", service: "x", items: 1 },
      { kind: "all" },
    ] as const) {
      expect(Object.hasOwn(scopeParams(s), "extended")).toBe(false);
    }
  });
  it("labels", () => {
    expect(scopeLabel({ kind: "code" })).toBe("code (filesystem)");
    expect(scopeLabel({ kind: "source", service: "github", items: 1 })).toBe("github");
    expect(scopeLabel({ kind: "all" })).toBe("everything indexed");
  });
  it("a folder is sent as its path and shown by its name alone", () => {
    for (const root of ["/w/repo", "/w/repo/", "C:\\w\\repo", "C:\\w\\repo\\"]) {
      const s = folderScope(root);
      expect(scopeParams(s)).toEqual({ root });
      expect(scopeLabel(s)).toBe("folder repo");
    }
    expect(scopeLabel(folderScope("/"))).toBe("folder /");
  });
  it("a scan whose outcome echoes no root was not the folder's", () => {
    const s = folderScope("/w/repo");
    expect(scannedScope(s, { root: "/w/repo" })).toBe(s);
    expect(scannedScope(s, {})).toEqual({ kind: "all" });
    expect(scannedScope({ kind: "code" }, {})).toEqual({ kind: "code" });
  });
  it("only a finished folder scan of nothing says nothing is indexed", () => {
    const s = folderScope("/w/repo");
    expect(nothingIndexed(s, { items_scanned: 0 })).toBe(
      "Nimbus holds no indexed code in repo, so nothing was scanned.",
    );
    expect(nothingIndexed(s, { items_scanned: 1 })).toBeUndefined();
    expect(nothingIndexed(s, { items_scanned: 0, cancelled: true })).toBeUndefined();
    expect(nothingIndexed({ kind: "code" }, { items_scanned: 0 })).toBeUndefined();
  });
  it("keeps only connectors that have ever worked, sorted by id", () => {
    const got = sourceScopes([row("z", 5, 0), row("never", null, 0), row("a", null, 2)]);
    expect(got).toEqual([
      { kind: "source", service: "a", items: 2 },
      { kind: "source", service: "z", items: 0 },
    ]);
  });
  it("dropSnippets drops the snippet and unknown keys", () => {
    const f = {
      item_id: "i",
      service: "s",
      type: "t",
      title: "T",
      pattern_name: "p",
      pattern_category: "token",
      match_redacted: "abcd…wxyz",
      match_offset: 1,
      context_snippet: "SNIPPET-SENTINEL",
      modified_at_ms: 1,
      url: null,
      fingerprint: "fp",
      external_id: "e",
      blame: null,
      extra: "SNIPPET-SENTINEL",
    } as SecurityFinding;
    const out = dropSnippets([f]);
    expect(JSON.stringify(out)).not.toContain("SNIPPET-SENTINEL");
    expect(out[0]?.title).toBe("T");
  });
});
