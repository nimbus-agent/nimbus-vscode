/**
 * What can be done with one review thread of *Your branch*: mark it handled or
 * not, and open it on the forge.
 */

import type { createBranchView } from "../branch/branch-view.js";
import { type createHandledStore, markOf, prKeyOf } from "../branch/handled.js";
import { safeExternalUrl } from "../branch/safety.js";
import { newerShown, threadToMark } from "../branch/shown.js";
import type { ReviewThread } from "../branch/threads.js";
import type { createWalkController, StepPresenter } from "../branch/walk-controller.js";
import type { createBranchWatcher } from "../branch/watcher.js";
import type { ContextSlot } from "./context-slot.js";
import type { Core } from "./core.js";

export const NO_THREAD =
  "Nimbus: no review thread selected — step to one with Next Review Comment.";

type ThreadSource = "walk" | "view" | "either";

export function createThreadActions(deps: {
  core: Core;
  watcher: ReturnType<typeof createBranchWatcher>;
  handledStore: ReturnType<typeof createHandledStore>;
  stepPresenter: StepPresenter;
  contextPanel: ContextSlot;
  /** Both are built on these actions, so they are reached late. */
  walk: () => ReturnType<typeof createWalkController>;
  view: () => ReturnType<typeof createBranchView>;
}) {
  const { core, watcher: branchWatcher, handledStore, stepPresenter, contextPanel } = deps;
  const { window, log, openExternalUrl } = core;

  // Every key is looked up in the current snapshot: a command never acts on a
  // thread, path or URL its caller handed it.
  const findThread = (
    key: string,
  ): { prKey: string; thread: ReviewThread; prUrl: string | null } | undefined => {
    const s = branchWatcher.current();
    if (s.kind !== "ready" || s.pr === undefined) return undefined;
    const thread = s.reviews?.threads.find((t) => t.key === key);
    if (thread === undefined) return undefined;
    return { prKey: prKeyOf(s.forge.service, s.pr.id), thread, prUrl: s.pr.url };
  };
  const shownThreadFor = (key: string, source: ThreadSource) => {
    if (source === "walk") return deps.walk().shown(key);
    if (source === "view") return deps.view().shown(key);
    return newerShown(deps.walk().shown(key), deps.view().shown(key));
  };
  const setThreadHandled = async (
    key: string,
    handled: boolean,
    reshow: boolean,
    source: ThreadSource,
  ) => {
    const current = findThread(key);
    // Marking records the thread as the clicked surface last showed it, so a
    // reply that landed after the render still re-opens it (shown.ts). A
    // snapshot from a PR that is no longer current marks nothing.
    const found = handled
      ? threadToMark(shownThreadFor(key, source), branchWatcher.current(), key)
      : current;
    if (current === undefined || found === undefined) {
      const s = branchWatcher.current();
      if (s.kind !== "ready" || s.pr === undefined) {
        // The branch moved on (or lost its PR) since the thread was shown.
        void window.showInformationMessage(NO_THREAD, {});
        return;
      }
      log.debug("Your branch: no review thread on this branch has that key; nothing marked");
      return;
    }
    // The mark is the thread's entry ids as shown: any other entry re-opens it,
    // however late the index picks it up and whatever its timestamp says.
    if (handled) await handledStore.mark(found.prKey, key, markOf(found.thread));
    else await handledStore.unmark(found.prKey, key);
    deps.view().refresh();
    // The panel's "N comments left" counts the same marks.
    contextPanel.branchChanged();
    // Clicked in the card: show it again, updated — but only while the step
    // is still on that thread's line, or the hover would pop up elsewhere.
    const active = deps.walk().active();
    if (reshow && active?.key === key && active.anchor !== undefined) {
      await stepPresenter.showHover();
    }
  };
  const openThreadOnForge = async (key: string): Promise<void> => {
    const found = findThread(key);
    if (found === undefined) {
      log.debug("Your branch: no review thread on this branch has that key; nothing opened");
      return;
    }
    const raw = found.thread.root.url;
    const url = safeExternalUrl(raw) ?? safeExternalUrl(found.prUrl);
    if (url !== undefined) {
      await openExternalUrl(url);
      return;
    }
    if (raw || found.prUrl) {
      void window.showWarningMessage("Nimbus: refused to open a link that isn't http(s).");
      return;
    }
    void window.showInformationMessage("Nimbus: this thread has no link to open.", {});
  };

  return { setThreadHandled, openThreadOnForge };
}
