import { clampSearchLimit } from "./search.js";
import type { WorkspaceApi } from "./vscode-shim.js";

export type LogLevel = "error" | "warn" | "info" | "debug";

export interface Settings {
  socketPath(): string;
  autoStartGateway(): boolean;
  statusBarPollMs(): number;
  transcriptHistoryLimit(): number;
  searchLimit(): number;
  askAgent(): string;
  agents(): unknown;
  quickAskPresets(): unknown;
  scmSkipSecretFiles(): boolean;
  scmEgressProofTrailer(): boolean;
  showEgressStatusBarBadge(): boolean;
  contextEnabled(): boolean;
  showHoverBlame(): boolean;
  showFlagHover(): boolean;
  defaultNamespace(): string;
  showDiagnosticCodeActions(): boolean;
  codeLensEnabled(): boolean;
  showUnconfiguredConnectors(): boolean;
  branchShowStatusBarItem(): boolean;
  branchNotifyBuildFinished(): boolean;
  /** host → forge id; validated by `parseRemote`, so the raw object is passed through. */
  branchForgeHosts(): Record<string, unknown>;
  oncallShowStatusBarItem(): boolean;
  approvalsShowStatusBarItem(): boolean;
  approvalsNotify(): boolean;
  briefingNotify(): boolean;
  hitlAlwaysModal(): boolean;
  logLevel(): LogLevel;
}

export function createSettings(workspace: WorkspaceApi): Settings {
  const cfg = (): { get<T>(k: string, d: T): T } => workspace.getConfiguration("nimbus");
  return {
    socketPath: () => cfg().get<string>("socketPath", ""),
    autoStartGateway: () => cfg().get<boolean>("autoStartGateway", false),
    statusBarPollMs: () => cfg().get<number>("statusBarPollMs", 30000),
    transcriptHistoryLimit: () => cfg().get<number>("transcriptHistoryLimit", 50),
    searchLimit: () => clampSearchLimit(cfg().get<number>("search.limit", 50)),
    askAgent: () => cfg().get<string>("askAgent", ""),
    agents: () => cfg().get<unknown>("agents", []),
    quickAskPresets: () => cfg().get<unknown>("quickAsk.presets", []),
    scmSkipSecretFiles: () => cfg().get<boolean>("scm.skipSecretFiles", true),
    scmEgressProofTrailer: () => cfg().get<boolean>("scm.egressProofTrailer", false),
    showEgressStatusBarBadge: () => cfg().get<boolean>("egress.showStatusBarBadge", true),
    contextEnabled: () => cfg().get<boolean>("context.enabled", true),
    showHoverBlame: () => cfg().get<boolean>("briefs.showHoverBlame", true),
    showFlagHover: () => cfg().get<boolean>("flags.showHover", true),
    defaultNamespace: () => cfg().get<string>("briefs.defaultNamespace", ""),
    showDiagnosticCodeActions: () => cfg().get<boolean>("diagnostics.showCodeActions", true),
    codeLensEnabled: () => cfg().get<boolean>("codeLens.enabled", true),
    showUnconfiguredConnectors: () => cfg().get<boolean>("connectors.showUnconfigured", false),
    branchShowStatusBarItem: () => cfg().get<boolean>("branch.showStatusBarItem", true),
    branchNotifyBuildFinished: () => cfg().get<boolean>("branch.notifyBuildFinished", true),
    oncallShowStatusBarItem: () => cfg().get<boolean>("oncall.showStatusBarItem", true),
    approvalsShowStatusBarItem: () => cfg().get<boolean>("approvals.showStatusBarItem", true),
    approvalsNotify: () => cfg().get<boolean>("approvals.notify", true),
    briefingNotify: () => cfg().get<boolean>("briefing.notify", false),
    branchForgeHosts: () => {
      const v = cfg().get<unknown>("branch.forgeHosts", {});
      return typeof v === "object" && v !== null && !Array.isArray(v)
        ? (v as Record<string, unknown>)
        : {};
    },
    hitlAlwaysModal: () => cfg().get<boolean>("hitlAlwaysModal", false),
    logLevel: () => {
      const lvl = cfg().get<string>("logLevel", "info");
      if (lvl === "error" || lvl === "warn" || lvl === "info" || lvl === "debug") return lvl;
      return "info";
    },
  };
}
