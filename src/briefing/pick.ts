import type { BriefingRunSummary } from "@nimbus-dev/client";
import { noCodicons, plainLine } from "../markdown-text.js";
import { formatLocalDateTime } from "../sidebar/relative-time.js";
import type { QuickPickItemLike } from "../vscode-shim.js";

// The earlier-briefings pick: one row per stored run, newest first as the
// Gateway lists them. Every string is the Gateway's, so each goes through one
// line, clamped, with codicons defused. Pure; no `vscode`.

const LINE_MAX = 80;

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === "string" ? v : "");
const shown = (s: string): string => noCodicons(plainLine(s, LINE_MAX));

export function briefingPickItems(
  runs: readonly BriefingRunSummary[],
): ReadonlyArray<QuickPickItemLike & { runId: string }> {
  const items: Array<QuickPickItemLike & { runId: string }> = [];
  if (!Array.isArray(runs)) return items;
  for (const r of runs as readonly unknown[]) {
    if (!isRec(r)) continue;
    const id = text(r.id);
    if (id.trim() === "") continue;
    const failedStatus = text(r.status);
    const notOk = failedStatus !== "ok";
    const parts: string[] = [];
    if (r.firedBy === "manual") parts.push("run by hand");
    if (notOk && failedStatus.trim() !== "") parts.push(failedStatus);
    const errorMsg = text(r.errorMsg);
    const detail = notOk && errorMsg.trim() !== "" ? errorMsg : text(r.headline);
    const firedAt = typeof r.firedAt === "number" ? r.firedAt : Number.NaN;
    items.push({
      label: shown(formatLocalDateTime(firedAt)),
      ...(parts.length > 0 ? { description: shown(parts.join(" · ")) } : {}),
      ...(detail.trim() !== "" ? { detail: shown(detail) } : {}),
      runId: id,
    });
  }
  return items;
}
