import type { OncallHandoffParams } from "@nimbus-dev/client";
import type { QuickPickItemLike } from "../vscode-shim.js";

export type HandoffChoice =
  | { kind: "params"; params: OncallHandoffParams }
  | { kind: "custom" }
  | { kind: "service" };

export const FROM_PROMPT =
  "From — e.g. -36h, yesterday-09:00, 2026-12-14T08:00 (Gateway time zone)";
export const UNTIL_PROMPT = "Until — leave empty for now";
export const SERVICE_PROMPT = "Service id, as configured in the Nimbus Gateway";

const LINE_BREAK = /[\r\n\u0085\u2028\u2029]/;

export function handoffWindowItems(opts: {
  includeService: boolean;
}): ReadonlyArray<QuickPickItemLike & { choice: HandoffChoice }> {
  const items: Array<QuickPickItemLike & { choice: HandoffChoice }> = [
    { label: "Your shift, else the last 12 hours", choice: { kind: "params", params: {} } },
    { label: "Last 24 hours", choice: { kind: "params", params: { since: "-24h" } } },
    { label: "Last 3 days", choice: { kind: "params", params: { since: "-3d" } } },
    { label: "Last 7 days", choice: { kind: "params", params: { since: "-7d" } } },
    { label: "Custom…", choice: { kind: "custom" } },
  ];
  if (opts.includeService) {
    items.push({ label: "For one service…", choice: { kind: "service" } });
  }
  return items;
}

export function validateHandoffTime(v: string, opts: { allowEmpty: boolean }): string | undefined {
  if (LINE_BREAK.test(v)) return "One line only.";
  const t = v.trim();
  if (t === "") {
    return opts.allowEmpty ? undefined : "Enter a time, such as -36h or yesterday-09:00.";
  }
  if (t.length > 64) return "At most 64 characters.";
  return undefined;
}

export function validateHandoffService(v: string): string | undefined {
  if (LINE_BREAK.test(v)) return "One line only.";
  const t = v.trim();
  if (t === "") return "Enter a service id.";
  if (t.length > 128) return "At most 128 characters.";
  return undefined;
}

export function reopenTarget(gatewayMessage: string): "since" | "until" {
  return gatewayMessage.startsWith("oncall.handoff: until:") ? "until" : "since";
}
