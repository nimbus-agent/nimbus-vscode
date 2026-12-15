import { join, relative, sep } from "node:path";
import type { RankedSearchItem, WhyPeek } from "@nimbus-dev/client";
import type { CiConclusion } from "../branch/ci.js";
import { safeRepoPath } from "../branch/safety.js";
import { sameFile, whyParams } from "../briefs/params.js";
import { peekFields } from "../briefs/peek.js";
import type { ConnectorHealthSummary } from "../connectors/health.js";
import type { IacDriftCache } from "../iac/drift-cache.js";
import { isTerraformFile } from "../iac/terraform.js";
import { errMsg } from "../logging.js";
import { resolveContained } from "../scm/contain-path.js";
import { iacSection } from "./iac-signal.js";
import { isValidRef, ROW_COMMAND_IDS } from "./protocol.js";
import { lineFromIndex, type RowAction, urlAction } from "./row-actions.js";
import { type ServiceSignalDeps, serviceSection } from "./service-signal.js";
import type { ContextSnapshot } from "./snapshot.js";

// The signals the panel reads, as DATA — the same shape BRIEF_CATALOG uses, so
// adding a fifth signal is one entry rather than an edit in four files. Five
// signals here: three local reads (problems, git, connectors) and two
// Gateway-backed (blame, related).

export type SignalId = "problems" | "git" | "service" | "iac" | "blame" | "related" | "connectors";

// The heading a section carries, keyed by id. Read by every collector below
// AND by the controller's own loading/disconnected/error placeholders, so a
// renamed signal cannot leave one place saying "History" and another saying
// something else — there is exactly one copy, and both sides read it.
export const SECTION_TITLES: Record<SignalId, string> = {
  problems: "Problems",
  git: "Git",
  service: "Service",
  iac: "Infrastructure drift",
  blame: "History",
  related: "Related",
  connectors: "Sources",
};

// Likewise for the message shown when a Gateway-backed signal has no client
// to call: the two collectors below and the controller's own disconnected
// placeholder must agree on the exact wording, since a test on either side
// asserts it verbatim.
export const NEEDS_GATEWAY = "Needs the Nimbus Gateway.";

/**
 * The two Gateway calls this panel makes, and nothing else. A narrow structural
 * seam rather than the whole client: these modules stay pure and unit-testable,
 * and the surface a collector can reach is visible in one place. Both calls
 * reach no model, which is why the panel sits outside the egress gate — see
 * docs/architecture.md (the src/context/ row and "The src/context/ cadence").
 */
export interface ContextClientLike {
  agentsWhyPeek(p: { ref: string; line?: number }): Promise<WhyPeek>;
  searchRanked(params?: { name?: string; limit?: number }): Promise<readonly RankedSearchItem[]>;
}

export interface SignalDeps {
  /** Undefined while disconnected; Gateway-backed collectors then sit out. */
  readonly client: () => ContextClientLike | undefined;
  readonly now: () => number;
  readonly searchLimit: () => number;
  /**
   * The degraded-connector summary the status-bar poll already computed. Read,
   * not fetched: this signal costs no round trip, which is why it is `local`.
   */
  readonly connectorHealth: () => ConnectorHealthSummary;
  /**
   * Where the current branch stands, as the Your-branch watcher last read it.
   * Read, not fetched, like connectorHealth. Absent, or returning undefined,
   * means no row.
   */
  readonly branch?: () => BranchRowInput | undefined;
  /** The Service signal's caches; absent, the section says it needs the Gateway. */
  readonly services?: ServiceSignalDeps;
  /** The Infrastructure drift signal's cache and path helpers; absent, it renders nothing. */
  readonly iac?: {
    readonly cache: IacDriftCache;
    realDir(dir: string): Promise<string | undefined>;
    readonly platform: string;
  };
  /**
   * The filesystem reads Related needs to decide whether a code item is in
   * this repository. Absent, code items are listed without an action.
   */
  readonly files?: {
    realpath(p: string): Promise<string | undefined>;
    /** Whether `dir` holds a `.git` (a directory, or a worktree's file). */
    hasGitDir(dir: string): Promise<boolean>;
  };
}

