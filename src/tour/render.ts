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

/** A scoped tour's statement; `root` is the Gateway's normalised form of the folder that was sent. */
function scopedStatement(root: string): string {
  return `This tour is aimed at ${inlineCode(oneLine(root))} where it reads code: *Why this code exists* and *Who owns this code* pick from that folder. Every other step reads the whole index. Each step is a command to run at the terminal; the editor does not run them.`;
}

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

const isAllowed = (c: string): boolean =>
  (c >= "a" && c <= "z") ||
  (c >= "A" && c <= "Z") ||
  (c >= "0" && c <= "9") ||
  "._-/:+@= ".includes(c);

/** `[A-Za-z]:\` at the start of `s`. */
function startsWithDrivePath(s: string): boolean {
  const d = s.charAt(0);
  const isLetter = (d >= "a" && d <= "z") || (d >= "A" && d <= "Z");
  return isLetter && s.charAt(1) === ":" && s.charAt(2) === "\\";
}

interface LineState {
  quoted: boolean;
  quoteBody: string;
  wordStart: boolean;
}

/** One character inside double quotes; false refuses the line. */
function stepQuoted(st: LineState, c: string, next: string): boolean {
  if (c !== '"') {
    if (c !== "\\" && !isAllowed(c)) return false;
    st.quoteBody += c;
    return true;
  }
  if (st.quoteBody.includes("\\") && !startsWithDrivePath(st.quoteBody)) return false;
  if (st.quoteBody.endsWith("\\")) return false;
  // A quote wraps a whole word: PowerShell starts a new token after a closing quote.
  if (next !== "" && next !== " ") return false;
  st.quoted = false;
  st.wordStart = false;
  return true;
}

/** One character outside double quotes; false refuses the line. */
function stepUnquoted(st: LineState, c: string): boolean {
  if (c === '"') {
    if (!st.wordStart) return false;
    st.quoted = true;
    st.quoteBody = "";
    st.wordStart = false;
    return true;
  }
  if (!isAllowed(c)) return false;
  if (c === " ") {
    st.wordStart = true;
    return true;
  }
  if (st.wordStart && (c === "@" || c === "=")) return false;
  st.wordStart = false;
  return true;
}

/**
 * An allowlist, in one linear pass. Outside double quotes every character is in
 * `[A-Za-z0-9._\-/:+@= ]` and no word starts with `@` (PowerShell splatting) or
 * `=` (zsh). Inside, the same set plus a backslash, and a quoted argument holding
 * any backslash must start with a drive path (`C:\`), so a UNC or POSIX path
 * with a backslash is refused. Quotes balance; `\"` is refused. Anything else
 * (smart quotes, `;`, `$`, a backtick, `%`, `!`, any non-ASCII) is refused.
 */
function isSafeLine(line: string): boolean {
  const st: LineState = { quoted: false, quoteBody: "", wordStart: true };
  for (let i = 0; i < line.length; i++) {
    const c = line.charAt(i);
    const ok = st.quoted ? stepQuoted(st, c, line.charAt(i + 1)) : stepUnquoted(st, c);
    if (!ok) return false;
  }
  return !st.quoted;
}

/** A step's command as a fenced `sh` block, or `COMMAND_HIDDEN` when it is not safe to show. */
export function commandBlock(command: string): string {
  if (typeof command !== "string") return COMMAND_HIDDEN;
  const line = stripLineControls(command, COMMAND_MAX);
  if (line.includes("\n") || !line.startsWith("nimbus ")) return COMMAND_HIDDEN;
  if (!isSafeLine(line)) return COMMAND_HIDDEN;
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

/** What the reply holds, whatever its shape: the gateway may be older or newer than this client. */
function readPlan(r: unknown) {
  const rec = isRec(r) ? r : {};
  return {
    steps: list(rec.steps) as TourStep[],
    more: list(rec.more) as TourStep[],
    skipped: list(rec.skipped) as TourSkip[],
    t0: typeof rec.t0 === "number" ? rec.t0 : null,
    root: str(rec.root),
  };
}

/** The tour tab's Markdown. */
export function renderTour(r: TourPlanResult, now: number): string {
  const { steps, more, skipped, t0, root } = readPlan(r);

  const out: string[] = [
    "# A tour of what Nimbus has indexed",
    `Planned ${formatTabTime(now, t0)}.`,
    root === "" ? STATEMENT : scopedStatement(root),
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
