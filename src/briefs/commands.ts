import type { OwnershipBrief, ServiceView } from "@nimbus-dev/client";
import type { ServiceArg, TermArg } from "../context/protocol.js";
import type { GatedBriefs } from "../egress/gated-client.js";
import type { Logger } from "../logging.js";
import type { MessageOptionsLike, TextEditorLike } from "../vscode-shim.js";
import { type BriefId, briefSpec } from "./catalog.js";
import { meta, promptedMeta, serviceMeta, termMeta } from "./commands/manifest.js";
import { askJanitor, askPreflight, pickService, pickTerm } from "./commands/prompts.js";
import { afterSend, connected, contain, sendAndShow, show } from "./commands/send.js";
import type { NamespaceStore } from "./namespace-store.js";
import {
  type EditorTarget,
  fileParams,
  janitorParams,
  preflightParams,
  toRelativeRef,
  whyParams,
} from "./params.js";
import {
  renderChangelog,
  renderConflicts,
  renderDecisions,
  renderGhost,
  renderGlossary,
  renderHuddle,
  renderJanitor,
  renderOwnership,
  renderPreflight,
  renderWhy,
} from "./render.js";

export interface BriefCommandDeps {
  /** undefined = disconnected. */
  briefs(): GatedBriefs | undefined;
  activeEditor(): TextEditorLike | undefined;
  /** Workspace folder paths, for relativising the editor's file name. */
  roots(): readonly string[];
  /**
   * The path of a file relative to the git repository containing it, forward
   * slashes; undefined outside any repository. The ownership brief wants this,
   * not the workspace-relative ref, since the Gateway indexes by repository.
   */
  repoRelative(fileName: string): Promise<string | undefined>;
  /**
   * The service catalog, for the service picker: the active file's repository's
   * services, and every service. undefined when disconnected, the read failed
   * or the catalog is empty — the picker then offers only *All services*.
   */
  services(): Promise<{ repo: readonly ServiceView[]; all: readonly ServiceView[] } | undefined>;
  /**
   * Called once with the brief after a *Who owns this?* has rendered and opened,
   * never on cancel, error or a failed open. A throw is logged and ignored.
   */
  onOwnership?(brief: OwnershipBrief): void;
  /**
   * The live connection, compared by identity only; undefined when
   * disconnected. `onOwnership` is skipped when it changed since the send,
   * since a reconnect clears what the owners would be written into.
   */
  connection(): unknown;
  /** The word under the cursor of the active editor, to prefill the glossary prompt. */
  wordAtCursor(): string | undefined;
  /** Injected so relative times in rendered briefs stay deterministic in tests. */
  now(): number;
  openReadonly(title: string, content: string): Promise<void>;
  /** Last namespace typed and confirmed, keyed per workspace folder. */
  namespaces: NamespaceStore;
  /** The nimbus.briefs.defaultNamespace setting; "" when unset. */
  defaultNamespace(): string;
  window: {
    showErrorMessage(
      msg: string,
      opts?: MessageOptionsLike,
      ...items: string[]
    ): Thenable<string | undefined>;
    showInformationMessage(
      msg: string,
      opts?: MessageOptionsLike,
      ...items: string[]
    ): Thenable<string | undefined>;
    showQuickPick<T extends { label: string }>(
      items: readonly T[],
      opts?: { placeHolder?: string },
    ): Thenable<T | undefined>;
    showInputBox(opts?: {
      prompt?: string;
      value?: string;
      placeHolder?: string;
      validateInput?: (value: string) => string | undefined;
    }): Thenable<string | undefined>;
  };
  log: Logger;
}

export interface BriefCommands {
  why(args?: EditorTarget): Promise<void>;
  ghost(args?: EditorTarget): Promise<void>;
  conflicts(args?: EditorTarget): Promise<void>;
  huddle(): Promise<void>;
  /** `arg.service` skips the picker; without it the user picks a service, or all of them. */
  decisions(arg?: ServiceArg): Promise<void>;
  changelog(arg?: ServiceArg): Promise<void>;
  /**
   * `arg.term` skips every prompt; without it a single-line selection is the term,
   * else an input box (prefilled with the word at the cursor) asks, and an empty
   * answer lists the whole glossary.
   */
  glossary(arg?: TermArg): Promise<void>;
  /** Always the active editor's file: the palette, the menu and the panel's Service row run it bare. */
  ownership(): Promise<void>;
  janitor(): Promise<void>;
  /** `prefill.ref` starts the ref prompt; the user still edits and confirms it. */
  preflight(prefill?: { ref: string }): Promise<void>;
}

// Resolve pre-supplied args first: that is what lets one command serve the
// editor menu, the sidebar row, and (in PR 2) the hover's [Why?] link without
// re-deriving a location the caller already knows.
function target(deps: BriefCommandDeps, args?: EditorTarget): EditorTarget | undefined {
  if (args !== undefined) return args;
  const editor = deps.activeEditor();
  if (editor === undefined) return undefined;
  return {
    ref: toRelativeRef(editor.document.fileName, deps.roots()),
    line: editor.selection.active.line,
  };
}

function needFile(deps: BriefCommandDeps, id: BriefId): void {
  void deps.window.showInformationMessage(`Nimbus: Open a file to run "${briefSpec(id).label}".`);
}

function needTarget(
  deps: BriefCommandDeps,
  id: BriefId,
  args?: EditorTarget,
): EditorTarget | undefined {
  const t = target(deps, args);
  if (t === undefined) needFile(deps, id);
  return t;
}

