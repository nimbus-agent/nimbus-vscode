import type { NimbusItem } from "@nimbus-dev/client";
import { describeFilters, parseSearchQuery, toSearchParams } from "../search-query.js";
import { asFiniteNumber, asNonEmptyString, asRecord } from "./parse-helpers.js";
import { errorRow, type SidebarItem } from "./tree-view.js";

// Sourced from the SDK contract via the client — do NOT re-declare it here. A
// private mirror of this vocabulary is what made this view render no types for
// its entire life: the gateway emits dozens of itemTypes, the mirror listed six,
// and everything else was silently dropped.
export type IndexItemType = NimbusItem["itemType"];

// View-model projected from a NimbusItem row. Field names mirror NimbusItem so
// the defensive parse reads the real keys; we own this type.
export interface IndexItem {
  id: string;
  name: string;
  service: string;
  itemType?: IndexItemType;
  url?: string;
  updatedMs?: number;
}

export interface ServiceGroup {
  service: string;
  items: IndexItem[];
}

// Covers the types a live index actually contains plus the common ops types.
// Deliberately NOT all of the SDK's emitted types — unmapped types take the
// fallback in iconForItemType. Every id here is a real VS Code codicon
// (https://microsoft.github.io/vscode-codicons/dist/codicon.html).
const ITEM_TYPE_ICONS: Readonly<Record<string, string>> = {
  file: "file",
  folder: "folder",
  email: "mail",
  ci_run: "play-circle",
  pr: "git-pull-request",
  issue: "issues",
  web_clip: "link",
  deployment: "rocket",
  incident: "flame",
  message: "comment",
  page: "book",
  event: "calendar",
  photo: "device-camera",
};

// Brand-cased display names for known gateway service ids. Anything not listed
// is prettified (see prettifyService); the "(unknown)" sentinel from
// groupByService passes through unchanged.
const SERVICE_LABELS: Record<string, string> = {
  github: "GitHub",
  gitlab: "GitLab",
  slack: "Slack",
  notion: "Notion",
  gdrive: "Google Drive",
  gmail: "Gmail",
  local_files: "Local Workspace",
};

// A sensible codicon per known service; unknown services fall back to "folder"
// (the generic collapsible-group look).
const SERVICE_ICONS: Record<string, string> = {
  github: "github",
  gitlab: "github",
  slack: "comment-discussion",
  notion: "notebook",
  gdrive: "cloud",
  gmail: "mail",
  local_files: "file-submodule",
};

// Coerce one queryItems row (or any unknown) into an IndexItem, or undefined
// when it lacks a usable id. Reads NimbusItem field names: name/service/
// itemType/url, plus updatedMs from modifiedAt ?? createdAt ?? updatedMs (the
// last lets a re-parsed command argument keep its sort key).
export function parseIndexRow(raw: unknown): IndexItem | undefined {
  const rec = asRecord(raw);
  if (rec === undefined) return undefined;
  // Prefer the gateway's composite key (`service:external_id`) when present, so
  // rows from different services cannot collide on a shared bare id.
  const id = asNonEmptyString(rec["indexPrimaryKey"]) ?? asNonEmptyString(rec["id"]);
  if (id === undefined) return undefined;

  const item: IndexItem = {
    id,
    name: asNonEmptyString(rec["name"]) ?? id,
    service: asNonEmptyString(rec["service"]) ?? "",
  };
  // The enum is open and the client has already validated the row, so accept
  // any non-empty string rather than gate on a private allow-list.
  const itemType = asNonEmptyString(rec["itemType"]);
  if (itemType !== undefined) item.itemType = itemType;
  const url = asNonEmptyString(rec["url"]);
  if (url !== undefined) item.url = url;
  const updatedMs =
    asFiniteNumber(rec["modifiedAt"]) ??
    asFiniteNumber(rec["createdAt"]) ??
    asFiniteNumber(rec["updatedMs"]);
  if (updatedMs !== undefined) item.updatedMs = updatedMs;
  return item;
}

