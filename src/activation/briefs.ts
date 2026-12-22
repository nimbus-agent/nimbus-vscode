/**
 * The built-in briefs about the code in the editor, the service picks they share,
 * and the three briefs about you and your team.
 */

import type { ServiceView } from "@nimbus-dev/client";
import { createBriefCommands } from "../briefs/commands.js";
import type { ScopeList } from "../briefs/excellence-input.js";
import { createNamespaceStore } from "../briefs/namespace-store.js";
import { toRelativeRef } from "../briefs/params.js";
import { createTeamDayCommands } from "../briefs/team-day-commands.js";
import type { CommandUi } from "../command-ui.js";
import { parsePreflightPrefill, parseServiceArg, parseTermArg } from "../context/protocol.js";
import type { createEgressGate } from "../egress/gate.js";
import { gateRawBriefs, gateTeamDayBriefs, type ProgressRunner } from "../egress/gated-client.js";
import { errMsg } from "../logging.js";
import { ownershipPeople } from "../people/known-people.js";
import { repoContaining } from "../scm/repo-select.js";
import { repoUrn, servicesForRepo } from "../services/repo-urn.js";
import type { TextEditorLike } from "../vscode-shim.js";

import type { Core } from "./core.js";
import type { ForgeLookup } from "./forge-lookup.js";
import type { Openers } from "./openers.js";
import type { ServiceCaches } from "./service-caches.js";

export function createBriefs(deps: {
  core: Core;
  egressRoots: () => readonly string[];
  egressGate: ReturnType<typeof createEgressGate>;
  runWithProgress: ProgressRunner;
  caches: ServiceCaches;
  forge: ForgeLookup;
  openReadonlyJson: Openers["openReadonlyJson"];
  wordAtCursor: () => string | undefined;
}) {
  const { core, egressRoots, egressGate, runWithProgress, caches, openReadonlyJson } = deps;
  const { ctx, window, settings, log, nimbus, connectedClient } = core;
  const { catalog: catalogCache, knownPeople } = caches;
  const { gitApi, forgeForPath } = deps.forge;

  const briefNamespaces = createNamespaceStore(ctx.workspaceState);

  // Briefs answer questions about a file in a repo. An untitled buffer, a
  // virtual document, or one of our own read-only brief tabs is not one, and a
  // ref like "Untitled-1" is not something the Gateway can look up. The hover
  // already draws this line (real-hover.ts SELECTOR); this is the same rule for
  // the commands.
  const activeFileEditor = (): TextEditorLike | undefined => {
    const editor = window.activeTextEditor;
    return editor?.document.uri.scheme === "file" ? editor : undefined;
  };

  // The service catalog as the pickers see it: the active file's repository's
  // services, then every one, or why there are none. Never rejects. An empty
  // catalog is still `ok` — the scope pick says so itself.
  const catalogScope = async (): Promise<ScopeList> => {
    try {
      const read = await catalogCache.get();
      if (read.kind === "disconnected") {
        return { ok: false, reason: "not connected to the Gateway" };
      }
      if (read.kind === "unsupported") {
        return { ok: false, reason: "this Gateway has no service catalog" };
      }
      if (read.kind === "failed") return { ok: false, reason: read.message };
      const all = read.read.services;
      const editor = activeFileEditor();
      const forge = editor === undefined ? undefined : await forgeForPath(editor.document.fileName);
      return {
        ok: true,
        repo: forge === undefined ? [] : servicesForRepo(all, repoUrn(forge)),
        all,
      };
    } catch (e) {
      log.debug(`service picker catalog failed: ${errMsg(e)}`);
      return { ok: false, reason: errMsg(e) };
    }
  };

  // The catalog behind the service pickers (the per-service briefs and Show
  // Feature Flags), over catalogScope. undefined — only *All services* / *All
  // flags* offered — when disconnected, on an older Gateway with no catalog
  // (`unsupported`), when the read failed, or when the catalog is empty.
  const servicePickCatalog = async (): Promise<
    { repo: readonly ServiceView[]; all: readonly ServiceView[] } | undefined
  > => {
    const r = await catalogScope();
    return r.ok && r.all.length > 0 ? { repo: r.repo, all: r.all } : undefined;
  };

  const briefCommands = createBriefCommands({
    briefs: () => {
      const client = nimbus();
      return client === undefined ? undefined : gateRawBriefs(client, egressGate, runWithProgress);
    },
    activeEditor: activeFileEditor,
    roots: egressRoots,
    repoRelative: async (fileName) => {
      const api = await gitApi();
      const repo = repoContaining(api?.repositories() ?? [], fileName);
      return repo === undefined ? undefined : toRelativeRef(fileName, [repo.rootPath]);
    },
    wordAtCursor: deps.wordAtCursor,
    services: servicePickCatalog,
    now: () => Date.now(),
    openReadonly: openReadonlyJson,
    namespaces: briefNamespaces,
    defaultNamespace: () => settings.defaultNamespace(),
    window: window,
    log,
    onOwnership: (b) => knownPeople.replace("owner", ownershipPeople(b)),
    connection: connectedClient,
  });

  return { activeFileEditor, catalogScope, servicePickCatalog, briefCommands };
}

