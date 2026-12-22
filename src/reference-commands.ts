import { isJsonRpcError, type NimbusClient } from "@nimbus-dev/client";

import { safeExternalUrl } from "./branch/safety.js";
import { errMsg, type Logger } from "./logging.js";
import {
  findReferenceAt,
  parseReferenceText,
  type Reference,
  type ReferenceContext,
} from "./references.js";
import { forgeItemUrl } from "./scm/pr-url.js";
import {
  PROGRESS_LOCATION_NOTIFICATION,
  type TextEditorLike,
  type WindowApi,
} from "./vscode-shim.js";

/**
 * *Open Referenced Item*: the link or pull-request reference at the cursor, or
 * the selection, looked up in the LOCAL index and opened. No model is reached;
 * `itemsFetch` leaves the machine, but only on the user's click, and the
 * Gateway ledgers it. Whatever is opened passes `safeExternalUrl` first: an
 * indexed item's URL is third-party data, and must never open a local file.
 */

export type ReferenceClient = Pick<
  NimbusClient,
  "itemsResolveUrl" | "itemsResolveRef" | "itemsFetch"
>;

export interface ReferenceForge {
  readonly service: string;
  readonly host: string;
  readonly repo: string;
}

export interface OpenReferenceDeps {
  window: Pick<
    WindowApi,
    "showInformationMessage" | "showWarningMessage" | "showQuickPick" | "withProgress"
  >;
  activeEditor(): TextEditorLike | undefined;
  client(): ReferenceClient | undefined;
  /** The forge of the repository holding `fileName`, from its remote and the forge-hosts setting. */
  forgeFor(fileName: string): Promise<ReferenceForge | undefined>;
  openExternalUrl(url: string): Promise<void>;
  noteTransportFailure(e: unknown): void;
  log: Logger;
}

const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const NO_REFERENCE =
  "Put the cursor on a link or a pull request reference (#123, GH-123, owner/repo#123, or !123 on GitLab).";
const NO_REMOTE =
  "That looks like a pull request reference, but this file's repository has no GitHub or GitLab remote Nimbus recognises.";
const NOT_WEB = "That item's link isn't a web address, so it wasn't opened.";
const NOT_INDEXED = "That item isn't in the local index.";
const FETCH_NOTE =
  "Fetching asks the service for this one item; the Gateway records it in the egress ledger.";
const TOO_MANY = "Too many matches in the local index — narrow the reference.";
const MORE_MATCHES = "More matches than shown — narrow the reference.";
const OPEN_IN_BROWSER = "Open in Browser";
const FETCH_NOW = "Fetch It Now";

const RESOLVE_VERB = "open that reference";
const FETCH_VERB = "fetch that item";
const METHOD_NOT_FOUND = -32601;

type Item = { title: string; service: string; type: string; url: string | null };
type FetchResult = Awaited<ReturnType<ReferenceClient["itemsFetch"]>>;

interface CandidatePick {
  label: string;
  kind?: number;
  item?: Item;
}

function forgeKind(forge: ReferenceForge | undefined): ReferenceContext["forge"] {
  if (forge === undefined) return "none";
  return forge.service === "github" || forge.service === "gitlab" ? forge.service : "other";
}

/** One plain sentence for every `itemsFetch` outcome but `indexed`. */
function fetchMissText(r: Exclude<FetchResult, { status: "indexed" }>): string {
  switch (r.status) {
    case "not_found":
      switch (r.reason) {
        case "no_credential":
          return "Nimbus has no credential for that service, so it couldn't fetch the item.";
        case "unauthorized":
          return "The service refused Nimbus access to that item.";
        case "absent":
          return "The service has no such item.";
        case "unreachable":
          return "Nimbus couldn't reach the service to fetch that item.";
        case "upstream_error":
          return "The service returned an error while Nimbus fetched that item.";
      }
      return "The service didn't return that item.";
    case "unsupported_url":
      return "Nimbus can't fetch that kind of link.";
    case "no_targeted_fetch":
      return `The ${r.service} connector can't fetch a single item.`;
    case "not_configured":
      return r.service === undefined
        ? "That service's connector isn't set up in Nimbus."
        : `The ${r.service} connector isn't set up in Nimbus.`;
    case "rate_limited":
      return "The service is rate-limiting Nimbus, so try again later.";
  }
}

