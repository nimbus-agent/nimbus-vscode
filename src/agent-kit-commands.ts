import {
  AGENT_KIT_COMMAND,
  type AgentKitState,
  agentKitMessage,
  agentKitState,
} from "./agent-kit.js";
import { errMsg, type Logger } from "./logging.js";
import type { MementoLike, WindowApi } from "./vscode-shim.js";

/**
 * The one-time agent-kit hint and *Check Agent Kit*. Reads nothing itself:
 * the file read, the terminal and the workspace facts come in as deps.
 */

/** Set in workspaceState by *Not for This Workspace*, in globalState by *Never*. */
export const HINT_DISMISSED_KEY = "nimbus.agentKit.hintDismissed";

/** `.vscode/mcp.json` as read from folder 0. */
export type McpJsonRead =
  | { kind: "missing" }
  | { kind: "text"; text: string }
  | { kind: "unreadable" };

const OPEN_IN_TERMINAL = "Open in Terminal";
const NOT_FOR_WORKSPACE = "Not for This Workspace";
const NEVER = "Never";

export interface AgentKitDeps {
  window: Pick<WindowApi, "showInformationMessage">;
  readMcpJson(): Promise<McpJsonRead>;
  /** Folder 0, or undefined when no folder is open. */
  folder(): { name: string; multiRoot: boolean } | undefined;
  isTrusted(): boolean;
  isConnected(): boolean;
  workspaceState: MementoLike;
  globalState: MementoLike;
  openTerminalWithCommand(cmd: string): void;
  log: Logger;
}

function stateOf(read: McpJsonRead): AgentKitState {
  switch (read.kind) {
    case "missing":
      return agentKitState(undefined);
    case "text":
      return agentKitState(read.text);
    case "unreadable":
      return "unreadable";
  }
}

export function createAgentKit(deps: AgentKitDeps): {
  maybeHint(): Promise<void>;
  check(): Promise<void>;
} {
  // Set only once a check has actually run while connected and trusted, so a
  // first connect in an untrusted workspace leaves the hint for the trust grant.
  let hintRan = false;

  const dismissed = (): boolean =>
    deps.workspaceState.get<boolean>(HINT_DISMISSED_KEY) === true ||
    deps.globalState.get<boolean>(HINT_DISMISSED_KEY) === true;

  const messageFor = (
    state: AgentKitState,
    folder: { name: string; multiRoot: boolean },
    restricted: boolean,
  ): string =>
    agentKitMessage(
      state,
      folder.multiRoot ? { folderName: folder.name, restricted } : { restricted },
    );

  const readState = async (): Promise<AgentKitState> => {
    try {
      return stateOf(await deps.readMcpJson());
    } catch (e) {
      deps.log.warn(`agent-kit: reading .vscode/mcp.json failed: ${errMsg(e)}`);
      return "unreadable";
    }
  };

  const maybeHint = async (): Promise<void> => {
    if (!deps.isConnected()) return;
    const folder = deps.folder();
    if (folder === undefined || !deps.isTrusted()) return;
    if (hintRan || dismissed()) return;
    // Before the await, so a connect and a trust grant arriving together read once.
    hintRan = true;
    const state = await readState();
    deps.log.debug(`agent-kit: hint check found "${state}"`);
    if (state !== "absent" && state !== "drifted") return;
    const choice = await deps.window.showInformationMessage(
      messageFor(state, folder, false),
      {},
      OPEN_IN_TERMINAL,
      NOT_FOR_WORKSPACE,
      NEVER,
    );
    if (choice === OPEN_IN_TERMINAL) deps.openTerminalWithCommand(AGENT_KIT_COMMAND);
    else if (choice === NOT_FOR_WORKSPACE)
      await deps.workspaceState.update(HINT_DISMISSED_KEY, true);
    else if (choice === NEVER) await deps.globalState.update(HINT_DISMISSED_KEY, true);
  };

  // The dismiss buttons belong to the unsolicited hint; a check the user asked
  // for offers only the terminal, and only where setting it up is allowed.
  const check = async (): Promise<void> => {
    const folder = deps.folder();
    if (folder === undefined) {
      await deps.window.showInformationMessage("Open a folder first.", {});
      return;
    }
    const restricted = !deps.isTrusted();
    const state = await readState();
    const message = messageFor(state, folder, restricted);
    if ((state === "absent" || state === "drifted") && !restricted) {
      const choice = await deps.window.showInformationMessage(message, {}, OPEN_IN_TERMINAL);
      if (choice === OPEN_IN_TERMINAL) deps.openTerminalWithCommand(AGENT_KIT_COMMAND);
      return;
    }
    await deps.window.showInformationMessage(message, {});
  };

  return { maybeHint, check };
}
