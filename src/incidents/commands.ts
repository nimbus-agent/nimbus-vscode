import type { IncidentSummary } from "@nimbus-dev/client";
import type { CommandUi } from "../command-ui.js";
import { plainLine } from "../markdown-text.js";
import type { UnsupportedLatch } from "../rpc-errors.js";
import type { IncidentsClientLike } from "./client.js";
import { classifyIncidentError, type IncidentMethod, latchedIncident } from "./errors.js";
import { CONNECTION_CHANGED, type IncidentsView } from "./incidents-view.js";
import { type IncidentLoad, incidentPickText, NO_DATA_ROW, NONE_ROW } from "./list.js";
import {
  FINDINGS_LIMIT,
  type FindingsScope,
  findingsTitle,
  renderFindings,
} from "./render-findings.js";
import { recordMissingMessage, recordTitle, renderRecord } from "./render-record.js";
import { renderTimeline, timelineTitle } from "./render-timeline.js";

// The incident commands, over injected deps. A row resolves only through the
// view's host-held map; anything else falls back to a pick over the view's
// last load. Every read is the Gateway's local records and reaches no model,
// so nothing here is gated. No `vscode`.

export const RECORD_PROGRESS = "Reading the incident record…";
export const TIMELINE_PROGRESS = "Reading the incident timeline…";
export const FINDINGS_PROGRESS = "Reading the incident findings…";
export const PICK_PLACEHOLDER = "Pick an incident";

const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const RETRY = "Retry";
const NOTIFY_MAX = 80;

export interface IncidentCommandDeps extends CommandUi {
  view: Pick<IncidentsView, "ensureLoaded" | "lastLoad" | "resolve" | "refresh">;
  client(): IncidentsClientLike | undefined;
  latch: UnsupportedLatch;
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
    origin: IncidentsClientLike | undefined,
  ): IncidentsClientLike | undefined {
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
    c: IncidentsClientLike,
    method: IncidentMethod,
    what: string,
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
    origin: IncidentsClientLike | undefined,
    call: (c: IncidentsClientLike) => Promise<T>,
  ): Promise<T | undefined> {
    for (;;) {
      const c = resolveClient(method, origin);
      if (c === undefined) return undefined;
      try {
        return await deps.withProgress(progress, () => call(c));
      } catch (e) {
        const shouldRetry = await handleReadError(e, c, method, what);
        if (!shouldRetry) return undefined;
      }
    }
  }

  async function showRecord(arg?: unknown): Promise<void> {
    if (unavailable("incident.get")) return;
    const origin = deps.client();
    const s = await target(arg);
    if (s === undefined) return;
    const r = await read("incident.get", RECORD_PROGRESS, "record", origin, (c) =>
      c.incidentGet(s.id),
    );
    if (r === undefined) return;
    if (r.record === null) {
      // Its Gateway parts are clamped inside; the sentence is kept whole.
      void deps.info(recordMissingMessage(r));
      return;
    }
    await deps.open(recordTitle(s.id), renderRecord(r.record, deps.now()));
  }

  async function showTimeline(arg?: unknown): Promise<void> {
    if (unavailable("incident.timeline")) return;
    const origin = deps.client();
    const s = await target(arg);
    if (s === undefined) return;
    const r = await read("incident.timeline", TIMELINE_PROGRESS, "timeline", origin, (c) =>
      c.incidentTimeline({ id: s.id }),
    );
    if (r === undefined) return;
    await deps.open(timelineTitle(s.id), renderTimeline(r, deps.now()));
  }

  async function showFindings(arg?: unknown): Promise<void> {
    if (unavailable("incident.findings")) return;
    let scope: FindingsScope = { kind: "all" };
    // Only a scope taken from an incident ties the read to its connection.
    let origin: IncidentsClientLike | undefined;
    if (arg !== undefined) {
      origin = deps.client();
      const s = await target(arg);
      if (s === undefined) return;
      scope = s.service === null ? { kind: "unmapped" } : { kind: "service", service: s.service };
    }
    const r = await read("incident.findings", FINDINGS_PROGRESS, "findings", origin, (c) =>
      c.incidentFindings({ limit: FINDINGS_LIMIT }),
    );
    if (r === undefined) return;
    await deps.open(findingsTitle(scope), renderFindings(r, scope, deps.now()));
  }

  return {
    showRecord,
    showTimeline,
    showFindings,
    refresh: () => deps.view.refresh(),
  };
}
