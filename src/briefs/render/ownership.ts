// "Who owns this": the file or directory, its service and its CODEOWNERS answer.

import type { OwnershipBrief } from "@nimbus-dev/client";
import { escapeInline, inlineCode } from "../../markdown-text.js";
import { gapsFooter } from "./common.js";

type OwnershipTarget = NonNullable<OwnershipBrief["target"]>;

// Every string below comes from the Gateway or the service catalog. Bare text
// goes through `escapeInline`; a value shown as code goes into a code span
// sized by `inlineCode`, on one line, since escapes are literal inside one.
function codeValue(text: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping controls is the point
  return inlineCode(text.replace(/\s+/g, " ").replace(/[\u0000-\u001f\u007f-\u009f]/g, ""));
}

function ownershipTarget(view: OwnershipTarget): string {
  const owners =
    view.owners.length === 0
      ? ["- no owners recorded"]
      : view.owners.map((o) => {
          const share = `${Math.round(o.share * 100)}%`;
          return `- **${escapeInline(o.label)}** — ${share}${o.resolved ? "" : " (not matched to a person)"}`;
        });
  const ofTotal = view.ownerCount === null ? "" : ` of ${view.ownerCount}`;
  const more =
    view.truncated === true ? [`_Showing the top ${view.owners.length}${ofTotal}._`] : [];
  return [codeValue(view.displayPath), ...owners, ...more].join("\n");
}

function ownershipService(service: NonNullable<OwnershipBrief["service"]>): string {
  if ("ambiguous" in service) {
    return `Service: this repository is bound to more than one — ${service.ambiguous.map((s) => codeValue(s)).join(", ")}.`;
  }
  const owners = service.owners ?? [];
  const who =
    owners.length === 0
      ? "no owners recorded"
      : owners.map((o) => escapeInline(o.value)).join(", ");
  return `Service ${codeValue(service.id)}: ${who}`;
}

// Only `no_match` says a path has no CODEOWNERS owner. Every other non-found
// status means the answer is unknown, and must never read as "unowned".
function ownershipCodeowners(answer: NonNullable<OwnershipBrief["codeowners"]>): string {
  switch (answer.status) {
    case "found":
      return `CODEOWNERS: ${answer.owners.map(escapeInline).join(", ")} (${codeValue(answer.file)}, line ${answer.line})`;
    case "no_match":
      return `CODEOWNERS: no CODEOWNERS rule matches this path (${codeValue(answer.file)}).`;
    case "fetch_failed":
      return `CODEOWNERS: not checked — the file could not be fetched (${escapeInline(answer.detail)}).`;
    case "no_file":
      return "CODEOWNERS: not checked — the repository has no CODEOWNERS file the index knows of.";
    case "not_fetched":
      return "CODEOWNERS: not checked — the file has not been fetched yet.";
    case "not_bound":
      return "CODEOWNERS: not checked — this path is not bound to a repository.";
    case "unsupported_provider":
      return "CODEOWNERS: not checked — the repository's provider is not supported.";
    case "no_repo":
      return "CODEOWNERS: not checked — no repository was found for this path.";
    default: {
      const exhaustive: never = answer;
      return exhaustive;
    }
  }
}

export function renderOwnership(brief: OwnershipBrief): string {
  const sections: string[] = [];
  if (brief.target === null) {
    const asked = brief.query.path ?? brief.query.service ?? brief.query.itemUrl;
    sections.push(
      asked === null
        ? "The request resolved to nothing in the index."
        : `${codeValue(asked)} resolved to nothing in the index.`,
    );
  } else {
    sections.push(ownershipTarget(brief.target));
  }
  if (brief.parentDirectory !== null) {
    sections.push(`Parent directory:\n${ownershipTarget(brief.parentDirectory)}`);
  }
  if (brief.service !== null) sections.push(ownershipService(brief.service));
  if (brief.codeowners !== undefined && brief.codeowners !== null) {
    sections.push(ownershipCodeowners(brief.codeowners));
  }
  const c = brief.coverage;
  sections.push(
    `_Coverage: ${c.rootsCovered} of ${c.rootsTotal} roots, ${c.filesCovered} files, ${c.servicesBound} services bound._`,
  );
  return `Who owns this:\n\n${sections.join("\n\n")}${gapsFooter(brief)}`;
}
