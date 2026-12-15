import { describe, expect, test } from "vitest";

import { createSettings } from "../../src/settings.js";
import type { WorkspaceApi } from "../../src/vscode-shim.js";

function makeWorkspace(values: Record<string, unknown>): WorkspaceApi {
  return {
    getConfiguration: () => ({
      get: <T>(key: string, dflt: T): T => {
        if (key in values) {
          return values[key] as T;
        }
        return dflt;
      },
    }),
    onDidChangeConfiguration: () => ({ dispose: () => undefined }),
    isTrusted: true,
    workspaceFolders: undefined,
    textDocuments: [],
    openTextDocument: () => Promise.reject(new Error("not implemented in test double")),
    findFiles: () => Promise.resolve([]),
  };
}

describe("Settings", () => {
  test("returns defaults when keys absent", () => {
    const s = createSettings(makeWorkspace({}));
    expect(s.socketPath()).toBe("");
    expect(s.autoStartGateway()).toBe(false);
    expect(s.statusBarPollMs()).toBe(30000);
    expect(s.transcriptHistoryLimit()).toBe(50);
    expect(s.askAgent()).toBe("");
    expect(s.agents()).toEqual([]);
    expect(s.quickAskPresets()).toEqual([]);
    expect(s.showEgressStatusBarBadge()).toBe(true);
    expect(s.showHoverBlame()).toBe(true);
    expect(s.showFlagHover()).toBe(true);
    expect(s.codeLensEnabled()).toBe(true);
    expect(s.hitlAlwaysModal()).toBe(false);
    expect(s.logLevel()).toBe("info");
    // The three that decide what leaves the machine, or what offers to. Their
    // DEFAULTS are the contract: secret files are skipped unless the user says
    // otherwise, and the proof trailer is opt-in — a default of `false` on the
    // first or `true` on the second would send something nobody asked to send.
    expect(s.scmSkipSecretFiles()).toBe(true);
    expect(s.scmEgressProofTrailer()).toBe(false);
    expect(s.showDiagnosticCodeActions()).toBe(true);
    expect(s.oncallShowStatusBarItem()).toBe(true);
  });

  test("the on-call chip setting reads nimbus.oncall.showStatusBarItem", () => {
    const s = createSettings(makeWorkspace({ "oncall.showStatusBarItem": false }));
    expect(s.oncallShowStatusBarItem()).toBe(false);
  });

  test("returns user-set values", () => {
    const s = createSettings(
      makeWorkspace({
        socketPath: "/run/nimbus-test/custom.sock",
        autoStartGateway: true,
        statusBarPollMs: 5000,
        transcriptHistoryLimit: 200,
        askAgent: "mainAgent",
        agents: [{ id: "a", label: "A" }],
        "quickAsk.presets": [{ label: "Test", prompt: "Write tests." }],
        "egress.showStatusBarBadge": false,
        "briefs.showHoverBlame": false,
        "scm.skipSecretFiles": false,
        "scm.egressProofTrailer": true,
        "diagnostics.showCodeActions": false,
        hitlAlwaysModal: true,
        logLevel: "debug",
      }),
    );
    expect(s.socketPath()).toBe("/run/nimbus-test/custom.sock");
    expect(s.autoStartGateway()).toBe(true);
    expect(s.statusBarPollMs()).toBe(5000);
    expect(s.transcriptHistoryLimit()).toBe(200);
    expect(s.askAgent()).toBe("mainAgent");
    expect(s.agents()).toEqual([{ id: "a", label: "A" }]);
    expect(s.quickAskPresets()).toEqual([{ label: "Test", prompt: "Write tests." }]);
    expect(s.showEgressStatusBarBadge()).toBe(false);
    expect(s.showHoverBlame()).toBe(false);
    expect(s.scmSkipSecretFiles()).toBe(false);
    expect(s.scmEgressProofTrailer()).toBe(true);
    expect(s.showDiagnosticCodeActions()).toBe(false);
    expect(s.hitlAlwaysModal()).toBe(true);
    expect(s.logLevel()).toBe("debug");
  });

  test("falls back to info for an unrecognized logLevel value", () => {
    const s = createSettings(makeWorkspace({ logLevel: "trace" }));
    expect(s.logLevel()).toBe("info");
  });

  test("defaultNamespace is empty by default", () => {
    const s = createSettings(makeWorkspace({}));
    expect(s.defaultNamespace()).toBe("");
  });

  test("defaultNamespace reads briefs.defaultNamespace", () => {
    const s = createSettings(makeWorkspace({ "briefs.defaultNamespace": "billing" }));
    expect(s.defaultNamespace()).toBe("billing");
  });

  // Hidden by default: a real Gateway reports every service it knows, most of
  // them never set up, and listing those as connectors is noise.
  test("showUnconfiguredConnectors is off by default and reads connectors.showUnconfigured", () => {
    expect(createSettings(makeWorkspace({})).showUnconfiguredConnectors()).toBe(false);
    const on = createSettings(makeWorkspace({ "connectors.showUnconfigured": true }));
    expect(on.showUnconfiguredConnectors()).toBe(true);
  });

  test("the Your branch settings default on, on and {} and read branch.*", () => {
    const off = createSettings(makeWorkspace({}));
    expect(off.branchShowStatusBarItem()).toBe(true);
    expect(off.branchNotifyBuildFinished()).toBe(true);
    expect(off.branchForgeHosts()).toEqual({});
    const set = createSettings(
      makeWorkspace({
        "branch.showStatusBarItem": false,
        "branch.notifyBuildFinished": false,
        "branch.forgeHosts": { "git.example.com": "gitlab" },
      }),
    );
    expect(set.branchShowStatusBarItem()).toBe(false);
    expect(set.branchNotifyBuildFinished()).toBe(false);
    expect(set.branchForgeHosts()).toEqual({ "git.example.com": "gitlab" });
  });

  test("branchForgeHosts treats a non-object value as no mapping", () => {
    for (const bad of [null, "github", ["x"], 3]) {
      expect(
        createSettings(makeWorkspace({ "branch.forgeHosts": bad })).branchForgeHosts(),
      ).toEqual({});
    }
  });

  test("searchLimit reads search.limit through the clamp, defaulting to 50", () => {
    expect(createSettings(makeWorkspace({})).searchLimit()).toBe(50);
    expect(createSettings(makeWorkspace({ "search.limit": 20 })).searchLimit()).toBe(20);
    expect(createSettings(makeWorkspace({ "search.limit": 9_999 })).searchLimit()).toBe(500);
  });

  test("contextEnabled is on by default and reads context.enabled", () => {
    expect(createSettings(makeWorkspace({})).contextEnabled()).toBe(true);
    expect(createSettings(makeWorkspace({ "context.enabled": false })).contextEnabled()).toBe(
      false,
    );
  });

  test("codeLensEnabled follows a configured false", () => {
    expect(createSettings(makeWorkspace({ "codeLens.enabled": false })).codeLensEnabled()).toBe(
      false,
    );
  });
});
