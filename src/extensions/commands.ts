import type {
  RegistryInfoFull,
  RegistryListResult,
  RegistrySearchHit,
  RegistrySearchResult,
} from "@nimbus-dev/client";
import { RETRY, readWithRetry, readyClient, tellRefusal } from "../command-read.js";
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

const CONNECTION_CHANGED = "The Gateway connection changed. Run the command again.";
const TIMEOUT = "The registries did not answer within 60 seconds.";
const AIR_GAP = "The public registry was skipped: the Gateway is air-gapped.";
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

function ready(deps: ExtensionsCommandDeps): ExtensionsClientLike | undefined {
  return readyClient(deps, EXTENSIONS_METHOD, EXTENSIONS_DEMO);
}

/** Latches a refusal that will not change on this connection, and says it. */
function refuse(deps: ExtensionsCommandDeps, message: string): false {
  deps.latch.set(EXTENSIONS_METHOD, message);
  tellRefusal(deps, message, EXTENSIONS_DEMO);
  return false;
}

async function offerRetry(deps: ExtensionsCommandDeps, message: string): Promise<boolean> {
  return (await deps.error(message, RETRY)) === RETRY;
}

/** Tells the user about a failed read; true when they asked to retry. */
async function failed(
  deps: ExtensionsCommandDeps,
  e: unknown,
  origin: ExtensionsClientLike,
  what: What,
): Promise<boolean> {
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
      return refuse(deps, EXTENSIONS_DEMO);
    case "unsupported":
      return refuse(deps, EXTENSIONS_UNSUPPORTED);
    case "registry":
      void deps.error(`${FAILED[what]} (${extensionsErrorToken(e) ?? "ERR_REGISTRY"})`);
      return false;
    case "lan":
      void deps.error(FAILED[what]);
      return false;
    case "timeout":
      return offerRetry(deps, what === "list" ? FAILED[what] : TIMEOUT);
    default:
      return offerRetry(deps, FAILED[what]);
  }
}

/** A failed read worth repeating: the user asked, and the connection is the same one. */
function retrying(deps: ExtensionsCommandDeps, origin: ExtensionsClientLike, what: What) {
  return async (e: unknown): Promise<boolean> =>
    (await failed(deps, e, origin, what)) && deps.client() === origin;
}

function runSearch(
  deps: ExtensionsCommandDeps,
  origin: ExtensionsClientLike,
  query: string,
  includeBuiltin: boolean,
): Promise<RegistrySearchResult | undefined> {
  return readWithRetry(
    deps,
    "Searching the registries…",
    () =>
      origin.registrySearch(includeBuiltin ? { query, includeBuiltin: true } : { query }, {
        timeoutMs: EXTENSIONS_TIMEOUT_MS,
      }),
    retrying(deps, origin, "search"),
  );
}

/** True, after saying so, when `origin` is no longer the connection. */
function replaced(deps: ExtensionsCommandDeps, origin: ExtensionsClientLike): boolean {
  if (deps.client() === origin) return false;
  void deps.warn(CONNECTION_CHANGED);
  return true;
}

/** Says why the entry could not be read; true when the user asked to retry. */
async function entryUnread(
  deps: ExtensionsCommandDeps,
  origin: ExtensionsClientLike,
  read: PromiseSettledResult<unknown>,
): Promise<boolean> {
  if (read.status === "rejected") return failed(deps, read.reason, origin, "info");
  deps.log.warn("registry.info answered without versions");
  return offerRetry(deps, FAILED.info);
}

async function showEntry(
  deps: ExtensionsCommandDeps,
  hit: RegistrySearchHit,
  full: RegistryInfoFull,
  list: PromiseSettledResult<RegistryListResult>,
): Promise<void> {
  if (list.status === "rejected") {
    deps.log.debug(`registry.list failed (${extensionsErrorToken(list.reason) ?? "no token"})`);
  }
  const listed =
    list.status === "fulfilled" ? new Set(list.value.registries.map((r) => r.name)) : undefined;
  await deps.open(
    extensionTitle(hit.name, hit.id),
    renderExtension(full, shownName(hit), hit.blocked, listed, deps.now(), deps.safeUrl),
  );
}

async function openEntry(
  deps: ExtensionsCommandDeps,
  origin: ExtensionsClientLike,
  hit: RegistrySearchHit,
): Promise<void> {
  const name = shownName(hit);
  for (;;) {
    if (replaced(deps, origin)) return;
    const [read, list] = await deps.withProgress(`Reading ${noCodicons(name)}…`, () =>
      Promise.allSettled([
        origin.registryInfo(
          { id: hit.id, registry: hit.registry },
          { timeoutMs: EXTENSIONS_TIMEOUT_MS },
        ),
        origin.registryList(),
      ]),
    );
    if (replaced(deps, origin)) return;
    if (read.status === "fulfilled" && "versions" in read.value) {
      await showEntry(deps, hit, read.value, list);
      return;
    }
    if (!(await entryUnread(deps, origin, read))) return;
  }
}

/** What the search could not cover, said before its hits. */
function reportGaps(deps: ExtensionsCommandDeps, result: RegistrySearchResult): void {
  if (result.errors.length > 0) {
    const names = result.errors.map((r) => shownRegistry(r.registry)).join(", ");
    for (const r of result.errors)
      deps.log.debug(`registry ${shownRegistry(r.registry)} could not be read`);
    const n = result.errors.length;
    void deps.warn(`${n} ${n === 1 ? "registry" : "registries"} could not be read: ${names}`);
  }
  if (result.builtinSkippedForAirGap === true) void deps.info(AIR_GAP);
}

function noHits(query: string, couldWiden: boolean): string {
  const shown = clampText(plainLine(query, 200), QUERY_SHOWN_MAX).text;
  const hint = couldWiden ? ' Try "Your registries and the public registry".' : "";
  return `No extension matches "${shown}".${hint}`;
}

async function search(deps: ExtensionsCommandDeps): Promise<void> {
  if (ready(deps) === undefined) return;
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
  const origin = ready(deps);
  if (origin === undefined) return;
  const result = await runSearch(deps, origin, query, where.includeBuiltin);
  if (result === undefined) return;
  reportGaps(deps, result);
  if (result.results.length === 0) {
    void deps.info(noHits(query, !where.includeBuiltin && result.errors.length === 0));
    return;
  }
  const picked = await deps.pick(hitItems(result.results), {
    placeHolder: "Choose an extension — the Gateway fetches its manifest from the registry",
  });
  if (picked === undefined) return;
  await openEntry(deps, origin, picked.hit);
}

async function showRegistries(deps: ExtensionsCommandDeps): Promise<void> {
  const origin = ready(deps);
  if (origin === undefined) return;
  for (;;) {
    try {
      const r = await deps.withProgress("Reading the registries…", () => origin.registryList());
      await deps.open(REGISTRIES_TITLE, renderRegistries(r, deps.now()));
      return;
    } catch (e) {
      if (!(await retrying(deps, origin, "list")(e))) return;
    }
  }
}

export function createExtensionsCommands(deps: ExtensionsCommandDeps): {
  search(): Promise<void>;
  showRegistries(): Promise<void>;
} {
  return {
    search: () => search(deps),
    showRegistries: () => showRegistries(deps),
  };
}
