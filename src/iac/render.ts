import type { IacDriftFinding } from "@nimbus-dev/client";
import { clampText, escapeInline, fenceFor, inlineCode, oneLine } from "../markdown-text.js";
import { formatRelativeTime } from "../sidebar/relative-time.js";
import type { IacDriftRead } from "./drift-cache.js";

// The drift row's wording and the `IaC drift.md` document. Pure: no `vscode`.

function lastSeen(f: IacDriftFinding): string {
  return f.observedDriftCount === undefined ? "" : ` · last seen drift: ${f.observedDriftCount}`;
}

const ROW_LABEL_MAX = 200;

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;

/** One plain-text row for the matched finding (the webview escapes it), at most 200 characters. */
export function iacRowLabel(f: IacDriftFinding, exact: boolean, now: number): string {
  const full = rowLabel(f, exact, now);
  const { text, clamped } = clampText(full, ROW_LABEL_MAX - 1);
  return clamped ? `${text}…` : full;
}

function rowLabel(f: IacDriftFinding, exact: boolean, now: number): string {
  const age = formatRelativeTime(now, f.checkedAt);
  const reason = f.reason === undefined || f.reason === "" ? "" : `: ${oneLine(f.reason)}`;
  let label: string;
  switch (f.status) {
    case "drift": {
      const head =
        f.driftCount === null
          ? "Drift: count unknown"
          : `Drift: ${plural(f.driftCount, "object")} changed outside Terraform`;
      const planned =
        f.plannedChanges === null
          ? ""
          : ` · an apply would make ${plural(f.plannedChanges, "change")}`;
      label = `${head} · checked ${age}${planned}`;
      break;
    }
    case "clean":
      label = `No drift · checked ${age}`;
      break;
    case "failed":
      label = `Last check failed${reason}${lastSeen(f)}`;
      break;
    case "busy":
      label = `Last check found the workdir busy${reason}${lastSeen(f)}`;
      break;
    default:
      label = `${oneLine(f.status)} · checked ${age}`;
  }
  return exact ? label : `${label} · in approved workdir ${oneLine(f.workdir)}`;
}

/**
 * Whether a pasted `--workdir "<w>"` would do nothing but that one command in any
 * shell. Typographic quotes are refused because PowerShell treats them as quotes;
 * format and line/paragraph-separator characters because `oneLine` would show a
 * different path than the real one, and bidi controls could disguise it.
 */
export function isCopyableWorkdir(workdir: string): boolean {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting controls is the point
  if (/[\u0000-\u001f\u007f-\u009f"`$!%\u2018-\u201e]/.test(workdir)) return false;
  if (/[\p{Cf}\p{Zl}\p{Zp}]/u.test(workdir)) return false;
  // A trailing `\` would escape the closing quote; a `\\` (a UNC path) is
  // read as one `\` inside a POSIX shell's double quotes, naming another path.
  return !workdir.endsWith("\\") && !workdir.includes("\\\\");
}

const CONFIRM = "you confirm by typing at the terminal; the editor cannot.";

function starter(s: string): string {
  if (s === "schedule") return "a schedule";
  if (s === "owner_cli") return "you, at the terminal";
  return escapeInline(s);
}

const count = (n: number | null): string => (n === null ? "unknown" : String(n));

function section(f: IacDriftFinding, now: number): string {
  const out: string[] = [`## ${inlineCode(oneLine(f.workdir))}`, ""];
  out.push(`- Status: ${escapeInline(f.status)}`);
  out.push(`- Objects changed outside Terraform: ${count(f.driftCount)}`);
  out.push(`- Changes an apply would make: ${count(f.plannedChanges)}`);
  if (f.observedDriftCount !== undefined) out.push(`- Last seen drift: ${f.observedDriftCount}`);
  out.push(`- Started by: ${starter(f.startedBy)}`);
  const when = new Date(f.checkedAt);
  const iso = Number.isNaN(when.getTime()) ? "unknown" : when.toISOString();
  out.push(`- Checked: ${formatRelativeTime(now, f.checkedAt)} (${iso})`);
  if (f.reason !== undefined && f.reason !== "") out.push(`- Reason: ${escapeInline(f.reason)}`);
  out.push("");
  if (f.lines.length > 0) {
    const body = f.lines.join("\n");
    const fence = fenceFor(body);
    out.push(fence, body, fence, "");
  }
  if (isCopyableWorkdir(f.workdir)) {
    const workdirArg = `--workdir "${f.workdir}"`;
    const check = inlineCode(oneLine(`nimbus iac drift ${workdirArg}`));
    out.push(`To check again: ${check}`, "");
    if (f.status === "drift") {
      const accept = inlineCode(oneLine(`nimbus iac accept-drift ${workdirArg}`));
      out.push(`To accept this drift into the Terraform state: ${accept} — ${CONFIRM}`, "");
    }
  } else {
    out.push(
      "This workdir's name has characters a shell would misread: quote the path by hand.",
      "",
    );
  }
  return out.join("\n");
}

export function renderIacDrift(read: IacDriftRead, now: number): string {
  const title = "# IaC drift\n";
  switch (read.kind) {
    case "unsupported":
      return `${title}\n${escapeInline(read.message)}\n`;
    case "disconnected":
      return `${title}\nNot connected to the Nimbus Gateway.\n`;
    case "failed":
      return `${title}\nCould not read IaC drift: ${escapeInline(read.message)}\n`;
    case "ok":
      if (read.findings.length === 0) {
        return `${title}\nNo drift check has run. Approve a Terraform workdir with \`nimbus connector writes enable iac --workdir <dir>\`, then run \`nimbus iac drift\`.\n`;
      }
      return `${title}\n${read.findings.map((f) => section(f, now)).join("\n")}`;
  }
}
