// Go to Secret Finding: the last scan's rows as a pick, and opening the chosen one.

import { oneLine } from "../../markdown-text.js";
import {
  type FindingLocation,
  type LocatedFinding,
  sortFindings,
  unknownLocationText,
} from "../findings.js";
import { resolveFindingFile } from "../open-finding.js";
import { nothingIndexed, type ScanScope, scopeLabel } from "../scope.js";
import type { PickItem, SecretScanDeps } from "./deps.js";

/** vscode.QuickPickItemKind.Separator. */
export const QUICK_PICK_SEPARATOR = -1;

const NO_RECORD = "Run Scan the Index for Secrets first.";
const MOVED =
  "That file no longer resolves inside this window's folders, so it was not opened. Run the scan again.";

export type ScanRecord = {
  scope: ScanScope;
  rows: LocatedFinding[];
  stopped: boolean;
  itemsScanned: number;
};

const NOT_IN_WINDOW = "not in this window";
const NO_LINK = "no link";

/** The address of a finding that is not in a file, when it is one that may be opened. */
function linkOf(
  row: LocatedFinding,
  safeUrl: (u: string) => string | undefined,
): string | undefined {
  return row.finding.url === null ? undefined : safeUrl(row.finding.url);
}

/**
 * Why a row cannot be opened here; `undefined` when it can. For a code finding
 * this is the scan-time answer and only orders the picker: the click resolves
 * the file again.
 */
function reasonFor(
  row: LocatedFinding,
  safeUrl: (u: string) => string | undefined,
): string | undefined {
  const loc = row.location;
  switch (loc.kind) {
    case "code":
      return row.openable ? undefined : NOT_IN_WINDOW;
    case "unknown":
      return unknownLocationText(loc.reason);
    case "none":
      return linkOf(row, safeUrl) === undefined ? NO_LINK : undefined;
  }
}

function whereText(loc: FindingLocation, service: string): string {
  return loc.kind === "code" ? `${oneLine(loc.file)}:${loc.startLine}` : oneLine(service);
}

function buildFindingPickItems(
  deps: SecretScanDeps,
  rows: readonly LocatedFinding[],
): PickItem<LocatedFinding>[] {
  const openable: PickItem<LocatedFinding>[] = [];
  const rest: PickItem<LocatedFinding>[] = [];
  for (const row of sortFindings(rows)) {
    const f = row.finding;
    const reason = reasonFor(row, deps.safeUrl);
    const item: PickItem<LocatedFinding> = {
      label: oneLine(f.title) || "(untitled)",
      description: `${whereText(row.location, f.service)} · ${oneLine(f.match_redacted)}`,
      value: row,
      ...(reason === undefined ? {} : { detail: reason }),
    };
    (reason === undefined ? openable : rest).push(item);
  }
  if (openable.length > 0 && rest.length > 0) {
    return [...openable, { label: "Cannot be opened here", kind: QUICK_PICK_SEPARATOR }, ...rest];
  }
  return [...openable, ...rest];
}

async function openFindingRow(deps: SecretScanDeps, row: LocatedFinding): Promise<void> {
  if (row.location.kind === "code") {
    // The scan-time check only ordered the list: resolve again, and open
    // exactly what resolves now — a repository added since then included.
    const resolved = await resolveFindingFile(row.location, deps.folders(), deps.realpath);
    if (resolved === undefined) {
      await deps.info(row.openable ? MOVED : NOT_IN_WINDOW);
      return;
    }
    await deps.openFileAt(resolved.target, resolved.line);
    return;
  }
  if (row.location.kind === "unknown") {
    await deps.info(unknownLocationText(row.location.reason));
    return;
  }
  const url = linkOf(row, deps.safeUrl);
  if (url === undefined) {
    await deps.info(NO_LINK);
    return;
  }
  await deps.openExternal(url);
}

export async function goToFinding(
  deps: SecretScanDeps,
  record: ScanRecord | undefined,
): Promise<void> {
  if (record === undefined) {
    await deps.info(NO_RECORD);
    return;
  }
  // An empty Quick Pick reads as broken: say the last scan found nothing.
  if (record.rows.length === 0) {
    const scopeText = oneLine(scopeLabel(record.scope));
    const nothing = nothingIndexed(record.scope, {
      items_scanned: record.itemsScanned,
      ...(record.stopped ? { cancelled: true } : {}),
    });
    if (nothing !== undefined) {
      await deps.info(oneLine(nothing));
      return;
    }
    await deps.info(
      record.stopped
        ? `The last scan of ${scopeText} was stopped before it finished: no likely secrets in the items it checked.`
        : `The last scan of ${scopeText} found no likely secrets.`,
    );
    return;
  }
  const items = buildFindingPickItems(deps, record.rows);
  const picked = await deps.pick(items, {
    placeHolder: `Go to a secret finding — ${oneLine(scopeLabel(record.scope))}`,
  });
  const row = picked?.value;
  if (row === undefined) return;
  await openFindingRow(deps, row);
}
