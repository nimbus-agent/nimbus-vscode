import type { DisposableLike, StatusBarItemHandle } from "../vscode-shim.js";
import { formatApprovalsItem, waiting } from "./item.js";
import type { ApprovalsNotice, NotifyTracker } from "./notify.js";
import type { ApprovalsQueueCache, ApprovalsRead } from "./queue-cache.js";

// Reads the approvals queue on connect, on focus, on `approvals.changed`
// (debounced) and just after the earliest waiting proposal lapses (a lapse sends
// no event), plus a poll: every minute until this connection's first event
// proves the Gateway sends them, then every ten. Renders the
// status-bar item and hands new proposals to `announce`. Polling follows the
// connection and either setting: the notification needs the reads even with the
// item hidden. The tracker observes every read, notifications on or off, so
// turning them on later does not replay what was already waiting.

export const APPROVALS_POLL_MS = 60_000;
export const APPROVALS_SLOW_POLL_MS = 600_000;
export const APPROVALS_EVENT_DEBOUNCE_MS = 500;
export const APPROVALS_EXPIRY_MARGIN_MS = 1_000;
/** A lapse further off than this is left to the poll. */
const EXPIRY_HORIZON_MS = 6 * 3_600_000;
export const APPROVALS_FOCUS_MAX_AGE_MS = 60_000;
export const APPROVALS_COMMAND_MAX_AGE_MS = 5_000;

export interface ApprovalsController {
  connected(): void;
  disconnected(): void;
  focused(): void;
  /** The Gateway said the queue changed (`approvals.changed`). */
  changed(ev: { pending: number; nextExpiresAt: number | null }): void;
  settingChanged(): void;
  /**
   * Never rejects; reads past the backoff, renders, observes and returns the read.
   * `fresh` also reads past the cache, for a list that must not repeat one just gone.
   */
  readNow(opts?: { fresh?: true }): Promise<ApprovalsRead>;
  dispose(): void;
}

export interface ApprovalsControllerDeps {
  item: StatusBarItemHandle;
  cache: ApprovalsQueueCache;
  tracker: NotifyTracker;
  showItem(): boolean;
  notify(): boolean;
  isConnected(): boolean;
  now(): number;
  every(ms: number, fn: () => void): DisposableLike;
  after(ms: number, fn: () => void): DisposableLike;
  /** Called, not awaited. */
  announce(n: ApprovalsNotice): void;
}

export function createApprovalsController(deps: ApprovalsControllerDeps): ApprovalsController {
  const { item, cache, tracker } = deps;
  let timer: DisposableLike | undefined;
  let debounce: DisposableLike | undefined;
  let expiry: DisposableLike | undefined;
  /** This connection's Gateway has sent `approvals.changed`, so the poll can be slow. */
  let eventsSeen = false;
  let generation = 0;
  let last: ApprovalsRead | undefined;
  const active = (): boolean => deps.isConnected() && (deps.showItem() || deps.notify());

  const stop = (): void => {
    timer?.dispose();
    timer = undefined;
  };
  const stopAll = (): void => {
    stop();
    debounce?.dispose();
    debounce = undefined;
    expiry?.dispose();
    expiry = undefined;
  };
  const start = (): void => {
    stop();
    const ms = eventsSeen ? APPROVALS_SLOW_POLL_MS : APPROVALS_POLL_MS;
    if (active()) timer = deps.every(ms, () => void read({ maxAgeMs: 0 }));
  };

  /** One read just after the earliest waiting proposal lapses, replacing any earlier schedule. */
  const scheduleExpiry = (expiresAt: readonly number[]): void => {
    expiry?.dispose();
    expiry = undefined;
    const now = deps.now();
    const next = Math.min(...expiresAt.filter((t) => t > now));
    if (!Number.isFinite(next) || next - now > EXPIRY_HORIZON_MS) return;
    expiry = deps.after(next - now + APPROVALS_EXPIRY_MARGIN_MS, () => {
      expiry = undefined;
      void read({ maxAgeMs: 0 });
    });
  };

  const render = (): void => {
    if (!deps.isConnected() || !deps.showItem()) {
      item.hide();
      return;
    }
    const view = formatApprovalsItem(last, cache.lastGood(), deps.now());
    if (view === undefined) {
      item.hide();
      return;
    }
    item.text = view.text;
    item.tooltip = view.tooltip;
    item.command = view.command;
    item.show();
  };

  const apply = (r: ApprovalsRead): void => {
    last = r;
    if (r.kind === "unsupported") stopAll();
    if (r.kind === "ok") {
      scheduleExpiry(r.proposals.map((x) => x.expiresAt));
      const notice = tracker.observe(waiting(r.proposals, deps.now()));
      if (notice !== undefined && deps.notify()) deps.announce(notice);
    }
    render();
  };

  const read = async (opts: { maxAgeMs: number; ignoreBackoff?: true }): Promise<ApprovalsRead> => {
    if (!active()) return { kind: "disconnected" };
    const mine = generation;
    const r = await cache.get(opts);
    if (mine !== generation) return r;
    apply(r);
    return r;
  };

  return {
    connected: () => {
      generation++;
      stopAll();
      eventsSeen = false;
      cache.clear();
      tracker.reset();
      last = undefined;
      if (!active()) return;
      void read({ maxAgeMs: 0 });
      start();
    },
    disconnected: () => {
      generation++;
      stopAll();
      eventsSeen = false;
      cache.clear();
      tracker.reset();
      last = undefined;
      item.hide();
    },
    focused: () => {
      void read({ maxAgeMs: APPROVALS_FOCUS_MAX_AGE_MS });
    },
    changed: () => {
      if (!active()) return;
      if (!eventsSeen) {
        eventsSeen = true;
        start();
      }
      debounce?.dispose();
      debounce = deps.after(APPROVALS_EVENT_DEBOUNCE_MS, () => {
        debounce = undefined;
        void read({ maxAgeMs: 0 });
      });
    },
    settingChanged: () => {
      render();
      if (!active()) {
        stopAll();
        return;
      }
      void read({ maxAgeMs: 0 });
      start();
    },
    readNow: async function readNow(opts?: { fresh?: true }): Promise<ApprovalsRead> {
      if (!deps.isConnected()) return { kind: "disconnected" };
      const mine = generation;
      const maxAgeMs = opts?.fresh === true ? 0 : APPROVALS_COMMAND_MAX_AGE_MS;
      const r = await cache.get({ maxAgeMs, ignoreBackoff: true });
      if (mine !== generation) return readNow(opts);
      apply(r);
      return r;
    },
    dispose: () => {
      stopAll();
      item.dispose();
    },
  };
}
