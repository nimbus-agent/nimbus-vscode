import type { EgressMeta } from "../egress/preflight.js";
import type { QuickPickItemLike } from "../vscode-shim.js";

// Pure: the time-window pick for the standup and contribution-record briefs,
// and what the pre-flight preview lists. No `vscode`.

export const SELF_LOOKUP_OMISSION =
  "The Gateway looks up who you are itself; it may run git config user.email on its own machine to do so.";

export type WindowItem = QuickPickItemLike & {
  params: { sinceMs?: number };
  window: string;
};

const DEFAULT_NOTE = "the Gateway's default";

export function standupWindowItems(): readonly WindowItem[] {
  return [
    { label: "Last 24 hours", description: DEFAULT_NOTE, params: {}, window: "last 24 hours" },
    {
      label: "Last 3 days",
      description: "covers a weekend",
      params: { sinceMs: 259_200_000 },
      window: "last 3 days",
    },
    { label: "Last 7 days", params: { sinceMs: 604_800_000 }, window: "last 7 days" },
  ];
}

export function negotiateWindowItems(): readonly WindowItem[] {
  return [
    { label: "Last 90 days", description: DEFAULT_NOTE, params: {}, window: "last 90 days" },
    { label: "Last 6 months", params: { sinceMs: 15_552_000_000 }, window: "last 6 months" },
    { label: "Last 12 months", params: { sinceMs: 31_536_000_000 }, window: "last 12 months" },
  ];
}

export function standupMeta(w: WindowItem): EgressMeta {
  return {
    action: "My standup (agents.standup)",
    files: [],
    inputs: [`window: ${w.window}`],
    omissions: [SELF_LOOKUP_OMISSION],
  };
}

export function negotiateMeta(w: WindowItem): EgressMeta {
  return {
    action: "My contribution record (agents.negotiate)",
    files: [],
    inputs: [`window: ${w.window}`, "about: you"],
    omissions: [SELF_LOOKUP_OMISSION],
  };
}