/**
 * The Your-branch row's inputs, pre-digested by src/branch/context-row.ts so
 * this module needs none of src/branch/'s internals. `repoRoot` and `branch`
 * name what the watcher described, so the row can be dropped when that is not
 * what the Git section is showing.
 */
export interface BranchRowInput {
  readonly repoRoot: string;
  readonly branch: string;
  readonly pr?: { readonly number?: number; readonly state?: string; readonly draft?: true };
  readonly left?: number;
  readonly total?: number;
  readonly ci?: CiConclusion;
}

const CI_LABEL: Readonly<Record<CiConclusion, string | undefined>> = {
  success: "CI ✓",
  failure: "CI ✗",
  running: "CI running",
  cancelled: "CI cancelled",
  // Nothing worth saying: the row would only repeat that it does not know.
  unknown: undefined,
};

function prLabel(pr: NonNullable<BranchRowInput["pr"]>): string {
  if (pr.number !== undefined) return `PR #${pr.number}`;
  if (pr.state !== undefined) return `PR ${pr.state}`;
  return "PR";
}

function commentsLabel(b: BranchRowInput): string | undefined {
  if (b.total === undefined || b.total <= 0 || b.left === undefined) return undefined;
  if (b.left === 0) return "no comments left";
  return `${b.left} ${b.left === 1 ? "comment" : "comments"} left`;
}

/** `PR #142 · draft · 5 comments left · CI ✗`, leaving out each part with nothing to say. */
export function branchRowLabel(b: BranchRowInput): string | undefined {
  const ci = b.ci === undefined ? undefined : CI_LABEL[b.ci];
  const draft = b.pr?.draft === true ? "draft" : undefined;
  const parts = [
    b.pr === undefined ? undefined : prLabel(b.pr),
    draft,
    commentsLabel(b),
    ci,
  ].filter((part): part is string => part !== undefined);
  return parts.length === 0 ? undefined : parts.join(" · ");
}

export interface SignalRow {
  readonly label: string;
  readonly detail?: string;
  readonly iconId?: string;
  /**
   * What a click does. Kept on the host: the webview sees only the row's slot
   * key (row-actions.ts) and posts it back. A row without one is plain text.
   */
  readonly action?: RowAction;
}

export interface SignalSection {
  readonly id: SignalId;
  readonly title: string;
  readonly rows: readonly SignalRow[];
  /** Shown instead of rows when there are none. Absent when rows is non-empty. */
  readonly empty?: string;
  /** True while a Gateway-backed collector is still in flight. */
  readonly loading?: boolean;
  /**
   * True when this section is an error the collector recovered from rather
   * than a real answer — e.g. a dropped RPC. The controller must not cache a
   * transient section: a caught Gateway hiccup would otherwise pin itself
   * into that key forever, since the collectors resolve rather than reject.
   */
  readonly transient?: boolean;
  /**
   * Render nothing at all — no heading, no empty line — when `rows` is empty.
   * A healthy setup should not carry a "Sources: all fine" row on every tick,
   * the same judgement that omits the git row on a clean tree.
   */
  readonly suppressWhenEmpty?: true;
}

// Errors and warnings only. Information and Hint are excluded for the same
// reason the lightbulb never offers them: they are not problems the user asked
// for help with.
const WARNING = 1;

export function problemsSection(snapshot: ContextSnapshot, _deps: SignalDeps): SignalSection {
  const base = { id: "problems" as const, title: SECTION_TITLES.problems };
  const path = snapshot.path;
  if (path === undefined) return { ...base, rows: [], empty: "No file open." };
  const rows = snapshot.diagnostics
    .filter((d) => d.severity <= WARNING)
    .slice()
    .sort((a, b) => a.line - b.line)
    // Lines are zero-based inside the extension and one-based everywhere a
    // human reads them, gutters included.
    .map(
      (d): SignalRow => ({
        label: `Line ${d.line + 1}: ${d.message}`,
        iconId: d.severity === 0 ? "error" : "warning",
        // Opens the lightbulb on that diagnostic, where the Nimbus actions are.
        // Only for a path goToProblem will accept (parseProblemTarget refuses
        // a ref over 255 chars or with control characters): otherwise the row
        // stays plain text rather than a button that does nothing.
        ...(isValidRef(path)
          ? {
              action: {
                kind: "command",
                id: ROW_COMMAND_IDS.goToProblem,
                args: [{ ref: path, line: d.line, character: d.character }],
              },
            }
          : {}),
      }),
    );
  if (rows.length === 0) return { ...base, rows, empty: "No errors or warnings in this file." };
  return { ...base, rows };
}

