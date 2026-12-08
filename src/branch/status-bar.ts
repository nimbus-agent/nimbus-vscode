import { formatRelativeTime } from "../sidebar/relative-time.js";
import type { StatusBarItemHandle } from "../vscode-shim.js";
import { type CiConclusion, runTitle } from "./ci.js";
import type { BranchState } from "./state.js";

const ICON: Readonly<Record<CiConclusion, string>> = {
  running: "sync~spin",
  success: "check",
  failure: "error",
  cancelled: "circle-slash",
  unknown: "question",
};

export function formatBuildStatus(
  s: BranchState,
  show: boolean,
  now: number,
): { text: string; tooltip: string; command: string } | undefined {
  if (!show || s.kind !== "ready" || s.run === undefined) return undefined;
  const { candidate, conclusion } = s.run;
  return {
    text: `$(${ICON[conclusion]}) CI`,
    tooltip: `${runTitle(candidate.title)} · ${conclusion} · updated ${formatRelativeTime(now, candidate.modified_at)}\nClick to open Your branch`,
    command: "nimbus.branchView.focus",
  };
}

export function createBuildStatusBarController(
  item: StatusBarItemHandle,
  now: () => number = Date.now,
): { update(s: BranchState, show: boolean): void; dispose(): void } {
  return {
    update(s, show) {
      const f = formatBuildStatus(s, show, now());
      if (f === undefined) {
        item.hide();
        return;
      }
      item.text = f.text;
      item.tooltip = f.tooltip;
      item.command = f.command;
      item.show();
    },
    dispose: () => item.dispose(),
  };
}
