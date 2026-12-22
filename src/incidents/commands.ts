import type { IncidentSummary, IncidentVersion } from "@nimbus-dev/client";
import type { CommandUi } from "../command-ui.js";
import { EDITOR_APPROVALS_VERSION, type VersionReader } from "../gateway-version.js";
import { plainLine } from "../markdown-text.js";
import { isMethodNotFound, rpcErrorToken, type UnsupportedLatch } from "../rpc-errors.js";
import { formatTabTime } from "../sidebar/relative-time.js";
import { readAdvisory } from "./advisory.js";
import type { IncidentsClientLike } from "./client.js";
import { classifyIncidentError, type IncidentMethod, latchedIncident } from "./errors.js";
import { CONNECTION_CHANGED, type IncidentsView } from "./incidents-view.js";
import { type IncidentLoad, incidentPickText, NO_DATA_ROW, NONE_ROW } from "./list.js";
import { PROPOSALS_METHOD, type ProposalsClientLike, readProposals } from "./proposals-client.js";
import { CASCADE_READ_LIMIT, CASCADE_TITLE, cascadeOutcome } from "./render-cascade.js";
import {
  FINDINGS_LIMIT,
  type FindingsScope,
  findingsTitle,
  renderFindings,
} from "./render-findings.js";
import type { ProposalsSection } from "./render-proposals.js";
import { recordMissingMessage, recordTitle, renderRecord } from "./render-record.js";
import { renderTimeline, timelineTitle } from "./render-timeline.js";

// The incident commands, over injected deps. A row resolves only through the
// view's host-held map; anything else falls back to a pick over the view's
// last load. Every read is the Gateway's local records and reaches no model,
// so nothing here is gated. No `vscode`.

export const RECORD_PROGRESS = "Reading the incident record…";
export const TIMELINE_PROGRESS = "Reading the incident timeline…";
export const FINDINGS_PROGRESS = "Reading the incident findings…";
export const CASCADE_PROGRESS = "Reading the open incidents…";
export const VERSION_PICK = "Which earlier version?";
export const ONE_VERSION = "This incident has only one version of its timeline.";
export const VERSION_GONE = "That version of the timeline is no longer stored.";
export const PICK_PLACEHOLDER = "Pick an incident";

const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const RETRY = "Retry";
const NOTIFY_MAX = 80;
const PROPOSALS_TIMEOUT_MS = 30_000;
const PROPOSALS_UNSUPPORTED = "This Gateway cannot list remediation proposals.";

/** The incident reads, plus the proposals read and the version it is gated on. */
export type IncidentCommandClient = IncidentsClientLike & ProposalsClientLike & VersionReader;

export interface IncidentCommandDeps extends CommandUi {
  view: Pick<IncidentsView, "ensureLoaded" | "lastLoad" | "resolve" | "refresh">;
  client(): IncidentCommandClient | undefined;
  latch: UnsupportedLatch;
  /** Whether a client's Gateway is at least a version; cached per client. */
  versionGate: { atLeast(c: VersionReader, floor: string): Promise<boolean> };
}

interface IncidentPick {
  label: string;
  description: string;
  summary: IncidentSummary;
}