export function gitSection(snapshot: ContextSnapshot, deps: SignalDeps): SignalSection {
  const base = { id: "git" as const, title: SECTION_TITLES.git };
  const git = snapshot.git;
  if (git === undefined) return { ...base, rows: [], empty: "No git repository here." };
  // A detached HEAD opens Your branch too: the view says why it has nothing.
  const rows: SignalRow[] = [
    {
      label: git.branch ?? "Detached HEAD",
      iconId: "git-branch",
      action: { kind: "command", id: ROW_COMMAND_IDS.branchView },
    },
  ];
  // Only when the collector actually looked AND has something to report. An
  // unread changedPaths renders no row: "0 uncommitted files" beside a
  // correct branch name is a statement the panel has not earned. A read that
  // found nothing renders no row either — the branch row already shows the
  // section looked, and a zero is noise on the majority of ticks.
  const changed = git.changedPaths;
  if (changed !== undefined && changed.length > 0) {
    rows.push({
      label: `${changed.length} uncommitted ${changed.length === 1 ? "file" : "files"}`,
      iconId: "diff",
      // Reviews the repository these were counted in — see
      // nimbus.context.reviewChanges in extension.ts.
      action: { kind: "command", id: ROW_COMMAND_IDS.reviewChanges },
    });
  }
  // Only when the watcher describes the same repository AND branch this
  // section does. The watcher's tick is async: right after a checkout or a
  // move to another repository it still holds the old answer, which must not
  // be shown beside the new branch name.
  const b = deps.branch?.();
  const label = b === undefined ? undefined : branchRowLabel(b);
  if (
    b !== undefined &&
    label !== undefined &&
    b.repoRoot === git.repoRoot &&
    b.branch === git.branch
  ) {
    rows.push({
      label,
      iconId: "git-pull-request",
      action: { kind: "command", id: ROW_COMMAND_IDS.branchView },
    });
  }
  return { ...base, rows };
}

// Blame for the cursor line. This call reaches no model — it is a synchronous
// git-and-index lookup — which is why it is safe on every cursor rest and why
// it is the documented exemption from the egress gate.
export async function blameSection(
  snapshot: ContextSnapshot,
  deps: SignalDeps,
): Promise<SignalSection> {
  const base = { id: "blame" as const, title: SECTION_TITLES.blame };
  if (snapshot.path === undefined || snapshot.line === undefined) {
    return { ...base, rows: [], empty: "No file open." };
  }
  const client = deps.client();
  // transient: "no Gateway" is a fact about right now, not about this line.
  // The controller normally short-circuits a Gateway-backed signal while
  // disconnected, so this branch is the race — the socket dropping between
  // that check and this call — and caching it would pin the placeholder to
  // this key.
  if (client === undefined) return { ...base, rows: [], empty: NEEDS_GATEWAY, transient: true };
  try {
    // Through whyParams — NOT the raw snapshot line. snapshot.line is
    // zero-based (VS Code's convention) and this parameter is one-based,
    // verified against a live Gateway; see toOneBased in ../briefs/params.ts.
    // Passing the snapshot value straight through describes the line ABOVE the
    // cursor, and would put this section at odds with both the hover and the
    // panel's own offers.
    const peek = await client.agentsWhyPeek(whyParams({ ref: snapshot.path, line: snapshot.line }));
    const fields = peekFields(peek, deps.now());
    if (fields === undefined) {
      return {
        ...base,
        rows: [],
        empty: "No history for this line yet — has `nimbus init` indexed this repo?",
      };
    }
    const head = [fields.author, fields.relativeTime, fields.shortSha].filter(
      (part): part is string => part !== undefined,
    );
    const rows: SignalRow[] = [];
    if (head.length > 0) rows.push({ label: head.join(" · "), iconId: "person" });
    if (fields.commitSubject !== undefined) {
      rows.push({ label: fields.commitSubject, iconId: "git-commit" });
    }
    // Text, never anchors: the link stays on the host as the row's action, and
    // the webview only ever holds the row's key (see row-actions.ts). A link
    // that is not http(s) leaves the row plain.
    const linked = (field: { label: string; url?: string }, iconId: string): SignalRow => {
      const action = urlAction(field.url);
      return { label: field.label, iconId, ...(action === undefined ? {} : { action }) };
    };
    if (fields.pr !== undefined) rows.push(linked(fields.pr, "git-pull-request"));
    if (fields.ticket !== undefined) rows.push(linked(fields.ticket, "tag"));
    return { ...base, rows };
  } catch (e: unknown) {
    // transient: a dropped RPC is worth retrying on the next visit to this
    // line, not pinning into the cache as if it were a real answer.
    return {
      ...base,
      rows: [{ label: `Blame unavailable: ${errMsg(e)}`, iconId: "error" }],
      transient: true,
    };
  }
}

