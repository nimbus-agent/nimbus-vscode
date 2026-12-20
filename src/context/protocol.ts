import { BRIEF_CATALOG } from "../briefs/catalog.js";
import { isGlossaryTerm } from "../briefs/params.js";
import type { Offer } from "./offers.js";
import type { WireSignalSection } from "./row-actions.js";
import type { SignalSection } from "./signals.js";

// The host↔webview contract, mirroring chat-protocol.ts — plus the validation
// that makes it safe. A webview is untrusted input: nothing it posts may reach
// executeCommand without passing both the id allowlist and an argument check.

/** What the host's collection produces: sections still carrying their actions. */
export type HostToContextView =
  | {
      type: "render";
      generation: number;
      sections: readonly SignalSection[];
      offers: readonly Offer[];
      isDirty: boolean;
    }
  | { type: "section"; generation: number; section: SignalSection }
  | { type: "paused"; reason: "hidden" | "disabled" };

/** What the webview receives: the same, with every action reduced to a key. */
export type ExtensionToContextView =
  | {
      type: "render";
      generation: number;
      sections: readonly WireSignalSection[];
      offers: readonly Offer[];
      isDirty: boolean;
    }
  | { type: "section"; generation: number; section: WireSignalSection }
  | { type: "paused"; reason: "hidden" | "disabled" };

export type ContextViewToExtension =
  | { type: "ready" }
  | { type: "run"; command: string; args?: readonly unknown[] }
  | { type: "act"; generation: number; key: string };

export type InboundResult =
  | { kind: "ready" }
  | { kind: "run"; command: string; args: readonly unknown[] }
  | { kind: "act"; generation: number; key: string }
  | { kind: "rejected"; reason: string };

/**
 * The commands a panel ROW runs. They are host-side `command` actions now
 * (see row-actions.ts): a row reaches one only through its slot key, so none
 * of these is on the webview's `run` allowlist.
 */
export const ROW_COMMAND_IDS = {
  goToProblem: "nimbus.context.goToProblem",
  reviewChanges: "nimbus.context.reviewChanges",
  branchView: "nimbus.branchView.focus",
  connectorsView: "nimbus.connectorsView.focus",
  showIacDrift: "nimbus.showIacDrift",
  showOncallNowFor: "nimbus.showOncallNowFor",
  showCostFor: "nimbus.showCostFor",
} as const;

export function allowedCommandIds(): ReadonlySet<string> {
  return new Set(BRIEF_CATALOG.map((spec) => spec.command));
}

// Briefs whose command signature accepts one optional EditorTarget. Every other
// brief takes none, except preflight's optional prefill below.
//
// Derived from the catalog's `context`, not needsEditor: a `repoFile` brief
// needs an editor but runs bare. A hand-written list of ids would drift the
// moment a brief with `context: "file"` joined the catalog: offers.ts would
// render a pre-filled button whose message this validator then refuses, so the
// button would log a warning and do nothing.
const TAKES_EDITOR_TARGET: ReadonlySet<string> = new Set(
  BRIEF_CATALOG.filter((spec) => spec.context === "file" || spec.context === "fileAndLine").map(
    (spec) => spec.command,
  ),
);

const PREFLIGHT_COMMAND = "nimbus.brief.preflight";

// Briefs taking one optional { service }.
const TAKES_SERVICE: ReadonlySet<string> = new Set(
  BRIEF_CATALOG.filter((spec) => spec.context === "service").map((spec) => spec.command),
);

// The brief taking one optional { term }.
const TAKES_TERM: ReadonlySet<string> = new Set(
  BRIEF_CATALOG.filter((spec) => spec.context === "term").map((spec) => spec.command),
);

const MAX_SERVICE_CHARS = 64;

export interface ProblemTarget {
  readonly ref: string;
  readonly line: number;
  readonly character: number;
}

export interface ServiceArg {
  readonly service: string;
}

export interface TermArg {
  readonly term: string;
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

/** A service id the Gateway accepts: 1-64 characters, no control characters. */
export function parseServiceArg(value: unknown): ServiceArg | undefined {
  const rec = plainRecord(value, ["service"]);
  if (rec === undefined) return undefined;
  const { service } = rec;
  if (typeof service !== "string") return undefined;
  if (service.length === 0 || service.length > MAX_SERVICE_CHARS) return undefined;
  if (CONTROL_CHARS.test(service)) return undefined;
  return { service };
}

/** A glossary term: 1-64 characters, single line, no control characters. */
export function parseTermArg(value: unknown): TermArg | undefined {
  const rec = plainRecord(value, ["term"]);
  if (rec === undefined) return undefined;
  const { term } = rec;
  if (typeof term !== "string" || !isGlossaryTerm(term)) return undefined;
  return { term };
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
  if (TAKES_SERVICE.has(command)) {
    return optionalOne(command, args, parseServiceArg, "{ service: string }");
  }
  if (TAKES_TERM.has(command)) {
    return optionalOne(command, args, parseTermArg, "{ term: string }");
  }
  if (command === PREFLIGHT_COMMAND) {
    return optionalOne(command, args, parsePreflightPrefill, "{ ref: string }");
  }
  return noArgs(command, args);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

// A slot key as row-actions.ts makes it: a section id, a colon, a row index.
// Nothing else is accepted, so no control character or path reaches a log line.
const ACTION_KEY = /^[a-z]+:\d{1,4}$/;

function validateAct(raw: unknown): InboundResult {
  const rec = plainRecord(raw, ["type", "generation", "key"]);
  if (rec === undefined) return { kind: "rejected", reason: "act has unexpected fields" };
  const { generation, key } = rec;
  if (!isIndex(generation)) return { kind: "rejected", reason: "act generation is not an index" };
  if (typeof key !== "string" || !ACTION_KEY.test(key)) {
    return { kind: "rejected", reason: "act key is malformed" };
  }
  return { kind: "act", generation, key };
}

export function validateInbound(raw: unknown): InboundResult {
  if (!isRecord(raw)) return { kind: "rejected", reason: "message is not an object" };
  if (raw["type"] === "ready") return { kind: "ready" };
  if (raw["type"] === "act") return validateAct(raw);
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
