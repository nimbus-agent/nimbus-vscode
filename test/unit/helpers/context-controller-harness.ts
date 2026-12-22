// A context controller over scripted signal collectors, and what it posted.

import type { ConnectionState } from "../../../src/connection/connection-manager.js";
import { createController } from "../../../src/context/controller.js";
import type { SignalSection, SignalSpec } from "../../../src/context/signals.js";
import { buildSnapshot, type ContextSnapshot } from "../../../src/context/snapshot.js";
import type { Logger } from "../../../src/logging.js";

export const editor = {
  path: "src/a.ts",
  scheme: "file",
  languageId: "typescript",
  line: 1,
  selection: "",
  isDirty: false,
};

export const snap = (generation: number, line = 1): ContextSnapshot =>
  buildSnapshot({ generation, editor: { ...editor, line } });

export const silentLog = {
  error: () => undefined,
  warn: () => undefined,
  info: () => undefined,
  debug: () => undefined,
};

// Records every line logged, prefixed the way the real Logger prefixes them,
// so a test can assert on cadence output the same way a human reads the
// output channel.
function makeRecordingLog(): Logger & { lines: string[] } {
  const lines: string[] = [];
  return {
    lines,
    error: (m) => lines.push(`[error] ${m}`),
    warn: (m) => lines.push(`[warn] ${m}`),
    info: (m) => lines.push(`[info] ${m}`),
    debug: (m) => lines.push(`[debug] ${m}`),
  };
}

export function harness(opts: {
  collect: (snapshot: ContextSnapshot) => Promise<SignalSection>;
  needsGateway?: boolean;
  connected?: boolean;
}) {
  const posted: Array<{ type: string; section?: SignalSection }> = [];
  const listeners: Array<(s: ConnectionState) => void> = [];
  const log = makeRecordingLog();
  // A mutable variable `fire` updates before invoking listeners, so a test
  // that fires "disconnected" actually gets a disconnected `current()` when
  // the resulting refresh reads it — a fixed closure here would silently
  // turn every fired state back into whatever `connected` was at harness
  // creation, and the "drops on disconnect" test would assert nothing real.
  let currentState: ConnectionState = (
    (opts.connected ?? true) ? { kind: "connected" } : { kind: "disconnected" }
  ) as ConnectionState;
  const spec: SignalSpec = {
    id: "blame",
    needsGateway: opts.needsGateway ?? true,
    collect: (s) => opts.collect(s),
    cacheKey: (s) => (s.line === undefined ? undefined : `${s.path}:${s.line}`),
  };
  const controller = createController({
    signals: [spec],
    signalDeps: {
      client: () => undefined,
      now: () => 0,
      searchLimit: () => 20,
      connectorHealth: () => ({ count: 0, names: [] }),
    },
    connection: {
      current: () => currentState,
      onState: (l) => {
        listeners.push(l);
        return { dispose: () => undefined };
      },
    },
    post: (m) => posted.push(m as { type: string; section?: SignalSection }),
    isVisible: () => true,
    log,
  });
  const fire = (s: ConnectionState): void => {
    currentState = s;
    for (const l of listeners) l(s);
  };
  return { controller, posted, fire, log };
}

export const section = (rows: number): SignalSection => ({
  id: "blame",
  title: "History",
  rows: Array.from({ length: rows }, (_, i) => ({ label: `row ${i}` })),
});