/**
 * Where a Related item leads, or "drop" when it should not be listed at all.
 * An item with a file is code: it is listed only when the file is in THIS
 * repository — not another root in a multi-root window, and not a nested
 * checkout inside it, which is how `.claude/worktrees/<name>/…` copies arrive
 * (the index gives them this repository's root and a path beneath it). A
 * secret or unresolvable file is listed but never opened, and never falls back
 * to its link. An item without a file opens its link, if it is http(s).
 */
/** Whether `target` sits below a directory holding its own `.git` under `realRoot`. */
async function inNestedCheckout(
  fs: { hasGitDir(dir: string): Promise<boolean> },
  realRoot: string,
  target: string,
): Promise<boolean> {
  const segments = relative(realRoot, target).split(sep);
  for (let k = 1; k < segments.length; k++) {
    if (await fs.hasGitDir(join(realRoot, ...segments.slice(0, k)))) return true;
  }
  return false;
}

async function placeItem(
  i: RankedSearchItem,
  file: string | undefined,
  snapshot: ContextSnapshot,
  deps: SignalDeps,
): Promise<"drop" | { action?: RowAction }> {
  if (file === undefined) {
    const action = urlAction(i.canonicalUrl ?? i.url);
    return action === undefined ? {} : { action };
  }
  const root = snapshot.git?.repoRoot;
  const fs = deps.files;
  if (root === undefined || fs === undefined) return {};
  const realRoot = await fs.realpath(root);
  if (realRoot === undefined) return {};
  // An item that does not say which repository it came from is listed but
  // never opened: joining its path onto this repository would open whatever
  // file here happens to share that relative path.
  const itemRoot = i.rawMeta?.["repoRoot"];
  if (typeof itemRoot !== "string") return {};
  const realItemRoot = await fs.realpath(itemRoot);
  if (realItemRoot === undefined || !sameFile(realItemRoot, realRoot)) return "drop";
  const abs = safeRepoPath(root, file);
  if (abs === undefined) return "drop";
  const { where, target } = await resolveContained(fs.realpath, root, abs);
  if (where === "outside") return "drop";
  // A file no longer on disk here (a worktree removed since it was indexed,
  // a file deleted or moved) is dropped, not listed as a row that does
  // nothing: on a real install, stale worktree copies filled the section.
  if (where === "unresolved") return "drop";
  if (where !== "ok" || target === undefined) return {};
  // Checked on the resolved target, so a symlink into a nested checkout is
  // caught as surely as a direct path.
  if (await inNestedCheckout(fs, realRoot, target)) return "drop";
  const symbol = i.rawMeta?.["name"];
  return {
    action: {
      kind: "file",
      root,
      relPath: file,
      line: lineFromIndex(i.rawMeta?.["excerptStartLine"]),
      ...(typeof symbol === "string" && symbol.length > 0 ? { symbol } : {}),
    },
  };
}

// The file an item came from, when the Gateway recorded one. Typed as
// unknown because rawMeta is Record<string, unknown> — an index that stores
// something other than a string here must not throw.
function fileOf(i: RankedSearchItem): string | undefined {
  const raw = i.rawMeta?.["file"];
  return typeof raw === "string" ? raw : undefined;
}

