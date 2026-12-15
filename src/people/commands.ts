import { jsonRpcErrorCode } from "@nimbus-dev/client";
import type { CommandUi } from "../command-ui.js";
import { isEmailShaped } from "../email-shaped.js";
import { errMsg } from "../logging.js";
import { noCodicons, plainLine } from "../markdown-text.js";
import { isMethodNotFound, type UnsupportedLatch } from "../rpc-errors.js";
import type { QuickPickItemLike } from "../vscode-shim.js";
import type { KnownPerson, KnownSource } from "./known-people.js";
import { PeopleNotConnected, type PersonCache, type PersonRead } from "./person-cache.js";
import { personTitle, renderPerson } from "./render.js";

// Show Person, over injected deps: from a reviewer row (resolved only through the
// view's host-held map) or from a pick over the people met in this window. It
// reads the local index and reaches no model, so it is not gated. Only the read
// sits in a try; render and open run after it, so a render failure never offers
// Retry. No `vscode`, and no e-mail address anywhere: the card renderer never
// reads one and nothing here logs a person's fields.

export const PEOPLE_METHOD = "people.get";
export const PEOPLE_UNSUPPORTED =
  "This Gateway has no people index \u2014 it was started without a local index.";
export const NO_KNOWN_PEOPLE =
  "Nimbus can show a person it has met in this window: open Your Branch on a pull request with reviews, or run Who owns this? on a file.";
export const PEOPLE_PROGRESS = "Reading the person from the index\u2026";

const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const CONNECTION_CHANGED = "The Gateway connection changed; run the command again.";
const RETRY = "Retry";
const COULD_NOT_READ = "Nimbus could not read that person.";
const NOTIFY_MAX = 80;
const LOG_MAX = 500;

const GROUPS: ReadonlyArray<{ from: KnownSource; title: string }> = [
  { from: "reviewer", title: "Reviewers on this branch's pull request" },
  { from: "owner", title: "Owners from your last Who owns this?" },
  { from: "you", title: "You" },
];

export interface PeopleCommandDeps extends CommandUi {
  cache: PersonCache;
  known(): readonly KnownPerson[];
  resolveReviewer(arg: unknown): { personId: string; label: string } | undefined;
  connected(): boolean;
  /** The live connection's client, compared by identity only; undefined when disconnected. */
  client(): unknown;
  latch: UnsupportedLatch;
}

type PersonItem = QuickPickItemLike & { person?: KnownPerson };

const shown = (s: string): string => noCodicons(plainLine(s, NOTIFY_MAX));

type PersonFailure =
  | { kind: "notConnected" }
  | { kind: "unsupported" }
  | { kind: "invalid"; message: string; logLine?: string }
  | { kind: "failed"; message: string; logLine?: string };

/**
 * What a failed read says. Pure. A message that repeats the id, or holds an
 * address, is never shown or logged: an id may itself be e-mail-shaped.
 */
function personFailure(e: unknown, personId: string): PersonFailure {
  if (e instanceof PeopleNotConnected) return { kind: "notConnected" };
  if (isMethodNotFound(e)) return { kind: "unsupported" };
  const raw = errMsg(e);
  if (isEmailShaped(raw) || raw.includes(personId)) {
    const kind = jsonRpcErrorCode(e) === -32602 ? "invalid" : "failed";
    return { kind, message: COULD_NOT_READ };
  }
  if (jsonRpcErrorCode(e) === -32602) {
    const shown = plainLine(raw, NOTIFY_MAX);
    return {
      kind: "invalid",
      message: shown.trim() === "" ? COULD_NOT_READ : shown,
      logLine: `people: ${plainLine(raw, LOG_MAX)}`,
    };
  }
  return {
    kind: "failed",
    message: `Nimbus could not read that person: ${plainLine(raw, NOTIFY_MAX)}`,
  };
}

/** The pick's items: the known people, grouped by where they were met. Pure. */
function items(known: readonly KnownPerson[]): PersonItem[] {
  const out: PersonItem[] = [];
  for (const g of GROUPS) {
    const members = known.filter((p) => p.from === g.from);
    if (members.length === 0) continue;
    out.push({ label: g.title, kind: -1 });
    for (const person of members) {
      out.push({ label: shown(person.label), description: g.title, person });
    }
  }
  return out;
}

export function createPeopleCommands(deps: PeopleCommandDeps): {
  showPerson(arg?: unknown): Promise<void>;
} {
  async function choose(arg: unknown): Promise<{ personId: string; label: string } | undefined> {
    const row = deps.resolveReviewer(arg);
    if (row !== undefined) return row;
    const known = deps.known();
    if (known.length === 0) {
      void deps.info(NO_KNOWN_PEOPLE);
      return undefined;
    }
    const picked = await deps.pick(items(known), { placeHolder: "Pick a person" });
    if (picked?.person === undefined) return undefined;
    return { personId: picked.person.personId, label: picked.person.label };
  }

  /** A failed read through `before`: say so, and decide whether to read again. */
  async function onFailure(
    e: unknown,
    target: { personId: string },
    before: unknown,
  ): Promise<boolean> {
    // An answer from a connection since replaced says nothing about this one:
    // neither latch it, nor log its message, nor re-send there.
    const current = deps.client();
    if (current !== before) {
      if (current === undefined) void deps.info(NOT_CONNECTED);
      else void deps.warn(CONNECTION_CHANGED);
      return false;
    }
    const f = personFailure(e, target.personId);
    if (f.kind === "notConnected") {
      void deps.info(NOT_CONNECTED);
      return false;
    }
    const code = jsonRpcErrorCode(e);
    deps.log.info(`${PEOPLE_METHOD} failed (code ${code === undefined ? "none" : code})`);
    switch (f.kind) {
      case "unsupported":
        deps.latch.set(PEOPLE_METHOD, PEOPLE_UNSUPPORTED);
        void deps.warn(PEOPLE_UNSUPPORTED);
        return false;
      case "invalid":
        if (f.logLine !== undefined) deps.log.info(f.logLine);
        void deps.error(f.message);
        return false;
      case "failed": {
        const choice = await deps.error(f.message, RETRY);
        return choice === RETRY;
      }
    }
  }

  /** The person, with Retry; undefined once said why not. Only the read sits in the try. */
  async function readPerson(target: { personId: string }): Promise<PersonRead | undefined> {
    for (;;) {
      const before = deps.client();
      try {
        return await deps.withProgress(PEOPLE_PROGRESS, () => deps.cache.get(target.personId));
      } catch (e) {
        if (!(await onFailure(e, target, before))) return undefined;
      }
    }
  }

  async function showPerson(arg?: unknown): Promise<void> {
    const latched = deps.latch.get(PEOPLE_METHOD);
    if (latched !== undefined) {
      void deps.warn(latched);
      return;
    }
    if (!deps.connected()) {
      void deps.info(NOT_CONNECTED);
      return;
    }
    const target = await choose(arg);
    if (target === undefined) return;
    const read = await readPerson(target);
    if (read === undefined) return;
    if (read.kind === "none") {
      void deps.info(
        `Nimbus has no person record for ${plainLine(target.label, NOTIFY_MAX)} any more.`,
      );
      return;
    }
    try {
      await deps.open(personTitle(read.person, target.label), renderPerson(read.person));
    } catch {
      // No exception text, unlike the other surfaces: an open error can echo the title, which holds a name.
      deps.log.error("person arrived but the tab could not be shown");
      void deps.error("The person arrived but could not be shown.");
    }
  }

  return { showPerson };
}
