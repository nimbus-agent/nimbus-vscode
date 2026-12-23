// Show Person's search over the whole index: the query check and the result items.
// Pure. No address is ever in an item, and a search's results are kept nowhere.
import type { PersonView } from "@nimbus-dev/client";
import { noCodicons, plainLine } from "../markdown-text.js";
import type { QuickPickItemLike } from "../vscode-shim.js";
import { personLabel } from "./known-people.js";
import { NO_NAME, shownText } from "./render.js";

/** The Gateway counts each person's items with a full scan, so a search stays small. */
export const SEARCH_LIMIT = 25;
const QUERY_MAX = 200;
const HANDLE_MAX = 40;

export const SEARCH_PROMPT =
  "Part of a name, a handle or an e-mail address. Addresses are never shown.";

export type SearchItem = QuickPickItemLike & { person: PersonView };

/** Why a query cannot be sent, or undefined. The Gateway lists people for a blank one. */
export function queryProblem(value: string): string | undefined {
  const q = value.trim();
  if (q === "") return "Type part of a name, a handle or an e-mail address.";
  return q.length > QUERY_MAX ? `Use at most ${QUERY_MAX} characters.` : undefined;
}

export function searchPlaceholder(count: number): string {
  return count >= SEARCH_LIMIT
    ? `The first ${SEARCH_LIMIT} matches; search for something longer to narrow them`
    : "Pick a person";
}

function details(p: PersonView): string {
  const parts = [p.githubLogin, p.gitlabLogin, p.slackHandle].map((h) =>
    plainLine(shownText(h), HANDLE_MAX),
  );
  const n = p.itemCount;
  if (Number.isFinite(n) && n >= 0) parts.push(`${n} ${n === 1 ? "item" : "items"}`);
  return parts.filter((s) => s !== "").join(" · ");
}

/** The results by name, those with no name to show last: the Gateway orders by an opaque id. */
export function searchItems(people: readonly PersonView[]): SearchItem[] {
  return people
    .map((person) => ({ person, name: personLabel(person.displayName, "") }))
    .sort((a, b) => {
      if ((a.name === "") !== (b.name === "")) return a.name === "" ? 1 : -1;
      return a.name.localeCompare(b.name);
    })
    .map(({ person, name }) => ({
      label: noCodicons(name === "" ? NO_NAME : name),
      description: noCodicons(details(person)),
      person,
    }));
}
