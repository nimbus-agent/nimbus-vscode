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

type BriefingItem = QuickPickItemLike & { runId: string };

/** "run by hand", then a failed run's status. */
function descriptionParts(r: Record<string, unknown>): string[] {
  const status = text(r.status);
  const parts: string[] = [];
  if (r.firedBy === "manual") parts.push("run by hand");
  if (status !== "ok" && status.trim() !== "") parts.push(status);
  return parts;
}

/** A failed run's error when it has one, else the headline. */
function detailText(r: Record<string, unknown>): string {
  const errorMsg = text(r.errorMsg);
  if (text(r.status) !== "ok" && errorMsg.trim() !== "") return errorMsg;
  return text(r.headline);
}

function pickItem(r: unknown): BriefingItem | undefined {
  if (!isRec(r)) return undefined;
  const id = text(r.id);
  if (id.trim() === "") return undefined;
  const parts = descriptionParts(r);
  const detail = detailText(r);
  const firedAt = typeof r.firedAt === "number" ? r.firedAt : Number.NaN;
  return {
    label: shown(formatLocalDateTime(firedAt)),
    ...(parts.length > 0 ? { description: shown(parts.join(" · ")) } : {}),
    ...(detail.trim() !== "" ? { detail: shown(detail) } : {}),
    runId: id,
  };
}

export function briefingPickItems(
  runs: readonly BriefingRunSummary[],
): ReadonlyArray<BriefingItem> {
  const items: BriefingItem[] = [];
  if (!Array.isArray(runs)) return items;
  for (const r of runs as readonly unknown[]) {
    const item = pickItem(r);
    if (item !== undefined) items.push(item);
  }
  return items;
}
