import { jsonRpcErrorCode } from "@nimbus-dev/client";
import type { CommandUi } from "../command-ui.js";
import { isEmailShaped } from "../email-shaped.js";
import { errMsg } from "../logging.js";
import { noCodicons, oneLine, plainLine } from "../markdown-text.js";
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
const RETRY = "Retry";
const COULD_NOT_READ = "Nimbus could not read that person.";
const NOTIFY_MAX = 80;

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
  latch: UnsupportedLatch;
}

type PersonItem = QuickPickItemLike & { person?: KnownPerson };

const shown = (s: string): string => noCodicons(plainLine(s, NOTIFY_MAX));

export function createPeopleCommands(deps: PeopleCommandDeps): {
  showPerson(arg?: unknown): Promise<void>;
} {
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
    let read: PersonRead;
    for (;;) {
      try {
        read = await deps.withProgress(PEOPLE_PROGRESS, () => deps.cache.get(target.personId));
        break;
      } catch (e) {
        if (e instanceof PeopleNotConnected) {
          void deps.info(NOT_CONNECTED);
          return;
        }
        const code = jsonRpcErrorCode(e);
        deps.log.info(`${PEOPLE_METHOD} failed (code ${code === undefined ? "none" : code})`);
        if (isMethodNotFound(e)) {
          deps.latch.set(PEOPLE_METHOD, PEOPLE_UNSUPPORTED);
          void deps.warn(PEOPLE_UNSUPPORTED);
          return;
        }
        // A message that repeats the id, or holds an address, is never shown or
        // logged: an id may itself be e-mail-shaped.
        const raw = errMsg(e);
        const leaks = isEmailShaped(raw) || raw.includes(target.personId);
        if (code === -32602) {
          if (!leaks) deps.log.info(`people: ${oneLine(raw)}`);
          void deps.error(leaks ? COULD_NOT_READ : plainLine(raw, NOTIFY_MAX));
          return;
        }
        const message = leaks
          ? COULD_NOT_READ
          : `Nimbus could not read that person: ${plainLine(raw, NOTIFY_MAX)}`;
        const choice = await deps.error(message, RETRY);
        if (choice !== RETRY) return;
      }
    }
    if (read.kind === "none") {
      void deps.info(
        `Nimbus has no person record for ${plainLine(target.label, NOTIFY_MAX)} any more.`,
      );
      return;
    }
    try {
      await deps.open(personTitle(read.person, target.label), renderPerson(read.person));
    } catch {
      deps.log.error("person arrived but the tab could not be shown");
      void deps.error("The person arrived but could not be shown.");
    }
  }

  return { showPerson };
}
