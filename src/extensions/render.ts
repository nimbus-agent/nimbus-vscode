import type {
  RegistryInfoFull,
  RegistryInfoVersion,
  RegistryListResult,
  RegistryVerifiedPublisher,
} from "@nimbus-dev/client";
import { ADDRESS_PLACEHOLDER, isEmailShaped } from "../email-shaped.js";
import {
  escapeInline,
  fenceFor,
  inlineCode,
  mdLink,
  plainLine,
  proseLine,
  safeTitlePart,
  stripLineControls,
} from "../markdown-text.js";
import { formatTabTime } from "../sidebar/relative-time.js";
import { PUBLISHER_NOT_SHOWN, qualityText } from "./picks.js";

// Pure: an extension's registry entry, and the registries, as read-only tabs.
// Every Gateway string is escaped; the opaque JSON blocks are fenced with every
// address replaced. The install command is text to copy, shown only for an id
// and registry the editor can quote. No `vscode`.

export const REGISTRIES_TITLE = "Extension registries.md";
const TEXT_MAX = 200;
const JSON_MAX = 4_000;
const VERSIONS_MAX = 20;
const DEPTH_MAX = 20;
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const REGISTRY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const GITHUB = /^[A-Za-z0-9-]{1,39}$/;

function text(s: string): string {
  return isEmailShaped(s) ? "(not shown)" : proseLine(s, TEXT_MAX);
}

function code(s: string): string {
  return isEmailShaped(s) ? "(not shown)" : inlineCode(plainLine(s, TEXT_MAX));
}

export function extensionTitle(name: string, id: string): string {
  for (const s of [name, id]) {
    if (isEmailShaped(s)) continue;
    const part = safeTitlePart(s);
    if (part.length > 0) return `Extension — ${part}.md`;
  }
  return "Extension.md";
}

/** A copy of `v` with every e-mail-shaped string leaf replaced. */
export function redactJson(v: unknown, depth = 0): unknown {
  if (typeof v === "string") return isEmailShaped(v) ? ADDRESS_PLACEHOLDER : v;
  if (typeof v !== "object" || v === null) return v;
  if (depth >= DEPTH_MAX) return "…";
  if (Array.isArray(v)) return v.map((x) => redactJson(x, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v))
    out[isEmailShaped(k) ? ADDRESS_PLACEHOLDER : k] = redactJson(x, depth + 1);
  return out;
}

function jsonBlock(v: Record<string, unknown> | undefined, absent: string): string[] {
  if (v === undefined) return [absent];
  if (Object.keys(v).length === 0) return ["(empty)"];
  const body = stripLineControls(JSON.stringify(redactJson(v), null, 2), JSON_MAX);
  const fence = fenceFor(body);
  return [`${fence}json`, body, fence];
}

function isBlocked(blocked: boolean, versions: readonly RegistryInfoVersion[]): boolean {
  return blocked || versions[0]?.blocked === true;
}

export function installLines(
  id: string,
  registry: string,
  listed: ReadonlySet<string> | undefined,
  versions: readonly RegistryInfoVersion[],
  blocked: boolean,
): string[] {
  if (isBlocked(blocked, versions)) {
    return [
      "This extension is blocked: its publisher key is revoked or the version is taken down. No install command is shown.",
    ];
  }
  if (!ID.test(id) || !REGISTRY.test(registry)) {
    return [
      "The install command is not shown: the id or registry name is not one the editor can quote safely.",
    ];
  }
  if (versions.length === 0) {
    return ["No install command is shown: the registry lists no versions."];
  }
  if (listed === undefined) {
    return [
      `No install command is shown: Nimbus could not read your registries, so it cannot tell whether this entry needs \`--registry\`. At the terminal, \`nimbus extension info ${id}\` names where it would come from.`,
    ];
  }
  const from = listed.has(registry) ? ` --registry ${registry}` : "";
  const base = `nimbus extension install ${id}${from}`;
  const hasStable = versions.some((v) => v.channel === "stable");
  const hasBeta = versions.some((v) => v.channel === "beta");
  const lines: string[] = [];
  if (hasStable || !hasBeta) lines.push(base);
  if (hasBeta) lines.push(`${base} --channel beta`);
  return [
    "The install stays at the terminal, where the CLI asks you to trust the publisher key and to approve the package before it runs. Copy a line to run it there:",
    "",
    "```",
    ...lines,
    "```",
  ];
}