// Group items by service. Services sorted alphabetically; items newest-first by
// updatedMs (Array.sort is stable, so equal/absent timestamps keep input order).
export function groupByService(items: IndexItem[]): ServiceGroup[] {
  const byService = new Map<string, IndexItem[]>();
  for (const item of items) {
    const key = item.service.length > 0 ? item.service : "(unknown)";
    const bucket = byService.get(key);
    if (bucket === undefined) byService.set(key, [item]);
    else bucket.push(item);
  }
  const groups: ServiceGroup[] = [];
  for (const [service, bucket] of byService) {
    const sorted = [...bucket].sort((a, b) => (b.updatedMs ?? 0) - (a.updatedMs ?? 0));
    groups.push({ service, items: sorted });
  }
  groups.sort((a, b) => a.service.localeCompare(b.service));
  return groups;
}

/**
 * Icon for an item type, falling back for anything unmapped.
 *
 * The fallback is `symbol-misc` and must never be `file` or `folder` — those
 * are real item types, so reusing them would assert a type the row does not
 * have. The previous implementation returned "file" for an absent type, which
 * did exactly that. The `?? "symbol-misc"` is load-bearing: indexing a
 * `Record<string, string>` yields `string | undefined` under
 * noUncheckedIndexedAccess, unlike the old total `Record<IndexItemType, string>`.
 */
export function iconForItemType(itemType: string | undefined): string {
  return (itemType !== undefined ? ITEM_TYPE_ICONS[itemType] : undefined) ?? "symbol-misc";
}