// Self-exclusion, the version that actually fires. An item's `name` is a
// SYMBOL name ("runOpsCommand (function)"), never a repo-relative path, so the
// old `i.name !== snapshot.path` rule never matched anything and the panel
// filled with the open file's own symbols. rawMeta.file is the field that
// carries the path, compared against both projections of the open file since
// either can be the one the index used (rawMeta.file is REPO-root-relative,
// snapshot.path WORKSPACE-root-relative; they diverge in a git worktree or a
// monorepo package opened as a subfolder, and an exact comparison — not a
// suffix match — is what keeps two different files with a shared tail apart).
// The name comparison stays as a second rule for services that key an item by
// its path.
function isOpenFile(
  i: RankedSearchItem,
  file: string | undefined,
  snapshot: ContextSnapshot,
): boolean {
  if (file !== undefined && (file === snapshot.repoPath || file === snapshot.path)) return true;
  return i.name === snapshot.path;
}

// The index can hold several rows for one symbol (a re-index that did not
// supersede the old row, a duplicate chunk); one row per (name, file) does not
// waste the section.
//
// The fallback for an item with no file is its SERVICE, not "". The index
// really does return same-named rows with no file — five github_actions rows
// for one commit's re-runs, differing only by run id — and collapsing those is
// the point. An empty fallback would also collapse a Jira ticket and a Slack
// message that happen to share a title.
//
// "\u0000" as the separator, written as an escape and never as a raw byte: a
// name containing the separator must not be able to collide with a different
// (name, file) pair.
function relatedKey(i: RankedSearchItem, file: string | undefined): string {
  return `${i.name}\u0000${file ?? i.service}`;
}

async function relatedRows(
  items: readonly RankedSearchItem[],
  snapshot: ContextSnapshot,
  deps: SignalDeps,
): Promise<{ rows: SignalRow[]; dropped: number }> {
  const candidates = items
    .map((item) => ({ item, file: fileOf(item) }))
    .filter(({ item, file }) => !isOpenFile(item, file, snapshot));
  // placeItem only reads (realpath / .git probes), so the lookups run together;
  // the dedupe below still walks the results in rank order, so which duplicate
  // wins is unchanged.
  const places = await Promise.all(
    candidates.map(({ item, file }) => placeItem(item, file, snapshot, deps)),
  );
  const seen = new Set<string>();
  const rows: SignalRow[] = [];
  let dropped = 0;
  candidates.forEach(({ item: i, file }, idx) => {
    const key = relatedKey(i, file);
    if (seen.has(key)) return;
    const place = places[idx];
    if (place === undefined) return;
    if (place === "drop") {
      dropped += 1;
      return;
    }
    seen.add(key);
    rows.push({
      label: i.name,
      ...(i.service.length > 0 ? { detail: i.service } : {}),
      iconId: "file",
      ...(place.action === undefined ? {} : { action: place.action }),
    });
  });
  return { rows, dropped };
}

// Ranked neighbours from the LOCAL index. Reaches no model, exactly as Find
// related and the diagnostics' prior-occurrences search do; it still needs the
// Gateway socket, and is only ever as good as what has been indexed.
export async function relatedSection(
  snapshot: ContextSnapshot,
  deps: SignalDeps,
): Promise<SignalSection> {
  const base = { id: "related" as const, title: SECTION_TITLES.related };
  const query = snapshot.selection ?? snapshot.path;
  if (query === undefined) return { ...base, rows: [], empty: "No file open." };
  const client = deps.client();
  // transient: see blameSection's — a dropped socket is not this file's answer.
  if (client === undefined) return { ...base, rows: [], empty: NEEDS_GATEWAY, transient: true };
  try {
    const items = await client.searchRanked({ name: query, limit: deps.searchLimit() });
    const { rows, dropped } = await relatedRows(items, snapshot, deps);
    if (rows.length === 0) {
      // Hits that were all in another checkout (a worktree window, whose
      // items the index files under the main repository) or another root are
      // not "nothing related" — say why the list is empty.
      if (dropped > 0) {
        return {
          ...base,
          rows,
          empty:
            "The related items in the local index are in another checkout or repository, or no longer on disk, so they are not listed.",
        };
      }
      // Says what is true after the exclusion above: the index may well hold
      // this file, just nothing ELSE that ranks against it.
      return { ...base, rows, empty: "Nothing else in the local index looks related." };
    }
    return { ...base, rows };
  } catch (e: unknown) {
    // transient: see blameSection's catch — a dropped RPC should be retried,
    // not remembered as this line's answer.
    return {
      ...base,
      rows: [{ label: `Search unavailable: ${errMsg(e)}`, iconId: "error" }],
      transient: true,
    };
  }
}

