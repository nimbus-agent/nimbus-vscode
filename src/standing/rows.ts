import type { StandingRuleView, StandingSuggestion } from "@nimbus-dev/client";
import { plainLine } from "../markdown-text.js";
import { formatRelativeTime, formatWallTime } from "../sidebar/relative-time.js";

// Pure: the order and the text of the Workflows view's standing-approval and
// suggestion rows. Tree text is plain, one line, clamped. No `vscode`.

const NAME_MAX = 80;
export const DELETED_WORKFLOW = "deleted workflow";

const STATE_RANK: Readonly<Record<string, number>> = { live: 0, paused: 1 };

export function orderRules(rules: readonly StandingRuleView[]): StandingRuleView[] {
  return [...rules].sort(
    (a, b) => (STATE_RANK[a.state] ?? 2) - (STATE_RANK[b.state] ?? 2) || b.createdAt - a.createdAt,
  );
}

export function workflowText(name: string | null): string {
  const t = name === null ? "" : plainLine(name, NAME_MAX);
  return t === "" ? DELETED_WORKFLOW : t;
}

export function ruleLabel(r: StandingRuleView): string {
  return `${workflowText(r.workflowName)} · step ${r.stepIndex + 1}`;
}

export function ruleDescription(r: StandingRuleView, now: number): string {
  const state = plainLine(String(r.state), 20);
  if (r.state !== "live") return state;
  return `${state} · ${r.actionsUsed} of ${r.maxActions} actions · expires ${formatWallTime(now, r.expiresAt)}`;
}

const ICONS: Readonly<Record<string, string>> = {
  live: "pass",
  paused: "debug-pause",
  revoked: "circle-slash",
  expired: "history",
  exhausted: "history",
};

export function ruleIcon(state: string): string {
  return ICONS[state] ?? "question";
}

export function windowText(r: StandingRuleView): string {
  return r.window === null ? "any time" : plainLine(r.window.label, NAME_MAX);
}

export function ruleTooltip(r: StandingRuleView, now: number): string {
  return [
    `Runs ${plainLine(r.actionType, NAME_MAX)} through ${plainLine(r.toolId, NAME_MAX)} without a prompt`,
    `When: ${windowText(r)}`,
    r.lastFiredAt === null ? "never fired" : `last fired ${formatRelativeTime(now, r.lastFiredAt)}`,
  ].join("\n");
}

export function suggestionLabel(s: StandingSuggestion): string {
  return `${workflowText(s.workflowName)} · ${plainLine(s.stepLabel, NAME_MAX)}`;
}

export function suggestionDescription(s: StandingSuggestion): string {
  return `approved ${s.streak} ${s.streak === 1 ? "time" : "times"} in a row`;
}

export function suggestionTooltip(_s: StandingSuggestion): string {
  return "You keep approving this step. A standing approval for it is created at the terminal (nimbus approve add); the editor only shows the suggestion.";
}
