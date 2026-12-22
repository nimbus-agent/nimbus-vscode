import type { Logger } from "../logging.js";
import { errMsg } from "../logging.js";
import type { SidebarConnection } from "../sidebar/tree-view.js";
import { createSectionCache } from "./controller/section-cache.js";
import { disconnectedSection, errorSection, loadingSection } from "./controller/sections.js";
import { offersFor } from "./offers.js";
import type { HostToContextView } from "./protocol.js";
import type { SignalDeps, SignalId, SignalSection, SignalSpec } from "./signals.js";
import type { ContextSnapshot } from "./snapshot.js";

// Everything that makes a Gateway-backed signal affordable: an LRU cache keyed
// by what each signal actually depends on, in-flight coalescing, a generation
// fence, and invalidation. Pure — no vscode, no timers. Debounce stays in the
// glue file, where the events are.
//
// SidebarConnection is reused rather than re-declared: it is the two-member
// slice (current + onState) every sidebar view already programs against, and
// the real ConnectionManager satisfies it structurally.

const DEFAULT_CACHE_LIMIT = 50;

export interface ControllerDeps {
  readonly signals: readonly SignalSpec[];
  readonly signalDeps: SignalDeps;
  readonly connection: SidebarConnection;
  readonly post: (message: HostToContextView) => void;
  readonly isVisible: () => boolean;
  readonly log: Logger;
  readonly cacheLimit?: number;
}

export interface ContextController {
  collect(snapshot: ContextSnapshot): Promise<void>;
  /** Drop every cached entry collected while the editor was at this path. */
  invalidatePath(path: string): void;
  invalidateSignal(id: SignalId): void;
  invalidateAll(): void;
  dispose(): void;
}

