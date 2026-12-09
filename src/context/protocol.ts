import { BRIEF_CATALOG, needsEditor } from "../briefs/catalog.js";
import type { Offer } from "./offers.js";
import type { SignalSection } from "./signals.js";

// The host↔webview contract, mirroring chat-protocol.ts — plus the validation
// that makes it safe. A webview is untrusted input: nothing it posts may reach
// executeCommand without passing both the id allowlist and an argument check.

export type ExtensionToContextView =
  | {
      type: "render";
      generation: number;
      sections: readonly SignalSection[];
      offers: readonly Offer[];
      isDirty: boolean;
    }
  | { type: "section"; generation: number; section: SignalSection }
  | { type: "paused"; reason: "hidden" | "disabled" };

export type ContextViewToExtension =
  | { type: "ready" }
  | { type: "run"; command: string; args?: readonly unknown[] };

export type InboundResult =
  | { kind: "ready" }
  | { kind: "run"; command: string; args: readonly unknown[] }
  | { kind: "rejected"; reason: string };

/**
 * The commands a panel ROW may run, beside the brief commands an offer may run.
 * Each has its own argument rule in COMMAND_ARGS below; a row command with no
 * rule there would be refused, which the drift guard in
 * test/unit/context-row-commands.test.ts catches.
 */
export const ROW_COMMAND_IDS = {
  goToProblem: "nimbus.context.goToProblem",
  reviewChanges: "nimbus.context.reviewChanges",
  branchView: "nimbus.branchView.focus",
  connectorsView: "nimbus.connectorsView.focus",
} as const;

export function allowedCommandIds(): ReadonlySet<string> {
  return new Set([...BRIEF_CATALOG.map((spec) => spec.command), ...Object.values(ROW_COMMAND_IDS)]);
}

// Briefs whose command signature accepts one optional EditorTarget. Every other
// brief takes none, except preflight's optional prefill below.
//
// Derived through the catalog's own needsEditor — the canonical answer to "does
// this brief take an EditorTarget". A hand-written list of ids would drift the
// moment a brief with `context: "file"` joined the catalog: offers.ts would
// render a pre-filled button whose message this validator then refuses, so the
// button would log a warning and do nothing.
const TAKES_EDITOR_TARGET: ReadonlySet<string> = new Set(
  BRIEF_CATALOG.filter((spec) => needsEditor(spec)).map((spec) => spec.command),
);

const PREFLIGHT_COMMAND = "nimbus.brief.preflight";

export interface ProblemTarget {
  readonly ref: string;
  readonly line: number;
  readonly character: number;
}

export interface PreflightPrefill {
  readonly ref: string;
}

/**
 * The record, if `value` is a PLAIN object whose own keys are all in `keys`.
 * Plain means its prototype is Object.prototype: a class instance, an array or
 * an object built over another prototype is refused, so nothing inherited
 * reaches a command. Callers then copy the named keys into a fresh object, so
 * nothing extra the webview attached survives either.
 */
function plainRecord(value: unknown, keys: readonly string[]): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  if (Object.getPrototypeOf(value) !== Object.prototype) return undefined;
  const own = Reflect.ownKeys(value);
  if (!own.every((k) => typeof k === "string" && keys.includes(k))) return undefined;
  return value as Record<string, unknown>;
}

function isIndex(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const MAX_REF_CHARS = 255;

/** A ref a webview may hand a command: 1–255 chars once trimmed, no control characters. */
export function isValidRef(s: unknown): s is string {
  if (typeof s !== "string") return false;
  const trimmed = s.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_REF_CHARS && !CONTROL_CHARS.test(s);
}

function parseEditorTarget(value: unknown): { ref: string; line: number } | undefined {
  const rec = plainRecord(value, ["ref", "line"]);
  if (rec === undefined || typeof rec["ref"] !== "string" || !isIndex(rec["line"])) {
    return undefined;
  }
  return { ref: rec["ref"], line: rec["line"] };
}

export function parseProblemTarget(value: unknown): ProblemTarget | undefined {
  const rec = plainRecord(value, ["ref", "line", "character"]);
  if (rec === undefined) return undefined;
  const { ref, line, character } = rec;
  if (!isValidRef(ref) || !isIndex(line) || !isIndex(character)) return undefined;
  return { ref, line, character };
}

export function parsePreflightPrefill(value: unknown): PreflightPrefill | undefined {
  const rec = plainRecord(value, ["ref"]);
  if (rec === undefined || !isValidRef(rec["ref"])) return undefined;
  return { ref: rec["ref"] };
}

type ArgCheck = { ok: true; args: unknown[] } | { ok: false; reason: string };

const noArgs = (command: string, args: readonly unknown[]): ArgCheck =>
  args.length === 0
    ? { ok: true, args: [] }
    : { ok: false, reason: `${command} takes no arguments` };

/** At most one argument, rebuilt by `parse`; `shape` names it in the refusal. */
function optionalOne<T>(
  command: string,
  args: readonly unknown[],
  parse: (v: unknown) => T | undefined,
  shape: string,
): ArgCheck {
  if (args.length === 0) return { ok: true, args: [] };
  if (args.length > 1) return { ok: false, reason: `${command} takes at most one argument` };
  const parsed = parse(args[0]);
  return parsed === undefined
    ? { ok: false, reason: `${command} needs ${shape}` }
    : { ok: true, args: [parsed] };
}

function checkArgs(command: string, args: readonly unknown[]): ArgCheck {
  if (TAKES_EDITOR_TARGET.has(command)) {
    return optionalOne(command, args, parseEditorTarget, "{ ref: string, line: number }");
  }
  if (command === PREFLIGHT_COMMAND) {
    return optionalOne(command, args, parsePreflightPrefill, "{ ref: string }");
  }
  if (command === ROW_COMMAND_IDS.goToProblem) {
    // Exactly one: without a target there is nothing to go to.
    if (args.length !== 1) return { ok: false, reason: `${command} takes exactly one argument` };
    return optionalOne(command, args, parseProblemTarget, "{ ref, line, character }");
  }
  return noArgs(command, args);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function validateInbound(raw: unknown): InboundResult {
  if (!isRecord(raw)) return { kind: "rejected", reason: "message is not an object" };
  if (raw["type"] === "ready") return { kind: "ready" };
  if (raw["type"] !== "run") return { kind: "rejected", reason: "unknown message type" };

  const command = raw["command"];
  if (typeof command !== "string") return { kind: "rejected", reason: "command is not a string" };
  if (!allowedCommandIds().has(command)) {
    return { kind: "rejected", reason: `command not allowlisted: ${command}` };
  }

  const rawArgs = raw["args"];
  if (rawArgs !== undefined && !Array.isArray(rawArgs)) {
    return { kind: "rejected", reason: "args is not an array" };
  }
  const checked = checkArgs(command, (rawArgs ?? []) as readonly unknown[]);
  if (!checked.ok) return { kind: "rejected", reason: checked.reason };
  return { kind: "run", command, args: checked.args };
}
