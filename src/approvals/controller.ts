import type { DisposableLike, StatusBarItemHandle } from "../vscode-shim.js";
import { formatApprovalsItem, waiting } from "./item.js";
import type { ApprovalsNotice, NotifyTracker } from "./notify.js";
import type { ApprovalsQueueCache, ApprovalsRead } from "./queue-cache.js";

// Reads the approvals queue on connect, every minute and on focus, renders the
// status-bar item and hands new proposals to `announce`. Polling follows the
// connection and either setting: the notification needs the reads even with the
// item hidden. The tracker observes every read, notifications on or off, so
// turning them on later does not replay what was already waiting.

export const APPROVALS_POLL_MS = 60_000;
export const APPROVALS_FOCUS_MAX_AGE_MS = 60_000;
export const APPROVALS_COMMAND_MAX_AGE_MS = 5_000;

export interface ApprovalsController {
  connected(): void;
  disconnected(): void;
  focused(): void;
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
  /** Called, not awaited. */
  announce(n: ApprovalsNotice): void;
}

export function createApprovalsController(deps: ApprovalsControllerDeps): ApprovalsController {
  const { item, cache, tracker } = deps;
  let timer: DisposableLike | undefined;
  let generation = 0;
  let last: ApprovalsRead | undefined;
  const active = (): boolean => deps.isConnected() && (deps.showItem() || deps.notify());

  const stop = (): void => {
    timer?.dispose();
    timer = undefined;
  };
  const start = (): void => {
    stop();
    if (active()) timer = deps.every(APPROVALS_POLL_MS, () => void read({ maxAgeMs: 0 }));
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
    if (r.kind === "unsupported") stop();
    if (r.kind === "ok") {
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
      cache.clear();
      tracker.reset();
      last = undefined;
      if (!active()) return;
      void read({ maxAgeMs: 0 });
      start();
    },
    disconnected: () => {
      generation++;
      stop();
      cache.clear();
      tracker.reset();
      last = undefined;
      item.hide();
    },
    focused: () => {
      void read({ maxAgeMs: APPROVALS_FOCUS_MAX_AGE_MS });
    },
    settingChanged: () => {
      render();
      if (!active()) {
        stop();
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
      stop();
      item.dispose();
    },
  };
}
