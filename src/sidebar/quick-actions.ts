import type { CommandsApi, QuickPickItemLike, WindowApi } from "../vscode-shim.js";

interface QuickAction extends QuickPickItemLike {
  readonly command: string;
}

// Status-bar quick menu (design surface #7). Phase 1 lists only the actions
// whose commands already exist; later phases append View Audit / Run Agent /
// SQL as those surfaces land. Codicons in the labels render in the Quick Pick.
const ACTIONS: readonly QuickAction[] = [
  {
    label: "$(comment-discussion) Ask",
    description: "Ask Nimbus a question",
    command: "nimbus.ask",
  },
  { label: "$(search) Search", description: "Search the local index", command: "nimbus.search" },
  {
    label: "$(sync) Reconnect",
    description: "Reconnect to the Gateway",
    command: "nimbus.reconnect",
  },
  {
    label: "$(output) Logs",
    description: "Show the Nimbus output channel",
    command: "nimbus.openLogs",
  },
];

export interface QuickActionsMenu {
  show(): Promise<void>;
}

// The one entry that depends on state: it offers whichever way the lenses can go.
function codeLensToggle(enabled: boolean): QuickAction {
  return enabled
    ? {
        label: "$(eye-closed) Hide Ask Nimbus lenses",
        description: "Stop showing 'Ask Nimbus' above each function",
        command: "nimbus.toggleCodeLens",
      }
    : {
        label: "$(eye) Show Ask Nimbus lenses",
        description: "Show 'Ask Nimbus' above each function",
        command: "nimbus.toggleCodeLens",
      };
}

const SHOW_APPROVALS: QuickAction = {
  label: "$(inbox) Show waiting approvals",
  description: "Outside agents' proposed writes waiting for you",
  command: "nimbus.showApprovals",
};

// Offers whichever way the approval notifications can go.
function approvalNotificationsToggle(enabled: boolean): QuickAction {
  return enabled
    ? {
        label: "$(bell-slash) Turn off approval notifications",
        description: "Stop notifying when an agent proposes a write",
        command: "nimbus.toggleApprovalNotifications",
      }
    : {
        label: "$(bell) Turn on approval notifications",
        description: "Notify when an agent proposes a write",
        command: "nimbus.toggleApprovalNotifications",
      };
}

export function createQuickActions(deps: {
  window: WindowApi;
  commands: CommandsApi;
  codeLensEnabled: () => boolean;
  approvalsNotify: () => boolean;
}): QuickActionsMenu {
  return {
    async show(): Promise<void> {
      const items = [
        ...ACTIONS,
        codeLensToggle(deps.codeLensEnabled()),
        SHOW_APPROVALS,
        approvalNotificationsToggle(deps.approvalsNotify()),
      ];
      const pick = await deps.window.showQuickPick(items, {
        placeHolder: "Nimbus: choose an action",
        matchOnDescription: true,
      });
      if (pick === undefined) return;
      await deps.commands.executeCommand(pick.command);
    },
  };
}
