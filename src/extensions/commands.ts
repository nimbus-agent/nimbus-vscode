import type { RegistryInfoFull, RegistrySearchHit, RegistrySearchResult } from "@nimbus-dev/client";
import type { CommandUi } from "../command-ui.js";
import { isEmailShaped } from "../email-shaped.js";
import { clampText, noCodicons, plainLine } from "../markdown-text.js";
import type { UnsupportedLatch } from "../rpc-errors.js";
import {
  classifyExtensionsError,
  EXTENSIONS_DEMO,
  EXTENSIONS_METHOD,
  EXTENSIONS_TIMEOUT_MS,
  EXTENSIONS_UNSUPPORTED,
  type ExtensionsClientLike,
  extensionsErrorToken,
} from "./client.js";
import { hitItems, shownName, validateQuery } from "./picks.js";
import { extensionTitle, REGISTRIES_TITLE, renderExtension, renderRegistries } from "./render.js";

// *Search Nimbus Extensions…* and *Show Extension Registries*, over injected
// deps. Search and info make the Gateway fetch the registries' signed indexes
// (it records them in its egress ledger), so the where-pick says so before the
// first one and the hits pick before the second. Every read after the search
// goes through the client that searched. Logs carry a token or a kind, never a
// Gateway message or a registry's error text, which may hold a URL. No `vscode`.

const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const CONNECTION_CHANGED = "The Gateway connection changed. Run the command again.";
const TIMEOUT = "The registries did not answer within 60 seconds.";
const AIR_GAP = "The public registry was skipped: the Gateway is air-gapped.";
const RETRY = "Retry";
const QUERY_SHOWN_MAX = 80;

type What = "search" | "info" | "list";

const FAILED: Record<What, string> = {
  search: "Nimbus could not search the registries.",
  info: "Nimbus could not read that extension.",
  list: "Nimbus could not read the registries.",
};

type Where = { label: string; detail: string; includeBuiltin: boolean };

const WHERE: Where[] = [
  {
    label: "Your registries",
    detail:
      "The Gateway downloads your registries' signed indexes, and records the fetch in its egress ledger.",
    includeBuiltin: false,
  },
  {
    label: "Your registries and the public registry",
    detail:
      "The Gateway also downloads the public registry's signed index, and records the fetch in its egress ledger.",
    includeBuiltin: true,
  },
];

export interface ExtensionsCommandDeps extends CommandUi {
  client(): ExtensionsClientLike | undefined;
  latch: UnsupportedLatch;
}

function shownRegistry(name: string): string {
  return isEmailShaped(name) ? "(not shown)" : plainLine(name.replace(/[[\]()]/g, ""), 60);
}

