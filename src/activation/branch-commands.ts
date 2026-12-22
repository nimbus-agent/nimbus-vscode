/**
 * The commands on *Your branch* and its review threads.
 */

import { openDeployCheck } from "../branch/deploy-check-commands.js";
import { safeExternalUrl } from "../branch/safety.js";
import { markSource } from "../branch/shown.js";
import { NO_THREAD } from "./branch-threads.js";
import type { Core } from "./core.js";
import type { EditorCommands } from "./editor-commands.js";
import type { Openers } from "./openers.js";
import type { ServiceCaches } from "./service-caches.js";
import type { YourBranch } from "./your-branch.js";

export function registerBranchCommands(deps: {
  core: Core;
  branch: YourBranch;
  reviewCommands: EditorCommands["reviewCommands"];
  caches: ServiceCaches;
  openReadonlyJson: Openers["openReadonlyJson"];
}): void {
  const { core, branch, reviewCommands, openReadonlyJson } = deps;
  const { window, log, register, openExternalUrl } = core;
  const { walk, setThreadHandled, openThreadOnForge, setShowHandled } = branch;
  const { catalog: catalogCache, deployCheck: deployCheckCache } = deps.caches;

  // Your branch's commands. openUrl takes a row's argument, which comes from a
  // third party (a PR's url), so it re-checks what it is handed rather than
  // trusting the row that built it.
  register("nimbus.branch.openUrl", async (raw?: unknown) => {
    const url = safeExternalUrl(typeof raw === "string" ? raw : undefined);
    if (url === undefined) {
      void window.showWarningMessage("Nimbus: refused to open a link that isn't http(s).");
      return;
    }
    await openExternalUrl(url);
  });

  // The review walkthrough's commands. A thread argument is a key (a hover
  // link), a row node carrying `payload.key`, or nothing — the active step.
  // Anything else acts on nothing: an invalid argument never falls back to the
  // active step, which would mark a thread the user did not point at.
  register("nimbus.branch.nextComment", () => walk.next());
  register("nimbus.branch.previousComment", () => walk.previous());
  register("nimbus.branch.goToComment", async (key?: unknown) => {
    if (typeof key === "string") await walk.goTo(key);
  });
  const threadKeyOf = (raw: unknown): string | null | undefined => {
    if (raw === undefined) return walk.active()?.key;
    if (typeof raw === "string") return raw;
    if (typeof raw !== "object" || raw === null) return null;
    const payload = (raw as { payload?: unknown }).payload;
    if (typeof payload !== "object" || payload === null) return null;
    const key = (payload as { key?: unknown }).key;
    return typeof key === "string" ? key : null;
  };
  const threadCommand =
    (act: (key: string, raw: unknown) => Promise<void>, onNone: () => void) =>
    async (raw?: unknown): Promise<void> => {
      const key = threadKeyOf(raw);
      if (key === null) {
        log.debug("Your branch: ignored an argument that names no review thread");
        return;
      }
      if (key === undefined) {
        onNone();
        return;
      }
      await act(key, raw);
    };
  const sayNoThread = (): void => {
    void window.showInformationMessage(NO_THREAD, {});
  };
  // A string argument came from the card's link: that is where to re-show it.
  register(
    "nimbus.branch.markHandled",
    threadCommand(
      (key, raw) => setThreadHandled(key, true, typeof raw === "string", markSource(raw)),
      sayNoThread,
    ),
  );
  register(
    "nimbus.branch.markUnhandled",
    threadCommand(
      (key, raw) => setThreadHandled(key, false, typeof raw === "string", markSource(raw)),
      sayNoThread,
    ),
  );
  register(
    "nimbus.branch.openOnForge",
    threadCommand(
      (key) => openThreadOnForge(key),
      () => log.debug("Your branch: Open on Forge with no review thread selected"),
    ),
  );
  register(
    "nimbus.branch.suggestFix",
    threadCommand((key) => reviewCommands.suggestFix(key), sayNoThread),
  );
  register(
    "nimbus.branch.draftReply",
    threadCommand((key) => reviewCommands.draftReply(key), sayNoThread),
  );

  register("nimbus.branch.showHandled", () => setShowHandled(true));
  register("nimbus.branch.hideHandled", () => setShowHandled(false));
  // Opens the full check for a row. The row's verdict is never trusted: the
  // check is re-read through the cache, and the arguments must be two strings.
  register("nimbus.branch.openDeployCheck", (...raw: unknown[]) =>
    openDeployCheck(raw, {
      catalog: catalogCache,
      deploy: deployCheckCache,
      open: openReadonlyJson,
      message: (text) => void window.showInformationMessage(text, {}),
      safeUrl: safeExternalUrl,
    }),
  );
}