// Degraded connectors, read from the summary the status-bar poll already
// computed — see SignalDeps.connectorHealth. Makes no Gateway call of its
// own, which is why it is registered as a local signal below.
export function connectorsSection(_snapshot: ContextSnapshot, deps: SignalDeps): SignalSection {
  const { names } = deps.connectorHealth();
  return {
    id: "connectors",
    title: SECTION_TITLES.connectors,
    suppressWhenEmpty: true,
    rows: names.map((name) => ({
      label: name,
      detail: "sync failing",
      iconId: "warning",
      action: { kind: "connector", serviceId: name },
    })),
  };
}

// No title here on purpose: both the collector's own section and the
// controller's loading/disconnected/error placeholders read the same
// SECTION_TITLES entry above, so a title on the spec would be a third copy
// nothing reads.
export interface SignalSpec {
  readonly id: SignalId;
  /** Whether collecting this signal needs the Gateway socket. */
  readonly needsGateway: boolean;
  /**
   * A local read answers synchronously — it is a pass over data already in
   * hand — and a Gateway-backed one with a promise. The controller lifts either
   * into the same promise, and a synchronous throw there is handled exactly as
   * a rejection is.
   */
  readonly collect: (
    snapshot: ContextSnapshot,
    deps: SignalDeps,
  ) => SignalSection | Promise<SignalSection>;
  /**
   * What a cached result for this snapshot would be keyed on, or undefined when
   * the signal is not worth caching. Local reads return undefined: they cost
   * nothing, and a cache would only add a way to be stale.
   */
  readonly cacheKey: (snapshot: ContextSnapshot) => string | undefined;
  /**
   * Whether this signal belongs to the snapshot at all. When false the
   * controller gives it no slot, no placeholder and no fetch. Absent means yes.
   */
  readonly applies?: (snapshot: ContextSnapshot) => boolean;
  /** Its disconnected placeholder also renders nothing, as its sections do. */
  readonly suppressWhenEmpty?: true;
}

export const SIGNAL_CATALOG: readonly SignalSpec[] = [
  { id: "problems", needsGateway: false, collect: problemsSection, cacheKey: () => undefined },
  { id: "git", needsGateway: false, collect: gitSection, cacheKey: () => undefined },
  {
    id: "service",
    needsGateway: true,
    collect: serviceSection,
    // Uncached here: the catalog and deploy caches behind it hold the state.
    cacheKey: () => undefined,
  },
  {
    id: "iac",
    needsGateway: true,
    suppressWhenEmpty: true,
    collect: iacSection,
    applies: (s) => s.path !== undefined && isTerraformFile(s.path, s.languageId ?? ""),
    // The drift cache owns freshness.
    cacheKey: () => undefined,
  },
  {
    id: "blame",
    needsGateway: true,
    collect: blameSection,
    // Keyed on the line, so moving WITHIN a line — or scrolling, which fires no
    // cursor event at all — costs nothing.
    cacheKey: (s) =>
      s.path === undefined || s.line === undefined ? undefined : `${s.path}:${s.line}`,
  },
  {
    id: "related",
    needsGateway: true,
    collect: relatedSection,
    // Keyed on the path AND the query, so it is one call per (file, selection)
    // pair rather than one per keystroke — and so two different files with the
    // same selected text never share a cache entry, which would leave the
    // wrong file un-excluded from its own results (relatedSection excludes a
    // row by comparing it to snapshot.path). The selection is already clamped
    // to 300 chars in the snapshot, so this key is bounded. No path at all
    // (no file open) leaves this uncached: cheap, and there is nothing to key
    // it on.
    // The repository root leads the key: two roots in a multi-root window can
    // hold the same relative path, and Related's actions depend on the root.
    cacheKey: (s) =>
      s.path === undefined
        ? undefined
        : `${s.git?.repoRoot ?? ""}\u0000${s.path}:${s.selection ?? ""}`,
  },
  { id: "connectors", needsGateway: false, collect: connectorsSection, cacheKey: () => undefined },
];
