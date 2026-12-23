import type { PersonView } from "@nimbus-dev/client";
import { isEmailShaped } from "../email-shaped.js";
import { inlineCode, oneLine, plainLine, proseLine, safeTitlePart } from "../markdown-text.js";
import { isSendablePersonId } from "./person-id.js";

// The person card, from `people.get`'s `PersonView`. Pure. `canonicalEmail` and
// `metadata` are never read, an e-mail-shaped value is never shown, and the other
// services' ids appear only as service names. Every field is guarded so an odd
// Gateway shape degrades to less text rather than a throw.

const ACCOUNTS: readonly { key: "githubLogin" | "gitlabLogin" | "slackHandle"; label: string }[] = [
  { key: "githubLogin", label: "GitHub" },
  { key: "gitlabLogin", label: "GitLab" },
  { key: "slackHandle", label: "Slack" },
];

const OTHER_SERVICES: readonly {
  key:
    | "jiraAccountId"
    | "linearMemberId"
    | "notionUserId"
    | "bitbucketUuid"
    | "microsoftUserId"
    | "discordUserId";
  label: string;
}[] = [
  { key: "jiraAccountId", label: "Jira" },
  { key: "linearMemberId", label: "Linear" },
  { key: "notionUserId", label: "Notion" },
  { key: "bitbucketUuid", label: "Bitbucket" },
  { key: "microsoftUserId", label: "Microsoft" },
  { key: "discordUserId", label: "Discord" },
];

export const NO_NAME = "A person with no name recorded";

/** The one-line form of a string field, or "" when it is not a string, blank or e-mail-shaped. */
export function shownText(v: unknown): string {
  if (typeof v !== "string") return "";
  const t = oneLine(v);
  return t === "" || isEmailShaped(v) || isEmailShaped(t) ? "" : t;
}

function accountLines(p: PersonView): string[] {
  const lines: string[] = [];
  for (const { key, label } of ACCOUNTS) {
    const t = shownText(p[key]);
    if (t !== "") lines.push(`- ${label}: ${inlineCode(plainLine(t, 200))}`);
  }
  return lines.length > 0 ? lines : ["No account handle recorded."];
}

/** A service id counts only as a non-blank string; its value is never shown. */
function shownId(v: unknown): boolean {
  return typeof v === "string" && v.trim() !== "";
}

function otherServices(p: PersonView): string {
  const names = OTHER_SERVICES.filter(({ key }) => shownId(p[key])).map((s) => s.label);
  return names.length > 0 ? `Also known to: ${names.join(", ")}.` : "";
}

function linkedLine(p: PersonView): string {
  return p.linked === true
    ? "Nimbus has linked this person's accounts across services."
    : "Nimbus knows this person from one service; their other accounts may be separate records.";
}

function authoredLine(p: PersonView): string {
  const n = p.itemCount;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) {
    return "Authored an unknown number of items in the local index.";
  }
  return `Authored ${n} ${n === 1 ? "item" : "items"} in the local index.`;
}

function idLine(p: PersonView): string {
  const id = typeof p.id === "string" ? p.id : "";
  if (oneLine(id) === "") return "";
  if (isEmailShaped(id) || isEmailShaped(oneLine(id))) {
    return "The person id is not shown: it looks like an e-mail address.";
  }
  if (!isSendablePersonId(id)) return "The person id is not shown.";
  return `Person id: ${inlineCode(plainLine(id, 200))}`;
}

export function renderPerson(p: PersonView): string {
  const name = shownText(p.displayName);
  const heading = name === "" ? NO_NAME : proseLine(name, 200);
  const blocks = [
    `# ${heading}`,
    ["**Accounts**", "", ...accountLines(p)].join("\n"),
    otherServices(p),
    linkedLine(p),
    authoredLine(p),
    idLine(p),
    "From the local index, as of the last sync. Nimbus does not show e-mail addresses.",
  ];
  return `${blocks.filter((b) => b !== "").join("\n\n")}\n`;
}

export function personTitle(p: PersonView, fallbackLabel: string): string {
  const name = shownText(p.displayName);
  const fallback = isEmailShaped(fallbackLabel) ? "" : fallbackLabel;
  const part = safeTitlePart(name === "" ? fallback : name);
  return part === "" ? "Person.md" : `Person — ${part}.md`;
}
