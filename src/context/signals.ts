import { isTerraformFile } from "../iac/terraform.js";
import { iacSection } from "./iac-signal.js";
import { serviceSection } from "./service-signal.js";
import { blameSection } from "./signals/blame.js";
import { connectorsSection, gitSection, problemsSection } from "./signals/local.js";
import { relatedSection } from "./signals/related.js";
import type { SignalDeps, SignalId, SignalSection } from "./signals/shapes.js";
import type { ContextSnapshot } from "./snapshot.js";

// The signals the panel reads, as DATA — the same shape BRIEF_CATALOG uses, so
// adding a signal is one entry here rather than an edit in four files. Seven
// signals: three local reads (problems, git, connectors) and four
// Gateway-backed (service, iac, blame, related).

export { blameSection } from "./signals/blame.js";
export { branchRowLabel, connectorsSection, gitSection, problemsSection } from "./signals/local.js";
export { relatedSection } from "./signals/related.js";
export * from "./signals/shapes.js";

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