export type Briefs = ReturnType<typeof createBriefs>;

export function registerTeamDayBriefs(deps: {
  core: Core;
  briefs: Briefs;
  caches: ServiceCaches;
  commandUi: CommandUi;
  egressGate: ReturnType<typeof createEgressGate>;
  runWithProgress: ProgressRunner;
}): void {
  const { core, commandUi, egressGate, runWithProgress } = deps;
  const { connection, register, connectedClient } = core;
  const { latch: unsupportedLatch, knownPeople } = deps.caches;
  const { catalogScope } = deps.briefs;

  // My standup, My contribution record and How are our services doing?:
  // gated under "brief", with the client resolved only after the preview
  // clears. None takes an argument — the contribution record is only ever
  // about you — so nothing a caller passes is forwarded.
  const teamDay = createTeamDayCommands({
    ...commandUi,
    gated: gateTeamDayBriefs(connectedClient, egressGate, runWithProgress),
    connected: () => connection.current().kind === "connected",
    latch: unsupportedLatch,
    services: catalogScope,
    // The registry applies the no-name rule: an e-mail-shaped name reads as *you*.
    onSelf: (self) =>
      knownPeople.replace("you", [{ personId: self.personId, name: self.displayName }]),
  });
  register("nimbus.brief.standup", () => teamDay.standup());
  register("nimbus.brief.negotiate", () => teamDay.negotiate());
  register("nimbus.brief.excellence", () => teamDay.excellence());
}

export function registerBriefCommands(core: Core, briefs: Briefs): void {
  const { register } = core;
  const { briefCommands } = briefs;

  // `args` is optional and 0-based, matching EditorTarget and VS Code's own
  // convention; toOneBased converts at the params boundary. Supplied by the
  // sidebar (never) and, from PR 2, by the hover's [Why?] link (the raw hover
  // position). Absent, each command falls back to the active editor.
  const briefArgs = (args: unknown): { ref: string; line: number } | undefined => {
    if (typeof args !== "object" || args === null) return undefined;
    const rec = args as { ref?: unknown; line?: unknown };
    if (typeof rec.ref !== "string" || typeof rec.line !== "number") return undefined;
    return { ref: rec.ref, line: rec.line };
  };

  register("nimbus.brief.why", (args) => briefCommands.why(briefArgs(args)));
  register("nimbus.brief.ghost", (args) => briefCommands.ghost(briefArgs(args)));
  register("nimbus.brief.ownership", () => briefCommands.ownership());
  register("nimbus.brief.conflicts", (args) => briefCommands.conflicts(briefArgs(args)));
  // Any extension or keybinding can call these, so the argument is validated
  // here too; anything invalid is dropped and the command shows its picker.
  register("nimbus.brief.decisions", (arg) => briefCommands.decisions(parseServiceArg(arg)));
  register("nimbus.brief.changelog", (arg) => briefCommands.changelog(parseServiceArg(arg)));
  register("nimbus.brief.glossary", (arg) => briefCommands.glossary(parseTermArg(arg)));
  register("nimbus.brief.huddle", () => briefCommands.huddle());
  register("nimbus.brief.janitor", () => briefCommands.janitor());
  // Any extension or keybinding can call this, so the prefill is validated
  // here too, not only at the context panel's boundary. Anything invalid is
  // dropped and the command behaves as from the palette.
  register("nimbus.brief.preflight", (arg) => briefCommands.preflight(parsePreflightPrefill(arg)));
}
