import type {
  DepsAuditGap,
  DepsAuditHistoryResult,
  DepsAuditRepo,
  DepsAuditVersion,
} from "@nimbus-dev/client";
import { redactAddresses } from "../email-shaped.js";
import { inlineCode, mdLink, plainLine, proseLine, safeTitlePart } from "../markdown-text.js";

// `Package history — <name>.md`: `deps.auditHistory` as the extension's own
// Markdown; the Gateway's rendering is not used. Every string it sends
// (versions, pull-request and incident titles, names, paths) is third-party
// text: one escaped line, cut, with addresses replaced. A span is never called
// "deployed", and an incident near an arrival is timing, not cause. Pure.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const GAP_SUBJECTS = 5;
/** The gap that repeats `mergedScanTruncated`, which has its own line. */
const SCAN_CAP_GAP = "history_scan_cap";

type SafeUrl = (u: string) => string | undefined;

/** Stands in for an `@` that starts a version; a private-use character, dropped from the input. */
const VERSION_AT = "\uE000";

// Each negative lookahead after a repeat refuses a shorter repeat at once: it could never
// end a version, and trying `ENDS_WHOLE` at every length of a long one takes quadratic time.
const CORE = String.raw`[~^]?v?\d+\.\d+\.\d+(?!\d)`;
const PRERELEASE = String.raw`(?:[-+][\w-]+(?![\w-])(?:\.\d+)*(?!\.?\d))?`;
/** Nothing but punctuation may follow, so a host such as `1.2.3.example.com` is not a version. */
const ENDS_WHOLE = String.raw`(?![\w.+-]*[\w+-])`;

/** An `@` before a whole three-part version. */
const VERSION = new RegExp(`@(?=${CORE}${PRERELEASE}${ENDS_WHOLE})`, "g");

/** `redactAddresses`, sparing `react@18.2.0`, which has the shape of an address. */
function redacted(s: string): string {
  const marked = s.replaceAll(VERSION_AT, "").replace(VERSION, VERSION_AT);
  return redactAddresses(marked).replaceAll(VERSION_AT, "@");
}

const text = (s: string, max: number): string => proseLine(redacted(s), max);
const code = (s: string, max: number): string => inlineCode(plainLine(redacted(s), max));

export function packageHistoryTitle(pkg: string): string {
  const part = safeTitlePart(redacted(pkg));
  return part === "" ? "Package history.md" : `Package history — ${part}.md`;
}

export function emptyHistoryMessage(pkg: string): string {
  return `Nimbus has no version history for ${plainLine(redacted(pkg), 80)}: no merged dependency-bot pull request and no local manifest entry of it is indexed.`;
}

/** Nothing was found, and the Gateway names nothing it could not read. */
export function isEmptyHistory(h: DepsAuditHistoryResult): boolean {
  return (
    h.repos.length === 0 &&
    h.reposTotal === 0 &&
    h.gaps.length === 0 &&
    !h.mergedScanTruncated &&
    !h.localTruncated
  );
}

function iso(ms: number): string | undefined {
  const d = new Date(ms);
  return Number.isFinite(d.getTime()) ? d.toISOString() : undefined;
}

const day = (ms: number): string => iso(ms)?.slice(0, 10) ?? "an unknown date";

function span(ms: number | null): string {
  if (ms === null) return "";
  if (ms < HOUR) return ", under an hour";
  if (ms < 2 * DAY) {
    const hours = Math.floor(ms / HOUR);
    return `, ${hours} ${hours === 1 ? "hour" : "hours"}`;
  }
  return `, ${Math.floor(ms / DAY)} days`;
}

function sourceText(v: DepsAuditVersion, safeUrl: SafeUrl): string {
  const manifest = v.manifestPath === null ? "" : ` in ${code(v.manifestPath, 200)}`;
  if (v.source === "local_manifest") return `local manifest${manifest}`;
  const label = v.source === "merged_pr" ? "merged pull request" : text(v.source, 60);
  if (v.pr === null) return `${label}${manifest}`;
  const link = mdLink(`#${v.pr.number} ${text(v.pr.title, 200)}`, v.pr.url, safeUrl);
  return `${label} ${link}${manifest}`;
}

function arrivalText(v: DepsAuditVersion): string {
  if (v.arrivedAtMs === null) return "arrival not known";
  const verb = v.source === "local_manifest" ? "first seen by a sync" : "arrived";
  return `${verb} ${day(v.arrivedAtMs)}`;
}

