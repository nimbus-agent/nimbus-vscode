/**
 * The commands that act on the code in the editor: the review actions, the SCM
 * trio, the pull-request draft and Open Referenced Item.
 */
import { realpath as nodeRealpath } from "node:fs/promises";

import { looksBinaryFile } from "../branch/binary-file.js";
import { isFileDirty } from "../branch/dirty.js";
import { createReviewCommands } from "../branch/review-commands.js";
import type { createEgressGate } from "../egress/gate.js";
import { gateRawAgentInvoke, type ProgressRunner } from "../egress/gated-client.js";
import { errMsg } from "../logging.js";
import { createOpenReference } from "../reference-commands.js";
import { createScmCommands } from "../scm/commands.js";
import { createPrCommands } from "../scm/pr-commands.js";
import { readRegularFile } from "../scm/read-regular-file.js";

import type { Core } from "./core.js";
import type { ActivateDeps } from "./deps.js";
import type { EditorHost } from "./editor-host.js";
import type { ForgeLookup } from "./forge-lookup.js";
import type { Openers } from "./openers.js";
import type { YourBranch } from "./your-branch.js";

export function createEditorCommands(deps: {
  core: Core;
  egressGate: ReturnType<typeof createEgressGate>;
  runWithProgress: ProgressRunner;
  branch: YourBranch;
  forge: ForgeLookup;
  openers: Openers;
  editor: EditorHost;
  overrides: Pick<ActivateDeps, "selectionOffsets">;
}) {
  const { core, egressGate, runWithProgress, branch, editor, overrides } = deps;
  const { window, workspace, settings, log, nimbus } = core;
  const { watcher: branchWatcher, activeFile: branchActiveFile } = branch;
  const branchFileChanged = branch.fileChanged;
  const { gitApi } = deps.forge;
  const { openReadonlyJson, openUntitled, openDraft, openDiff, writeClipboard } = deps.openers;

  // Your branch: Suggest a fix and Draft reply, both model calls under the
  // "review" gate kind. The client is resolved at call time, so a reconnect
  // never leaves these holding a closed one.
  const reviewCommands = createReviewCommands({
    state: () => branchWatcher.current(),
    invoke: () => {
      const client = nimbus();
      return client === undefined
        ? undefined
        : gateRawAgentInvoke(client, egressGate, "review", runWithProgress);
    },
    agent: () => settings.askAgent(),
    textOf: async (absPath) => {
      try {
        return (await workspace.openTextDocument(absPath)).getText();
      } catch (e) {
        log.debug(`Your branch: could not read a commented file: ${errMsg(e)}`);
        return undefined;
      }
    },
    looksBinary: looksBinaryFile,
    realpath: async (p) => {
      try {
        return await nodeRealpath(p);
      } catch {
        return undefined;
      }
    },
    fileChanged: branchFileChanged,
    fileDirty: (root, p) => isFileDirty(workspace.textDocuments, root, p),
    openDiff,
    openUntitled: openDraft,
    copy: writeClipboard,
    // Unlike openExternalUrl, this says whether the browser opened, so Draft
    // reply can tell the user when it did not.
    openExternal: async (url) => {
      try {
        return await editor.openExternal(url);
      } catch (e) {
        log.warn(`openExternal failed: ${errMsg(e)}`);
        return false;
      }
    },
    window: window,
    log,
  });
  // Computed here because it needs the real editor's Position→offset mapping;
  // the shim's TextEditorLike deliberately stays narrow.
  const selectionOffsets = overrides.selectionOffsets ?? editor.selectionOffsets;

  const scm = createScmCommands({
    git: gitApi,
    client: () => {
      const client = nimbus();
      return client === undefined
        ? undefined
        : {
            agentInvoke: gateRawAgentInvoke(client, egressGate, "scm", runWithProgress),
            egressProveWindow: (p) => client.egressProveWindow(p),
          };
    },
    window: window,
    agent: () => settings.askAgent(),
    skipSecretFiles: () => settings.scmSkipSecretFiles(),
    egressProofTrailer: () => settings.scmEgressProofTrailer(),
    selectionOffsets,
    openReadonly: openReadonlyJson,
    openUntitled,
    openDiff,
    log,
  });

  // Its own invoker, bound to "prDescription": the SCM trio's "Always send
  // here" must not silently cover a command that sends more (commit messages
  // and the template as well as the diff).
  const prCommands = createPrCommands({
    git: gitApi,
    invoke: () => {
      const client = nimbus();
      return client === undefined
        ? undefined
        : gateRawAgentInvoke(client, egressGate, "prDescription", runWithProgress);
    },
    agent: () => settings.askAgent(),
    skipSecretFiles: () => settings.scmSkipSecretFiles(),
    forgeHosts: () => settings.branchForgeHosts(),
    branchState: () => branchWatcher.current(),
    templateFs: {
      realpath: async (p) => {
        try {
          return await nodeRealpath(p);
        } catch {
          return undefined;
        }
      },
      readRegularFile,
    },
    activeFile: branchActiveFile,
    openUntitled: openDraft,
    copy: writeClipboard,
    openExternal: async (url) => {
      try {
        // The string itself, not Uri.parse(url): parsing decodes the query's
        // escapes and the opener re-encodes without them, so a title holding
        // "&" or "+" would arrive cut or altered. The extension host's openUri
        // accepts a string and opens it exactly as given.
        return await editor.openExternalRaw(url);
      } catch (e) {
        log.warn(`openExternal failed: ${errMsg(e)}`);
        return false;
      }
    },
    window: window,
    log,
  });

  return { reviewCommands, scm, prCommands };
}

export type EditorCommands = ReturnType<typeof createEditorCommands>;

export function registerScmCommands(deps: {
  core: Core;
  editorCommands: EditorCommands;
  agentKit: { check(): unknown };
  forge: ForgeLookup;
}): void {
  const { core, agentKit } = deps;
  const { window, log, connection, register, connectedClient, openExternalUrl } = core;
  const { scm, prCommands } = deps.editorCommands;
  const { forgeForPath } = deps.forge;

  register("nimbus.generateCommitMessage", () => scm.generateCommitMessage());
  register("nimbus.reviewChanges", () => scm.reviewChanges());
  // The context panel's "N uncommitted files" row: review the repository that
  // row counted — the one holding the active file — with no multi-repo pick.
  // The webview sends no path; the host reads the active editor itself.
  register("nimbus.context.reviewChanges", () =>
    scm.reviewChanges(window.activeTextEditor?.document.fileName),
  );
  register("nimbus.draftPrDescription", (arg) => prCommands.draftPrDescription(arg));
  // Reads only the local file, so it works disconnected.
  register("nimbus.checkAgentKit", () => agentKit.check());

  // Open Referenced Item: the local index only (items.resolve), plus an
  // items.fetch the user clicks for, which the Gateway ledgers — no model, so
  // no gate. The forge comes from the active file's repository remote, read
  // through the git API awaited here rather than Your branch's cached handle,
  // which is unset until its own wiring resolves.
  const openReference = createOpenReference({
    window: window,
    activeEditor: () => window.activeTextEditor,
    client: connectedClient,
    forgeFor: forgeForPath,
    openExternalUrl,
    noteTransportFailure: (e) => connection.noteTransportFailure(e),
    log,
  });
  register("nimbus.openReference", () => openReference());
  register("nimbus.generateTests", () => scm.generateTests());
  register("nimbus.generateDocstrings", () => scm.generateDocstrings());
}