function publisherLine(
  verified: RegistryVerifiedPublisher | null,
  publisherId: string,
  safeUrl: (u: string) => string | undefined,
): string {
  if (verified !== null && !isEmailShaped(verified.github) && verified.github.trim().length > 0) {
    const label = `github ${escapeInline(plainLine(verified.github, 39))}`;
    return GITHUB.test(verified.github)
      ? mdLink(label, `https://github.com/${verified.github}`, safeUrl)
      : label;
  }
  if (isEmailShaped(publisherId) || publisherId.trim().length === 0) return PUBLISHER_NOT_SHOWN;
  return text(publisherId);
}

function versionLine(v: RegistryInfoVersion, now: number): string {
  const published = Date.parse(v.publishedAt);
  const quality =
    v.quality === null && v.qualityInvalid !== undefined
      ? "quality unreadable"
      : qualityText(v.quality);
  const parts = [
    code(v.version),
    text(String(v.channel)),
    Number.isNaN(published) ? "published unknown" : `published ${formatTabTime(now, published)}`,
    `${Math.max(1, Math.round(v.packageSizeBytes / 1024))} KB`,
    quality,
  ];
  if (v.blocked) parts.push("**blocked**");
  return `- ${parts.join(" · ")}`;
}

export function renderExtension(
  info: RegistryInfoFull,
  name: string,
  blocked: boolean,
  listed: ReadonlySet<string> | undefined,
  now: number,
  safeUrl: (u: string) => string | undefined,
): string {
  const out: string[] = [];
  if (isBlocked(blocked, info.versions)) {
    out.push(
      "> **This extension is blocked.** Its publisher key is revoked or the offered version is taken down.",
      "",
    );
  }
  out.push(
    `- **Name:** ${text(name)}`,
    `- **Id:** ${code(info.id)}`,
    `- **Registry:** ${code(info.registry)}`,
    `- **Publisher:** ${publisherLine(info.verifiedPublisher, info.publisherId, safeUrl)}`,
    `- **Publisher key:** ${code(info.publisherFingerprint)}`,
    "",
    "## Versions",
    "",
  );
  if (info.versions.length === 0) out.push("The registry lists no versions.");
  for (const v of info.versions.slice(0, VERSIONS_MAX)) out.push(versionLine(v, now));
  if (info.versions.length > VERSIONS_MAX)
    out.push("", `${info.versions.length - VERSIONS_MAX} more not shown.`);
  const newest = info.versions[0];
  out.push(
    "",
    "## What it asks for",
    "",
    "Permissions:",
    "",
    ...jsonBlock(newest?.permissions, "The registry lists no permissions for this version."),
    "",
    "What that access means here:",
    "",
    ...jsonBlock(newest?.access, "The registry lists no access for this version."),
    "",
    "## Evidence",
    "",
    `For ${code(info.evidenceFor.version)} (${text(String(info.evidenceFor.channel))}).`,
    "",
    ...jsonBlock(info.evidence, "No evidence."),
    "",
    "Build provenance:",
    "",
    ...(info.provenance === null
      ? ["No build provenance matches this manifest."]
      : jsonBlock(info.provenance, "No build provenance matches this manifest.")),
    "",
  );
  if (info.reportUrl !== null && safeUrl(info.reportUrl) !== undefined) {
    out.push(
      "## Report a problem",
      "",
      mdLink("Report this extension", info.reportUrl, safeUrl),
      "",
    );
  }
  out.push(
    "## At the terminal",
    "",
    ...installLines(info.id, info.registry, listed, info.versions, blocked),
  );
  return `${out.join("\n")}\n`;
}

export function renderRegistries(r: RegistryListResult, now: number): string {
  if (r.registries.length === 0) {
    return [
      'You have added no registries. A search reaches the public registry when you choose "Your registries and the public registry", and never while the Gateway is air-gapped.',
      "",
      "Adding one stays at the terminal:",
      "",
      "```",
      "nimbus registry add",
      "```",
      "",
    ].join("\n");
  }
  const out: string[] = [];
  for (const g of r.registries) {
    const generated = Date.parse(g.generatedAt);
    out.push(
      `## ${text(g.name)}${g.stale ? " · stale" : ""}`,
      "",
      `- **URL:** ${code(g.url)}`,
      `- **Root key:** ${code(g.rootFingerprint)}`,
      `- **Last fetched:** ${g.lastFetchedAt === null ? "never" : formatTabTime(now, g.lastFetchedAt)}`,
      `- **Index generated:** ${Number.isNaN(generated) ? "unknown" : formatTabTime(now, generated)}`,
      "",
    );
  }
  return `${out.join("\n")}\n`;
}