function stateText(v: DepsAuditVersion): string {
  if (v.departedAtMs !== null) {
    // The next version's arrival, or the entry's removal: the Gateway does not always say which.
    const removed = v.noLongerDeclared ? ", then the entry was removed" : "";
    return `until ${day(v.departedAtMs)}${span(v.spanMs)}${removed}`;
  }
  const seen = v.lastSeenAtMs === null ? "" : `, last seen ${day(v.lastSeenAtMs)}`;
  if (v.noLongerDeclared) return `not seen at the latest sync${seen}`;
  if (v.ongoing) return `in the manifest at the last sync${span(v.spanMs)}`;
  return v.source === "merged_pr" ? "no later merged bump indexed" : "end not known";
}

function incidentLines(v: DepsAuditVersion, owned: boolean): string[] {
  if (v.incidents.length === 0) {
    if (!owned) return ["  - Incidents not checked: no service owns this repository."];
    return [v.incidentsKnown ? "  - No incident found within 7 days." : "  - Incidents not known."];
  }
  const out = v.incidents.map(
    (i) => `  - Incident ${day(i.openedAtMs)}: ${text(i.title, 200)} (${text(i.service, 80)})`,
  );
  if (!v.incidentsKnown) out.push("  - There may be more incidents: not all could be checked.");
  return out;
}

function versionLines(v: DepsAuditVersion, owned: boolean, safeUrl: SafeUrl): string[] {
  const from = v.from === null ? "" : ` (from ${code(v.from, 64)})`;
  const parts = [
    `${code(v.version, 64)}${from}`,
    sourceText(v, safeUrl),
    arrivalText(v),
    stateText(v),
  ];
  return [`- ${parts.join(" · ")}`, ...incidentLines(v, owned)];
}

function repoSection(r: DepsAuditRepo, safeUrl: SafeUrl): string[] {
  const owned = r.owningServices.length > 0;
  const out: string[] = [];
  if (r.repoUrn !== null) {
    const owners = r.owningServices.map((s) => text(s, 80)).join(", ");
    const services = owned ? `Services: ${owners}` : "No service owns this repository.";
    out.push(`## ${text(r.repoUrn, 200)}`, "", services, "");
  } else {
    const folder = code(r.root ?? "unknown folder", 200);
    out.push(`## ${folder}`, "", "A local folder not linked to a repository.", "");
  }
  for (const v of r.versions) out.push(...versionLines(v, owned, safeUrl));
  if (r.versionsTotal > r.versions.length) {
    out.push("", `${r.versions.length} of ${r.versionsTotal} versions shown, the newest.`);
  }
  return [...out, ""];
}

/** One line per reason, with its first subjects: one gap can repeat for every version. */
function gapLines(gaps: readonly DepsAuditGap[]): string[] {
  const byReason = new Map<string, Set<string>>();
  for (const g of gaps) {
    if (g.code === SCAN_CAP_GAP) continue;
    const subjects = byReason.get(g.reason) ?? new Set<string>();
    if (g.subject !== null) {
      subjects.add(g.count === null ? g.subject : `${g.subject} (${g.count})`);
    }
    byReason.set(g.reason, subjects);
  }
  return [...byReason].map(([reason, subjects]) => {
    const shown = [...subjects].slice(0, GAP_SUBJECTS).map((s) => text(s, 200));
    const more = subjects.size > shown.length ? ` and ${subjects.size - shown.length} more` : "";
    const listed = shown.length === 0 ? "" : `: ${shown.join("; ")}${more}`;
    return `- ${text(reason, 300)}${listed}`;
  });
}

function limits(h: DepsAuditHistoryResult): string[] {
  const out: string[] = [];
  if (h.mergedScanTruncated) {
    out.push("- The oldest merged dependency-bot pull requests were not read.");
  }
  if (h.localTruncated) out.push("- Some local manifest entries or history were not read.");
  out.push(...gapLines(h.gaps));
  return out.length === 0 ? [] : ["## What is missing", "", ...out, ""];
}

export function renderPackageHistory(h: DepsAuditHistoryResult, safeUrl: SafeUrl): string {
  const readAt = iso(h.readAtMs)?.slice(0, 16).replace("T", " ");
  const asOf = readAt === undefined ? "" : `, read ${readAt} UTC`;
  const out = [
    `Versions of ${code(h.pkg, 214)}${asOf}.`,
    "",
    "Built from the local index, without a model: merged dependency-bot pull requests, and the `package.json` files on the branch checked out at each sync.",
    "",
    "A span is how long a version was in the branch or the manifest, not how long it was deployed. Incidents are those a service owning the repository opened within 7 days after the version arrived: timing, not cause.",
    "",
  ];
  if (h.repos.length === 0) out.push("No version of this package was found.", "");
  for (const r of h.repos) out.push(...repoSection(r, safeUrl));
  if (h.reposTotal > h.repos.length) {
    out.push(`${h.repos.length} of ${h.reposTotal} repositories shown.`, "");
  }
  out.push(...limits(h));
  return `${out.join("\n").trimEnd()}\n`;
}
