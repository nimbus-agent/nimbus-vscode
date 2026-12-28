// What a signal is given and what it answers, and the words every side of the
// panel must agree on.

import type { RankedSearchItem, WhyPeek } from "@nimbus-dev/client";
import type { CiConclusion } from "../../branch/ci.js";
import type { ConnectorHealthSummary } from "../../connectors/health.js";
import type { IacDriftCache } from "../../iac/drift-cache.js";
import type { RowAction } from "../row-actions.js";
import type { ServiceSignalDeps } from "../service-signal.js";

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
 * docs/architecture.md (the src/context/ row) and docs/architecture/context-panel.md.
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