function info(
  deps: OpenReferenceDeps,
  msg: string,
  ...items: string[]
): Thenable<string | undefined> {
  return deps.window.showInformationMessage(msg, {}, ...items);
}

/** Runs one Gateway call; a failure is reported here and comes back as `undefined`. */
async function attempt<T>(
  deps: OpenReferenceDeps,
  verb: string,
  call: () => Promise<T>,
): Promise<T | undefined> {
  try {
    return await call();
  } catch (e) {
    if (isJsonRpcError(e) && e.code === METHOD_NOT_FOUND) {
      void info(deps, `Nimbus: this Gateway can't ${verb} — update Nimbus.`);
      return undefined;
    }
    if (!isJsonRpcError(e)) deps.noteTransportFailure(e);
    const rawMessage = errMsg(e);
    let end = rawMessage.length;
    while (end > 0 && rawMessage[end - 1] === ".") end -= 1;
    const message = rawMessage.slice(0, end);
    deps.log.warn(`openReference: couldn't ${verb}: ${message}`);
    void deps.window.showWarningMessage(`Nimbus: couldn't ${verb}: ${message}.`);
    return undefined;
  }
}

async function openUrl(deps: OpenReferenceDeps, raw: string): Promise<void> {
  const url = safeExternalUrl(raw);
  if (url === undefined) {
    void deps.window.showWarningMessage(NOT_WEB);
    return;
  }
  await deps.openExternalUrl(url);
}

async function openItem(deps: OpenReferenceDeps, item: Item): Promise<void> {
  if (item.url === null) {
    void info(
      deps,
      `"${item.title}" (${item.service}) is in the local index, but has no link to open.`,
    );
    return;
  }
  await openUrl(deps, item.url);
}

/** A message whose only button opens `url` in the browser, when it is a web address. */
async function offerBrowser(
  deps: OpenReferenceDeps,
  msg: string,
  url: string | undefined,
): Promise<void> {
  const safe = safeExternalUrl(url);
  const choice = await (safe === undefined ? info(deps, msg) : info(deps, msg, OPEN_IN_BROWSER));
  if (choice === OPEN_IN_BROWSER && safe !== undefined) await deps.openExternalUrl(safe);
}

async function pickCandidate(
  deps: OpenReferenceDeps,
  items: readonly Item[],
  truncated: boolean,
): Promise<void> {
  const rows: CandidatePick[] = items.map((item) => ({
    label: `${item.title} · ${item.service} · ${item.type}`,
    item,
  }));
  // A separator: shown, never selectable.
  if (truncated) rows.push({ label: MORE_MATCHES, kind: -1 });
  const picked = await deps.window.showQuickPick(rows, {
    placeHolder: "Several indexed items match — pick one",
    matchOnDescription: true,
  });
  if (picked?.item !== undefined) await openItem(deps, picked.item);
}

async function fetchThenOpen(deps: OpenReferenceDeps, url: string): Promise<void> {
  const client = deps.client();
  if (client === undefined) {
    void deps.window.showWarningMessage(NOT_CONNECTED);
    return;
  }
  const fetched = await attempt(deps, FETCH_VERB, () =>
    Promise.resolve(
      deps.window.withProgress(
        { location: PROGRESS_LOCATION_NOTIFICATION, title: "Fetching…" },
        () => client.itemsFetch(url),
      ),
    ),
  );
  if (fetched === undefined) return;
  if (fetched.status !== "indexed") {
    void info(deps, fetchMissText(fetched));
    return;
  }
  const again = await attempt(deps, RESOLVE_VERB, () => client.itemsResolveUrl(url));
  if (again === undefined) return;
  if (again.found) await openItem(deps, again.item);
  else await offerBrowser(deps, NOT_INDEXED, url);
}

