/**
 * How text leaves the extension host for an editor, a browser, a file or the
 * clipboard. Each is the injected seam when a test hands one in.
 */

import type { Core } from "./core.js";
import type { ActivateDeps } from "./deps.js";
import type { EditorHost } from "./editor-host.js";

export function createOpeners(core: Core, deps: ActivateDeps, editor: EditorHost) {
  const { ctx } = core;

  const openReadonlyJson = deps.openReadonlyJson ?? editor.readonlyJsonOpener(ctx);
  const openSource = deps.openSource ?? editor.sourceOpener();
  const saveJson = deps.saveJson ?? editor.proofSaver();
  const realUntitled = editor.untitledOpener();
  const injectedUntitled = deps.openUntitled;
  const openUntitled = async (opts: { fileName: string; content: string }): Promise<void> => {
    await (injectedUntitled ?? realUntitled)(opts);
  };
  const openDiff = deps.openDiff ?? editor.diffOpener(ctx);
  // Your branch: Suggest a fix and Draft reply, both model calls under the
  // "review" gate kind. The client is resolved at call time, so a reconnect
  // never leaves these holding a closed one.
  const writeClipboard = deps.writeClipboard ?? editor.writeClipboard;

  // The real opener hands back a reader of the live buffer, so Copy and open
  // takes the draft as the user edited it; an injected one cannot.
  const openDraft =
    injectedUntitled === undefined
      ? realUntitled
      : async (opts: { fileName: string; content: string }): Promise<undefined> => {
          await injectedUntitled(opts);
          return undefined;
        };
  return {
    openReadonlyJson,
    openSource,
    saveJson,
    openUntitled,
    openDraft,
    openDiff,
    writeClipboard,
  };
}

export type Openers = ReturnType<typeof createOpeners>;