// "local_files" -> "Local Files": the display fallback for services without an
// explicit brand label. charAt (not value[0]!) keeps us clear of the
// noNonNullAssertion lint rule.
function prettifyService(service: string): string {
  return service
    .split(/[_-]/)
    .filter((word) => word.length > 0)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

// User-facing service group label: brand-cased when known, prettified
// otherwise, with the "(unknown)" sentinel passed through verbatim.
export function labelForService(service: string): string {
  if (SERVICE_LABELS[service] !== undefined) return SERVICE_LABELS[service];
  return service === "(unknown)" ? service : prettifyService(service);
}

export function iconForService(service: string): string {
  return SERVICE_ICONS[service] ?? "folder";
}

function itemToRow(item: IndexItem): SidebarItem {
  return {
    id: `index:item:${item.id}`,
    label: item.name,
    iconId: iconForItemType(item.itemType),
    contextValue: "nimbusIndexItem",
    // Carried so the view/item/context "Ask" command (which receives this node,
    // not command.arguments) can recover the IndexItem.
    payload: item,
    ...(item.itemType !== undefined ? { description: item.itemType } : {}),
    ...(item.url !== undefined
      ? {
          tooltip: item.url,
          command: { command: "nimbus.openIndexItem", title: "Open", arguments: [item] },
        }
      : {}),
  };
}

// Two-level tree: a collapsible parent per service (label + item count), each
// carrying its item rows as `children`.
export function indexToTree(groups: ServiceGroup[]): SidebarItem[] {
  return groups.map((group) => ({
    id: `index:svc:${group.service}`,
    label: labelForService(group.service),
    description: `${group.items.length}`,
    iconId: iconForService(group.service),
    children: group.items.map(itemToRow),
  }));
}

export type IndexQuery = {
  services?: string[];
  types?: string[];
  sinceMs?: number;
  untilMs?: number;
};

// Filter tokens -> the queryItems filter. Free text is ignored: the Index view
// filters by service/type/date only.
export function toIndexQuery(tokens: string, now: number): IndexQuery {
  const p = toSearchParams(parseSearchQuery(tokens, now));
  const q: IndexQuery = {};
  if (p.service !== undefined) q.services = [p.service];
  if (p.itemType !== undefined) q.types = [p.itemType];
  if (p.sinceMs !== undefined) q.sinceMs = p.sinceMs;
  if (p.untilMs !== undefined) q.untilMs = p.untilMs;
  return q;
}

export function isFiltered(tokens: string, now: number): boolean {
  return describeFilters(parseSearchQuery(tokens, now)) !== "";
}

export interface IndexRowsState {
  tokens: string;
  now: number;
  groups: ServiceGroup[];
  loadedCount: number;
  more: "none" | "more" | "loading" | { error: string };
  truncatedOldGateway: { limit: number } | undefined;
  error: string | undefined;
}

// The Index view's rows, top to bottom: filter row, service groups, paging row,
// older-Gateway note; or the empty/error row in place of the groups.
export function buildIndexRows(s: IndexRowsState): SidebarItem[] {
  const filtered = isFiltered(s.tokens, s.now);
  const rows: SidebarItem[] = [];
  if (filtered) {
    rows.push({
      label: `Filtered: ${describeFilters(parseSearchQuery(s.tokens, s.now))}`,
      description: "change…",
      iconId: "filter",
      tooltip: "Change the filter, or clear it from the view's title bar",
      command: { command: "nimbus.filterIndex", title: "Filter Index" },
    });
  }
  if (s.error !== undefined) {
    rows.push({
      ...errorRow("Failed to load index", s.error),
      command: { command: "nimbus.refreshIndex", title: "Retry" },
    });
    return rows;
  }
  if (s.groups.length === 0) {
    rows.push({ label: filtered ? "No indexed items match this filter" : "No indexed items yet" });
    return rows;
  }
  rows.push(...indexToTree(s.groups));
  const loadMore = { command: "nimbus.indexLoadMore", title: "Load More Index Items" };
  if (s.more === "more") {
    rows.push({
      id: "index:more",
      label: "Load more",
      description: `${s.loadedCount} loaded`,
      iconId: "ellipsis",
      command: loadMore,
    });
  } else if (s.more === "loading") {
    rows.push({ id: "index:more", label: "Loading more…", iconId: "ellipsis" });
  } else if (s.more !== "none") {
    rows.push({
      id: "index:more",
      label: "Couldn't load more — click to retry",
      iconId: "warning",
      tooltip: s.more.error,
      command: loadMore,
    });
  }
  if (s.truncatedOldGateway !== undefined) {
    rows.push({
      label: `Showing the first ${s.truncatedOldGateway.limit} items`,
      iconId: "info",
      tooltip: "This Gateway doesn't page index results; Nimbus 12.3.0 or later does.",
    });
  }
  return rows;
}

// A structured, copy-pasteable prompt seeded into the chat panel.
export function buildAskPrompt(item: IndexItem): string {
  const lines = [
    "Tell me about this indexed item:",
    `- Name: ${item.name}`,
    `- Service: ${item.service.length > 0 ? item.service : "unknown"}`,
    `- Type: ${item.itemType ?? "unknown"}`,
  ];
  if (item.url !== undefined) lines.push(`- URL: ${item.url}`);
  return lines.join("\n");
}

// A NEUTRAL metadata block for an index attachment that has no fetchable
// snippet — name, service, type, URL, and nothing else. Deliberately not
// `buildAskPrompt`: that one opens with an imperative ("Tell me about this
// indexed item:") written to seed a fresh chat turn on its own, and an
// attachment block is prepended AHEAD of whatever the user actually typed —
// the attachment design's whole point is that the user's own text reads last,
// as the instruction. No verb, no "Tell me" — just the facts the item carries.
export function buildIndexMetadataBlock(item: IndexItem): string {
  const lines = [
    `Name: ${item.name}`,
    `Service: ${item.service.length > 0 ? item.service : "unknown"}`,
    `Type: ${item.itemType ?? "unknown"}`,
  ];
  if (item.url !== undefined) lines.push(`URL: ${item.url}`);
  return lines.join("\n");
}
