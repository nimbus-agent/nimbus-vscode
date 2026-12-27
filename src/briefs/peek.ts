import type { WhyPeek } from "@nimbus-dev/client";

import { safeExternalUrl } from "../branch/safety.js";
import { escapeInline, inlineCode, mdLink, oneLine } from "../markdown-text.js";
import { formatRelativeTime } from "../sidebar/relative-time.js";
import type { EditorTarget } from "./params.js";

// WhyPeek → hover markdown. Pure: the vscode MarkdownStrings are built in
// real-hover.ts. The facts quote what other people wrote, so they are escaped and
// kept apart from the command link, which is the only part that is trusted.
//
// whyPeek is NOT a brief: no timeoutMs, no `brief` string, no AgentBriefBase.
// It is a synchronous git-and-index lookup that never reaches a model, which is
// what makes it safe to run on every mouse-rest and exempt from the egress gate.

const SHORT_SHA = 7;

/** The one command a link in the hover may run. */
export const WHY_COMMAND = "nimbus.brief.why";

function shortSha(sha: string): string {
  return sha.slice(0, SHORT_SHA);
}

/** A `WhyPeek` reduced to display-ready fields. No markup, no links. */
export interface PeekFields {
  readonly author: string | undefined;
  readonly relativeTime: string | undefined;
  readonly shortSha: string | undefined;
  readonly commitSubject: string | undefined;
  readonly pr: { readonly label: string; readonly url?: string } | undefined;
  readonly ticket: { readonly label: string; readonly url?: string } | undefined;
}

// One interpretation of a WhyPeek, two renderings: the hover's markdown below
// and the context panel's rows. authorEmail is deliberately absent — it is a
// personal identifier the user did not ask to put on screen, and the name
// already attributes the line.
export function peekFields(peek: WhyPeek, now: number): PeekFields | undefined {
  if (peek.author === null && peek.commitSha === null && peek.pr === null && peek.ticket === null) {
    return undefined;
  }
  return {
    author: peek.author ?? undefined,
    relativeTime: peek.committedAt === null ? undefined : formatRelativeTime(now, peek.committedAt),
    shortSha: peek.commitSha === null ? undefined : shortSha(peek.commitSha),
    commitSubject: peek.commitSubject ?? undefined,
    pr:
      peek.pr === null
        ? undefined
        : {
            label: `PR #${peek.pr.number ?? "?"}`,
            ...(peek.pr.url === null ? {} : { url: peek.pr.url }),
          },
    ticket:
      peek.ticket === null
        ? undefined
        : {
            label: peek.ticket.key,
            ...(peek.ticket.url === null ? {} : { url: peek.ticket.url }),
          },
  };
}

// A vscode command link. Args must be a JSON *array* of the command's
// parameters, URI-encoded. The line stays 0-based — nimbus.brief.why converts
// via toOneBased, and pre-converting here would answer about the wrong line.
export function whyLink(target: EditorTarget): string {
  // A lone `)` in a file name would end the link early.
  const args = encodeURIComponent(JSON.stringify([{ ref: target.ref, line: target.line }]))
    .replaceAll("(", "%28")
    .replaceAll(")", "%29");
  return `[Why? →](command:${WHY_COMMAND}?${args})`;
}

/** The label escaped and linked when its address is http(s); nothing for an empty label. */
function refLink(ref: PeekFields["pr"]): string | undefined {
  const label = escapeInline(ref?.label ?? "");
  return label === "" ? undefined : mdLink(label, ref?.url, safeExternalUrl);
}

/** The blame facts, without the command link. */
export function renderPeek(peek: WhyPeek, now: number): string | undefined {
  const fields = peekFields(peek, now);
  if (fields === undefined) return undefined;

  const head: string[] = [];
  const author = escapeInline(fields.author ?? "");
  if (author !== "") head.push(`**${author}**`);
  if (fields.relativeTime !== undefined) head.push(fields.relativeTime);
  const sha = oneLine(fields.shortSha ?? "");
  if (sha !== "") head.push(inlineCode(sha));

  const lines: string[] = [];
  if (head.length > 0) lines.push(head.join(" · "));
  const subject = escapeInline(fields.commitSubject ?? "");
  if (subject !== "") lines.push(subject);

  const refs = [refLink(fields.pr), refLink(fields.ticket)].filter((r) => r !== undefined);
  if (refs.length > 0) lines.push(refs.join(" · "));

  // subject.repoRoot is an absolute path on this machine; it is never rendered.
  // Nothing to show declines the hover rather than render an empty box. This is
  // the common case until the repo root is indexed (`nimbus init`).
  return lines.length === 0 ? undefined : lines.join("\n\n");
}