export function createExtensionsCommands(deps: ExtensionsCommandDeps): {
  search(): Promise<void>;
  showRegistries(): Promise<void>;
} {
  function tellLatched(message: string): void {
    if (message === EXTENSIONS_DEMO) void deps.info(message);
    else void deps.warn(message);
  }

  /** The live client, or undefined after telling the user why not. */
  function ready(): ExtensionsClientLike | undefined {
    const latched = deps.latch.get(EXTENSIONS_METHOD);
    if (latched !== undefined) {
      tellLatched(latched);
      return undefined;
    }
    const c = deps.client();
    if (c === undefined) void deps.info(NOT_CONNECTED);
    return c;
  }

  /** Tells the user about a failed read; true when they asked to retry. */
  async function failed(e: unknown, origin: ExtensionsClientLike, what: What): Promise<boolean> {
    const kind = classifyExtensionsError(e);
    const replaced = deps.client() !== origin;
    deps.log.warn(
      `registry.${what} failed (${extensionsErrorToken(e) ?? kind}${replaced ? ", connection replaced" : ""})`,
    );
    if (replaced) {
      void deps.warn(CONNECTION_CHANGED);
      return false;
    }
    switch (kind) {
      case "demo":
        deps.latch.set(EXTENSIONS_METHOD, EXTENSIONS_DEMO);
        tellLatched(EXTENSIONS_DEMO);
        return false;
      case "unsupported":
        deps.latch.set(EXTENSIONS_METHOD, EXTENSIONS_UNSUPPORTED);
        tellLatched(EXTENSIONS_UNSUPPORTED);
        return false;
      case "registry":
        void deps.error(`${FAILED[what]} (${extensionsErrorToken(e) ?? "ERR_REGISTRY"})`);
        return false;
      case "lan":
        void deps.error(FAILED[what]);
        return false;
      case "timeout":
        if (what !== "list") return (await deps.error(TIMEOUT, RETRY)) === RETRY;
        return (await deps.error(FAILED[what], RETRY)) === RETRY;
      default:
        return (await deps.error(FAILED[what], RETRY)) === RETRY;
    }
  }

  async function runSearch(
    origin: ExtensionsClientLike,
    query: string,
    includeBuiltin: boolean,
  ): Promise<RegistrySearchResult | undefined> {
    for (;;) {
      try {
        return await deps.withProgress("Searching the registries…", () =>
          origin.registrySearch(includeBuiltin ? { query, includeBuiltin: true } : { query }, {
            timeoutMs: EXTENSIONS_TIMEOUT_MS,
          }),
        );
      } catch (e) {
        if (!(await failed(e, origin, "search"))) return undefined;
        if (deps.client() !== origin) return undefined;
      }
    }
  }

  async function openEntry(origin: ExtensionsClientLike, hit: RegistrySearchHit): Promise<void> {
    const name = shownName(hit);
    for (;;) {
      if (deps.client() !== origin) {
        void deps.warn(CONNECTION_CHANGED);
        return;
      }
      const [read, list] = await deps.withProgress(`Reading ${noCodicons(name)}…`, () =>
        Promise.allSettled([
          origin.registryInfo(
            { id: hit.id, registry: hit.registry },
            { timeoutMs: EXTENSIONS_TIMEOUT_MS },
          ),
          origin.registryList(),
        ]),
      );
      if (deps.client() !== origin) {
        void deps.warn(CONNECTION_CHANGED);
        return;
      }
      if (read.status === "rejected") {
        if (await failed(read.reason, origin, "info")) continue;
        return;
      }
      if (!("versions" in read.value)) {
        deps.log.warn("registry.info answered without versions");
        if ((await deps.error(FAILED.info, RETRY)) === RETRY) continue;
        return;
      }
      if (list.status === "rejected") {
        deps.log.debug(`registry.list failed (${extensionsErrorToken(list.reason) ?? "no token"})`);
      }
      const listed =
        list.status === "fulfilled" ? new Set(list.value.registries.map((r) => r.name)) : undefined;
      const full: RegistryInfoFull = read.value;
      await deps.open(
        extensionTitle(hit.name, hit.id),
        renderExtension(full, name, hit.blocked, listed, deps.now(), deps.safeUrl),
      );
      return;
    }
  }

  return {
    async search(): Promise<void> {
      if (ready() === undefined) return;
      const typed = await deps.input({
        prompt: "Search extensions by id, name or publisher",
        value: "",
        validateInput: validateQuery,
      });
      if (typed === undefined) return;
      const query = typed.trim();
      if (validateQuery(query) !== undefined) return;
      const where = await deps.pick(WHERE, { placeHolder: "Where to search?" });
      if (where === undefined) return;
      const origin = ready();
      if (origin === undefined) return;
      const result = await runSearch(origin, query, where.includeBuiltin);
      if (result === undefined) return;
      if (result.errors.length > 0) {
        const names = result.errors.map((r) => shownRegistry(r.registry)).join(", ");
        for (const r of result.errors)
          deps.log.debug(`registry ${shownRegistry(r.registry)} could not be read`);
        const n = result.errors.length;
        void deps.warn(`${n} ${n === 1 ? "registry" : "registries"} could not be read: ${names}`);
      }
      if (result.builtinSkippedForAirGap === true) void deps.info(AIR_GAP);
      if (result.results.length === 0) {
        const shown = clampText(plainLine(query, 200), QUERY_SHOWN_MAX).text;
        const hint =
          where.includeBuiltin || result.errors.length > 0
            ? ""
            : ' Try "Your registries and the public registry".';
        void deps.info(`No extension matches "${shown}".${hint}`);
        return;
      }
      const picked = await deps.pick(hitItems(result.results), {
        placeHolder: "Choose an extension — the Gateway fetches its manifest from the registry",
      });
      if (picked === undefined) return;
      await openEntry(origin, picked.hit);
    },

    async showRegistries(): Promise<void> {
      const origin = ready();
      if (origin === undefined) return;
      for (;;) {
        try {
          const r = await deps.withProgress("Reading the registries…", () => origin.registryList());
          await deps.open(REGISTRIES_TITLE, renderRegistries(r, deps.now()));
          return;
        } catch (e) {
          if (!(await failed(e, origin, "list"))) return;
          if (deps.client() !== origin) return;
        }
      }
    },
  };
}
