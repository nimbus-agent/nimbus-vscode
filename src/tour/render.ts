import type { TourPlanResult, TourSkip, TourStep } from "@nimbus-dev/client";
import { inlineCode, oneLine, proseLine, stripLineControls } from "../markdown-text.js";
import { formatTabTime } from "../sidebar/relative-time.js";

// The tour's tab. Pure: no `vscode`. Every step's command is text to copy; the
// editor never runs one, and never shows one a shell would expand or that would
// do something other than what it says. `args` is never read: `command` is the
// Gateway's one rendering of it.

export const TOUR_TITLE = "Nimbus tour.md";

export const COMMAND_HIDDEN =
  "This step's command is not shown: it holds characters a shell would expand. Run `nimbus wow` at the terminal to see it.";

const TITLE_MAX = 200;
const PROSE_MAX = 500;
const COMMAND_MAX = 1_000;

const STATEMENT =
  "This tour is not about the folder open here. Its first step, when there is one, picks code from the first of the Gateway's configured roots that has indexed code; every other step reads the whole index. Each step is a command to run at the terminal; the editor does not run them.";

const KIND_LABELS = new Map<string, string>([
  ["why", "Why this code exists"],
  ["owners", "Who owns this code"],
  ["oncall", "On-call triage"],
  ["standup", "Your last 24 hours"],
  ["decisions", "Decisions"],
  ["glossary", "Glossary"],
]);

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Characters a POSIX shell, `cmd.exe` or PowerShell expands or breaks out on. */
const EXPANDING = /[`$%!]/;

/**
 * True when `line` holds a backslash a POSIX shell would eat, a `\"` that breaks
 * out of a quote, or a double quote left open. Inside double quotes a backslash
 * not followed by `"` is kept (the two Windows-path forms); outside, none is.
 * One linear pass.
 */
function hasShellHazard(line: string): boolean {
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      quoted = !quoted;
    } else if (c === "\\") {
      if (!quoted || line[i + 1] === '"') return true;
    }
  }
  return quoted;
}

/** A step's command as a fenced `sh` block, or `COMMAND_HIDDEN` when it is not safe to show. */
export function commandBlock(command: string): string {
  if (typeof command !== "string") return COMMAND_HIDDEN;
  const line = stripLineControls(command, COMMAND_MAX);
  if (line.includes("\n") || !line.startsWith("nimbus ")) return COMMAND_HIDDEN;
  if (EXPANDING.test(line) || hasShellHazard(line)) return COMMAND_HIDDEN;
  return `\`\`\`sh\n${line}\n\`\`\``;
}

function renderStep(s: unknown, n: number): string {
  const rec = isRec(s) ? s : {};
  const title = proseLine(str(rec.title), TITLE_MAX);
  const reason = proseLine(str(rec.reason), PROSE_MAX);
  const parts = [`### ${n}. ${title}`];
  if (reason !== "") parts.push(reason);
  parts.push(commandBlock(str(rec.command)));
  return parts.join("\n\n");
}

function kindText(kind: string): string | undefined {
  const label = KIND_LABELS.get(kind);
  if (label !== undefined) return label;
  const one = oneLine(kind);
  return one === "" ? undefined : inlineCode(one);
}

function skipLine(s: unknown): string {
  const rec = isRec(s) ? s : {};
  const kind = kindText(str(rec.kind));
  const reason = proseLine(str(rec.reason), PROSE_MAX);
  if (kind === undefined) return `- ${reason === "" ? "Skipped" : reason}`;
  return reason === "" ? `- ${kind}` : `- ${kind}: ${reason}`;
}

/** The tour tab's Markdown. */
export function renderTour(r: TourPlanResult, now: number): string {
  const steps = list(isRec(r) ? r.steps : undefined) as TourStep[];
  const more = list(isRec(r) ? r.more : undefined) as TourStep[];
  const skipped = list(isRec(r) ? r.skipped : undefined) as TourSkip[];
  const t0 = isRec(r) && typeof r.t0 === "number" ? r.t0 : null;

  const out: string[] = [
    "# A tour of what Nimbus has indexed",
    `Planned ${formatTabTime(now, t0)}.`,
    STATEMENT,
  ];

  let n = 0;
  for (const s of steps) out.push(renderStep(s, ++n));
  if (more.length > 0) {
    out.push("## More, if you want them:");
    for (const s of more) out.push(renderStep(s, ++n));
  }
  if (skipped.length > 0) {
    out.push("## Not in this tour:", skipped.map(skipLine).join("\n"));
  }
  if (steps.length === 0 && more.length === 0) {
    const none = "Nimbus found nothing to tour yet.";
    out.push(skipped.length > 0 ? `${none} Each skipped step above says why.` : none);
  }
  out.push("The whole tour, at the terminal:", "```sh\nnimbus wow\n```");
  return `${out.join("\n\n")}\n`;
}