async function resolveUrl(
  deps: OpenReferenceDeps,
  client: ReferenceClient,
  url: string,
): Promise<void> {
  const r = await attempt(deps, RESOLVE_VERB, () => client.itemsResolveUrl(url));
  if (r === undefined) return;
  if (r.found) {
    await openItem(deps, r.item);
    return;
  }
  if (r.reason === "ambiguous") {
    if (r.candidates.length > 0) await pickCandidate(deps, r.candidates, r.truncated);
    else await offerBrowser(deps, TOO_MANY, url);
    return;
  }
  if (r.reason === "not_indexed" && r.fetchable) {
    const choice = await info(deps, `${NOT_INDEXED} ${FETCH_NOTE}`, FETCH_NOW);
    if (choice === FETCH_NOW) await fetchThenOpen(deps, url);
    return;
  }
  await offerBrowser(deps, NOT_INDEXED, url);
}

async function resolveNumber(
  deps: OpenReferenceDeps,
  client: ReferenceClient,
  n: number,
  forge: ReferenceForge,
  refRepo: string | undefined,
): Promise<void> {
  // A cross-repo reference names its own repository; the remote supplies the rest.
  const repo = refRepo ?? forge.repo;
  const r = await attempt(deps, RESOLVE_VERB, () =>
    client.itemsResolveRef({ number: n, service: forge.service, repo, type: "pr" }),
  );
  if (r === undefined) return;
  const forgeUrl = forgeItemUrl({ host: forge.host, service: forge.service, repo }, n);
  if (r.found) {
    // A placeholder the Gateway indexed with no link (12.7.4 holds PRs as
    // title "PR #172", url null) still names a PR in a known repository, so
    // the forge's own address for it is the link to open.
    const safe = r.match.url === null ? safeExternalUrl(forgeUrl) : undefined;
    if (safe !== undefined) {
      await deps.openExternalUrl(safe);
      return;
    }
    await openItem(deps, r.match);
    return;
  }
  // In the forge's own words: GitLab calls it a merge request, written !n.
  const what = forge.service === "gitlab" ? `merge request !${n}` : `pull request #${n}`;
  await offerBrowser(deps, `No ${what} in the local index for ${repo}.`, forgeUrl);
}

function referenceIn(editor: TextEditorLike, ctx: ReferenceContext): Reference | undefined {
  if (!editor.selection.isEmpty) {
    return parseReferenceText(editor.document.getText(editor.selection), ctx);
  }
  const { line, character } = editor.selection.active;
  return findReferenceAt(editor.document.lineAt(line).text, character, ctx);
}

async function openReferenced(deps: OpenReferenceDeps): Promise<void> {
  const client = deps.client();
  if (client === undefined) {
    void deps.window.showWarningMessage(NOT_CONNECTED);
    return;
  }
  const editor = deps.activeEditor();
  if (editor === undefined) {
    void info(deps, NO_REFERENCE);
    return;
  }
  // Only a file on disk has a repository, and so a remote.
  const forge =
    editor.document.uri.scheme === "file"
      ? await deps.forgeFor(editor.document.fileName)
      : undefined;
  const kind = forgeKind(forge);
  const ref = referenceIn(editor, { languageId: editor.document.languageId, forge: kind });
  if (ref === undefined) {
    void info(deps, NO_REFERENCE);
    return;
  }
  if (ref.kind === "url") {
    await resolveUrl(deps, client, ref.url);
    return;
  }
  if (forge === undefined || (kind !== "github" && kind !== "gitlab")) {
    void info(deps, NO_REMOTE);
    return;
  }
  await resolveNumber(deps, client, ref.n, forge, ref.repo);
}

export function createOpenReference(deps: OpenReferenceDeps): () => Promise<void> {
  return () => openReferenced(deps);
}