export function createController(deps: ControllerDeps): ContextController {
  const limit = deps.cacheLimit ?? DEFAULT_CACHE_LIMIT;
  const cache = createSectionCache(deps.signals, deps.signalDeps, limit);
  let generation = 0;
  let lastSnapshot: ContextSnapshot | undefined;
  let disposed = false;
  const post = (message: HostToContextView): void => {
    // Nothing should reach a torn-down view: dispose() does not touch
    // `generation`, so the ordinary fence below cannot catch this on its own.
    if (disposed) return;
    deps.post(message);
  };

  // cache.resolve, with a failure turned into a section rather than a throw.
  const sectionFor = async (
    spec: SignalSpec,
    snapshot: ContextSnapshot,
  ): Promise<SignalSection> => {
    try {
      return await cache.resolve(spec, snapshot);
    } catch (e: unknown) {
      deps.log.warn(`context signal ${spec.id} failed: ${errMsg(e)}`);
      return errorSection(spec, e);
    }
  };

  const runOne = async (
    spec: SignalSpec,
    snapshot: ContextSnapshot,
    mine: number,
  ): Promise<void> => {
    const section = await sectionFor(spec, snapshot);
    // The fence: a later snapshot has overtaken this one, so this answer is
    // about a line or file the user has already left.
    if (mine !== generation) return;
    post({ type: "section", generation: mine, section });
  };

  // Decides how each signal is served for this snapshot, and fills what can be
  // filled without waiting for the Gateway.
  const plan = (snapshot: ContextSnapshot, connected: boolean) => {
    // Filled in signal order. A slot stays undefined only until the local
    // collection filling it resolves, which the await below waits for.
    const slots: Array<SignalSection | undefined> = deps.signals.map(() => undefined);
    const toRun: SignalSpec[] = [];
    const locals: Array<Promise<void>> = [];
    // How each signal was served, built from the very branch below that
    // already decides it — not a second pass over the signals — so the debug
    // line below can never drift from what collect() actually did.
    const served: Array<{ id: SignalId; how: "skipped" | "cached" | "local" | "fetch" }> = [];
    deps.signals.forEach((spec, index) => {
      // Not this file's business: no slot, no placeholder, no fetch.
      if (spec.applies?.(snapshot) === false) return;
      if (spec.needsGateway && !connected) {
        slots[index] = disconnectedSection(spec);
        served.push({ id: spec.id, how: "skipped" });
        return;
      }
      const key = spec.cacheKey(snapshot);
      const cached = key === undefined ? undefined : cache.cached(spec.id, key);
      if (cached !== undefined) {
        slots[index] = cached;
        served.push({ id: spec.id, how: "cached" });
        return;
      }
      if (!spec.needsGateway) {
        // A local read costs nothing but a synchronous pass over data already
        // in hand, so it rides the FIRST render with its real rows. Marking it
        // "Loading…" instead repainted the signals mount twice for every
        // collection and made a screen reader announce a loading row on every
        // cursor rest — for a section that was never going to be late.
        locals.push(
          sectionFor(spec, snapshot).then((section) => {
            slots[index] = section;
          }),
        );
        served.push({ id: spec.id, how: "local" });
        return;
      }
      slots[index] = loadingSection(spec);
      toRun.push(spec);
      served.push({ id: spec.id, how: "fetch" });
    });
    return { slots, toRun, locals, served };
  };

  const collect = async (snapshot: ContextSnapshot): Promise<void> => {
    // Matches post()'s discipline. A glue-side collection can sit awaiting git
    // across a dispose(), and resuming into RPCs whose answers are then thrown
    // away helps nobody.
    if (disposed || !deps.isVisible()) return;
    generation += 1;
    const mine = generation;
    lastSnapshot = snapshot;
    const connected = deps.connection.current().kind === "connected";

    const { slots, toRun, locals, served } = plan(snapshot, connected);

    // One line per collection, at debug. The cadence of this surface —
    // debounce tiers, cache hits, git churn — is otherwise unobservable,
    // which made four points of the PR 1 and PR 2 checklists unanswerable in
    // a real editor. Debug and not info: this fires on every cursor rest.
    const howServed = served.map((s) => `${s.id}=${s.how}`).join(" ");
    const where = `${snapshot.path ?? "(no file)"}:${snapshot.line ?? "-"}`;
    deps.log.debug(`context collect #${mine} ${where} [${howServed}]`);

    // Awaited only when there is something to await, so a collection with no
    // local work still posts its render in the same turn it was asked for.
    if (locals.length > 0) {
      await Promise.all(locals);
      // A newer collection overtook us while the local reads resolved; its
      // render is the current one and this one must not clobber it.
      if (mine !== generation) return;
    }

    post({
      type: "render",
      generation: mine,
      sections: slots.filter((s): s is SignalSection => s !== undefined),
      offers: offersFor(snapshot),
      isDirty: snapshot.isDirty,
    });

    await Promise.all(toRun.map((spec) => runOne(spec, snapshot, mine)));
  };

  const refresh = (reason: string): void => {
    const snapshot = lastSnapshot;
    if (snapshot === undefined || !deps.isVisible()) return;
    void collect(snapshot).catch((e: unknown) => deps.log.warn(`context ${reason}: ${errMsg(e)}`));
  };

  const sub = deps.connection.onState((state) => {
    // Nothing cached survives a state change in either direction: the index
    // can change while we are away, and this counts as an invalidation too —
    // an in-flight answer from before the state flipped must not land in a
    // cache that has just been declared stale.
    cache.invalidateWhere(() => true);
    // Both halves refresh, and for symmetrical reasons. Losing the Gateway must
    // replace stale blame and related answers with "Needs the Nimbus Gateway"
    // rather than leaving results on screen that read as current; regaining it
    // must fill them back in without waiting for the user to move the cursor.
    refresh(
      state.kind === "connected"
        ? "re-collect after reconnect failed"
        : "clear after disconnect failed",
    );
  });

  return {
    collect,
    invalidatePath: (path) => cache.invalidateWhere((p) => p === path),
    invalidateSignal: (id) => cache.invalidateSignal(id),
    invalidateAll: () => cache.invalidateWhere(() => true),
    dispose: () => {
      disposed = true;
      sub.dispose();
      cache.clear();
    },
  };
}