export function createIncidentCommands(deps: IncidentCommandDeps): {
  showRecord(arg?: unknown): Promise<void>;
  showTimeline(arg?: unknown): Promise<void>;
  showFindings(arg?: unknown): Promise<void>;
  showTimelineVersion(arg?: unknown): Promise<void>;
  showFindingsAll(arg?: unknown): Promise<void>;
  showCascade(): Promise<void>;
  refresh(): void;
} {
  /** Before any load or pick: a latched or disconnected Gateway is told, not asked. */
  function unavailable(method: IncidentMethod): boolean {
    const latched = latchedIncident(method, deps.latch);
    if (latched !== undefined) {
      void deps.warn(latched);
      return true;
    }
    if (deps.client() === undefined) {
      void deps.info(NOT_CONNECTED);
      return true;
    }
    return false;
  }

  /** The load's rows to pick from, or undefined once the user has been told why there are none. */
  async function pickable(): Promise<IncidentSummary[] | undefined> {
    let load: IncidentLoad = deps.view.lastLoad() ?? (await deps.view.ensureLoaded());
    for (;;) {
      switch (load.kind) {
        case "rows":
          return [...load.open, ...load.recent];
        case "none":
          void deps.info(NONE_ROW);
          return undefined;
        case "no_data":
          void deps.info(NO_DATA_ROW);
          return undefined;
        case "unsupported":
          void deps.warn(load.message);
          return undefined;
        case "failed": {
          if (deps.client() === undefined) {
            void deps.info(NOT_CONNECTED);
            return undefined;
          }
          const message = `Could not list incidents: ${plainLine(load.message, NOTIFY_MAX)}`;
          const choice = await deps.error(message, RETRY);
          if (choice !== RETRY) return undefined;
          load = await deps.view.ensureLoaded({ force: true });
        }
      }
    }
  }

  /** The row's own summary, or one the user picks from the last load. */
  async function target(arg: unknown): Promise<IncidentSummary | undefined> {
    const resolved = deps.view.resolve(arg);
    if (resolved !== undefined) return resolved;
    const summaries = await pickable();
    if (summaries === undefined) return undefined;
    const now = deps.now();
    const items: IncidentPick[] = summaries.map((s) => ({
      ...incidentPickText(s, now),
      summary: s,
    }));
    const picked = await deps.pick(items, { placeHolder: PICK_PLACEHOLDER });
    return picked?.summary;
  }

  function resolveClient(
    method: IncidentMethod,
    origin: IncidentCommandClient | undefined,
  ): IncidentCommandClient | undefined {
    const latched = latchedIncident(method, deps.latch);
    if (latched !== undefined) {
      void deps.warn(latched);
      return undefined;
    }
    const c = deps.client();
    if (c === undefined) {
      void deps.info(NOT_CONNECTED);
      return undefined;
    }
    if (origin !== undefined && c !== origin) {
      void deps.warn(CONNECTION_CHANGED);
      return undefined;
    }
    return c;
  }

  async function handleReadError(
    e: unknown,
    c: IncidentCommandClient,
    method: IncidentMethod,
    what: string,
    invalidMessage?: string,
  ): Promise<boolean> {
    // An answer from a connection that has since been replaced says
    // nothing about this one: neither latch it nor re-send there.
    const current = deps.client();
    if (current !== c) {
      if (current === undefined) void deps.info(NOT_CONNECTED);
      else void deps.warn(CONNECTION_CHANGED);
      return false;
    }
    const f = classifyIncidentError(e, method, deps.latch, deps.log);
    if (invalidMessage !== undefined && (f.kind === "notFound" || f.kind === "invalid")) {
      void deps.warn(invalidMessage);
      return false;
    }
    switch (f.kind) {
      case "unsupported":
      case "notFound":
        void deps.warn(f.message);
        return false;
      case "invalid":
        void deps.error(plainLine(f.message, NOTIFY_MAX));
        return false;
      case "failed": {
        const message = `Nimbus: could not read the incident ${what}: ${plainLine(f.message, NOTIFY_MAX)}`;
        const choice = await deps.error(message, RETRY);
        return choice === RETRY;
      }
    }
  }

  /**
   * One read, with the latch, the connection check and Retry. Only the read
   * sits in the try: a render or open failure is not a failed read, and its
   * Retry would re-send a request that already succeeded. `origin` is the
   * client whose load the incident came from: once it is replaced, the id is
   * not re-sent to another Gateway.
   */
  async function read<T>(
    method: IncidentMethod,
    progress: string,
    what: string,
    origin: IncidentCommandClient | undefined,
    call: (c: IncidentCommandClient) => Promise<T>,
    invalidMessage?: string,
  ): Promise<T | undefined> {
    for (;;) {
      const c = resolveClient(method, origin);
      if (c === undefined) return undefined;
      try {
        return await deps.withProgress(progress, () => call(c));
      } catch (e) {
        const shouldRetry = await handleReadError(e, c, method, what, invalidMessage);
        if (!shouldRetry) return undefined;
      }
    }
  }

  /** Read beside each tab's own read, so a switch flipped at the terminal shows at once. Never rejects. */
  function advisoryOf(c: IncidentCommandClient): Promise<boolean> {
    return readAdvisory(c, deps.latch, deps.log);
  }

  /**
   * The proposals section, or undefined for today's tab (latched, or a Gateway
   * before 12.13.0, where listing them would store them). Never rejects; a
   * failure is one sentence in the tab and a token in the log.
   */
  async function proposalsOf(
    c: IncidentCommandClient,
    id: string,
  ): Promise<ProposalsSection | undefined> {
    if (deps.latch.get(PROPOSALS_METHOD) !== undefined) return undefined;
    if (!(await deps.versionGate.atLeast(c, EDITOR_APPROVALS_VERSION))) return undefined;
    try {
      const result = await readProposals(c, id, PROPOSALS_TIMEOUT_MS);
      if (result.derived === undefined) {
        deps.log.warn(
          "incident proposals: the result has no derived list, so the Gateway stored them",
        );
        return { kind: "stored" };
      }
      return { kind: "read", result };
    } catch (e) {
      if (isMethodNotFound(e)) {
        deps.latch.set(PROPOSALS_METHOD, PROPOSALS_UNSUPPORTED);
        deps.log.info("incident proposals: the Gateway has no such method");
        return undefined;
      }
      deps.log.debug(`incident proposals: read failed (${rpcErrorToken(e) ?? "no token"})`);
      return { kind: "failed" };
    }
  }

  async function showRecord(arg?: unknown): Promise<void> {
    if (unavailable("incident.get")) return;
    const origin = deps.client();
    const s = await target(arg);
    if (s === undefined) return;
    // The proposals are read only once the record is known to exist.
    const got = await read("incident.get", RECORD_PROGRESS, "record", origin, (c) =>
      Promise.all([
        c
          .incidentGet(s.id)
          .then(
            async (r) => [r, r.record === null ? undefined : await proposalsOf(c, s.id)] as const,
          ),
        advisoryOf(c),
      ]),
    );
    if (got === undefined) return;
    const [[r, proposals], advisory] = got;
    if (r.record === null) {
      // Its Gateway parts are clamped inside; the sentence is kept whole.
      void deps.info(recordMissingMessage(r));
      return;
    }
    await deps.open(recordTitle(s.id), renderRecord(r.record, deps.now(), advisory, proposals));
  }

  async function showTimeline(arg?: unknown): Promise<void> {
    if (unavailable("incident.timeline")) return;
    const origin = deps.client();
    const s = await target(arg);
    if (s === undefined) return;
    const got = await read("incident.timeline", TIMELINE_PROGRESS, "timeline", origin, (c) =>
      Promise.all([c.incidentTimeline({ id: s.id }), advisoryOf(c)]),
    );
    if (got === undefined) return;
    const [r, advisory] = got;
    await deps.open(timelineTitle(s.id), renderTimeline(r, deps.now(), advisory));
  }

  async function showFindings(arg?: unknown): Promise<void> {
    await findings(arg, false);
  }

  async function findings(arg: unknown, includeCleared: boolean): Promise<void> {
    if (unavailable("incident.findings")) return;
    let scope: FindingsScope = { kind: "all" };
    // Only a scope taken from an incident ties the read to its connection.
    let origin: IncidentCommandClient | undefined;
    if (arg !== undefined) {
      origin = deps.client();
      const s = await target(arg);
      if (s === undefined) return;
      scope = s.service === null ? { kind: "unmapped" } : { kind: "service", service: s.service };
    }
    const r = await read("incident.findings", FINDINGS_PROGRESS, "findings", origin, (c) =>
      c.incidentFindings(
        includeCleared ? { all: true, limit: FINDINGS_LIMIT } : { limit: FINDINGS_LIMIT },
      ),
    );
    if (r === undefined) return;
    await deps.open(
      findingsTitle(scope, includeCleared),
      renderFindings(r, scope, deps.now(), includeCleared),
    );
  }

  /** Integer versions from 1 up to, not including, the current one: deduped, newest first. */
  function earlierVersions(
    versions: readonly IncidentVersion[],
    current: number,
  ): IncidentVersion[] {
    const seen = new Set<number>();
    const out: IncidentVersion[] = [];
    for (const v of versions) {
      const n = v.version;
      if (!Number.isInteger(n) || n < 1 || n >= current || seen.has(n)) continue;
      seen.add(n);
      out.push(v);
    }
    return out.sort((a, b) => b.version - a.version);
  }

  async function showTimelineVersion(arg?: unknown): Promise<void> {
    if (unavailable("incident.get") || unavailable("incident.timeline")) return;
    const origin = deps.client();
    const s = await target(arg);
    if (s === undefined) return;
    const g = await read("incident.get", RECORD_PROGRESS, "record", origin, (c) =>
      c.incidentGet(s.id),
    );
    if (g === undefined) return;
    if (g.record === null) {
      void deps.info(recordMissingMessage(g));
      return;
    }
    // The versions belong to the Gateway that answered: once it is replaced,
    // a version number means nothing to the new one.
    const now = deps.client();
    if (now !== origin) {
      if (now === undefined) void deps.info(NOT_CONNECTED);
      else void deps.warn(CONNECTION_CHANGED);
      return;
    }
    const versions = earlierVersions(
      Array.isArray(g.record.versions) ? g.record.versions : [],
      g.record.summary.version,
    );
    if (versions.length === 0) {
      void deps.info(ONE_VERSION);
      return;
    }
    const at = deps.now();
    const picked = await deps.pick(
      versions.map((v) => ({
        label: `Version ${v.version}`,
        description: `assembled ${formatTabTime(at, v.assembledAtMs)}`,
        version: v.version,
      })),
      { placeHolder: VERSION_PICK },
    );
    if (picked === undefined) return;
    const got = await read(
      "incident.timeline",
      TIMELINE_PROGRESS,
      "timeline",
      origin,
      (c) =>
        Promise.all([c.incidentTimeline({ id: s.id, version: picked.version }), advisoryOf(c)]),
      VERSION_GONE,
    );
    if (got === undefined) return;
    const [r, advisory] = got;
    await deps.open(timelineTitle(s.id, r.version), renderTimeline(r, deps.now(), advisory));
  }

  async function showCascade(): Promise<void> {
    if (unavailable("incident.list")) return;
    const r = await read("incident.list", CASCADE_PROGRESS, "list", undefined, (c) =>
      c.incidentList({ open: true, cascade: true, limit: CASCADE_READ_LIMIT }),
    );
    if (r === undefined) return;
    const o = cascadeOutcome(r, deps.log);
    if (o.kind === "message") {
      void deps.info(o.text);
      return;
    }
    await deps.open(CASCADE_TITLE, o.markdown);
  }

  return {
    showRecord,
    showTimeline,
    showFindings,
    showTimelineVersion,
    showFindingsAll: (arg?: unknown) => findings(arg, true),
    showCascade,
    refresh: () => deps.view.refresh(),
  };
}