/** The briefs about a file or a line of it. */
function fileBriefs(deps: BriefCommandDeps): Pick<BriefCommands, "why" | "ghost" | "conflicts"> {
  return {
    why: async (args) => {
      const t = needTarget(deps, "why", args);
      if (t === undefined) return;
      await sendAndShow(
        deps,
        "why",
        async () => connected(deps)?.why(whyParams(t), meta("why", t), "Nimbus: asking why…"),
        renderWhy,
      );
    },

    ghost: async (args) => {
      const t = needTarget(deps, "ghost", args);
      if (t === undefined) return;
      await sendAndShow(
        deps,
        "ghost",
        async () =>
          connected(deps)?.ghost(fileParams(t), meta("ghost", t), "Nimbus: finding who knew this…"),
        renderGhost,
      );
    },

    conflicts: async (args) => {
      const t = needTarget(deps, "conflicts", args);
      if (t === undefined) return;
      await sendAndShow(
        deps,
        "conflicts",
        async () =>
          connected(deps)?.conflicts(
            fileParams(t),
            meta("conflicts", t),
            "Nimbus: checking for collisions…",
          ),
        (brief) => renderConflicts(brief, deps.now()),
      );
    },
  };
}

/** The briefs about a service, a term or the day: no file is sent. */
function indexBriefs(
  deps: BriefCommandDeps,
): Pick<BriefCommands, "decisions" | "changelog" | "glossary" | "huddle"> {
  return {
    decisions: async (arg) => {
      // Resolved once, before the send, so a Retry sends the same scope.
      const params = arg ?? (await pickService(deps));
      if (params === undefined) return;
      await sendAndShow(
        deps,
        "decisions",
        async () =>
          connected(deps)?.decisions(
            params,
            serviceMeta("decisions", params.service),
            "Nimbus: finding decisions…",
          ),
        (brief) => renderDecisions(brief, deps.now()),
      );
    },

    changelog: async (arg) => {
      const params = arg ?? (await pickService(deps));
      if (params === undefined) return;
      await sendAndShow(
        deps,
        "changelog",
        async () =>
          connected(deps)?.changelog(
            params,
            serviceMeta("changelog", params.service),
            "Nimbus: gathering what changed…",
          ),
        (brief) => renderChangelog(brief, deps.now()),
      );
    },

    glossary: async (arg) => {
      const params = arg ?? (await pickTerm(deps));
      if (params === undefined) return;
      await sendAndShow(
        deps,
        "glossary",
        async () =>
          connected(deps)?.glossary(params, termMeta(params.term), "Nimbus: looking up the term…"),
        renderGlossary,
      );
    },

    huddle: async () => {
      await sendAndShow(
        deps,
        "huddle",
        async () =>
          connected(deps)?.huddle({}, meta("huddle", undefined), "Nimbus: gathering the huddle…"),
        (brief) => renderHuddle(brief, deps.now()),
      );
    },
  };
}

/** After the tab is open and outside contain(): a throw must not offer Retry or notify. */
function keepOwners(deps: BriefCommandDeps, brief: OwnershipBrief): void {
  try {
    deps.onOwnership?.(brief);
  } catch {
    // The error text is not logged.
    deps.log.debug("nimbus.brief.ownership: onOwnership threw; ignored");
  }
}

async function ownership(deps: BriefCommandDeps): Promise<void> {
  const editor = deps.activeEditor();
  if (editor === undefined) {
    needFile(deps, "ownership");
    return;
  }
  const fileName = editor.document.fileName;
  // Resolved once, before the send, so a Retry sends the same path.
  const path = (await deps.repoRelative(fileName)) ?? toRelativeRef(fileName, deps.roots());
  // Captured at each send, so a Retry on a new connection is compared with that one.
  let sentOn: unknown;
  const brief = await contain(deps, "ownership", async () => {
    sentOn = deps.connection();
    return connected(deps)?.ownership(
      { path },
      meta("ownership", { ref: path, line: 0 }),
      "Nimbus: finding who owns this…",
    );
  });
  if (brief === undefined) return;
  let opened = false;
  await afterSend(deps, "ownership", async () => {
    await show(deps, "ownership", renderOwnership(brief));
    opened = true;
  });
  if (!opened) return;
  // The owners belong to the Gateway that named them: a reconnect while
  // the tab opened has cleared the registry, so they are not written back.
  if (deps.connection() !== sentOn) {
    deps.log.debug("nimbus.brief.ownership: connection changed since the send; owners not kept");
    return;
  }
  keepOwners(deps, brief);
}

async function janitor(deps: BriefCommandDeps): Promise<void> {
  const target = await askJanitor(deps);
  if (target === undefined) return;
  await sendAndShow(
    deps,
    "janitor",
    async () =>
      connected(deps)?.janitor(
        janitorParams(target),
        promptedMeta("janitor", target.resourceRef),
        "Nimbus: checking whether this is idle…",
      ),
    renderJanitor,
  );
}

async function preflight(
  deps: BriefCommandDeps,
  prefill: { ref: string } | undefined,
): Promise<void> {
  const answers = await askPreflight(deps, prefill);
  if (answers === undefined) return;
  const brief = await contain(deps, "preflight", async () =>
    connected(deps)?.preflight(
      preflightParams(answers),
      promptedMeta("preflight", answers.ref),
      "Nimbus: pre-flighting…",
    ),
  );
  if (brief === undefined) return;
  await afterSend(deps, "preflight", async () => {
    // Only after a successful send: a namespace that never reached the
    // Gateway is not a value worth prefilling next time.
    await deps.namespaces.remember(answers.folder, answers.namespace);
    await show(deps, "preflight", renderPreflight(brief));
  });
}

export function createBriefCommands(deps: BriefCommandDeps): BriefCommands {
  return {
    ...fileBriefs(deps),
    ...indexBriefs(deps),
    ownership: () => ownership(deps),
    janitor: () => janitor(deps),
    preflight: (prefill) => preflight(deps, prefill),
  };
}
