import { noCodicons, plainLine } from "../markdown-text.js";

// Pure: the workflow document the editor opens and saves, what a save would
// change, and the modal text that says so. The Gateway validates the steps at
// save; this checks only the shape it needs to count and describe them, and the
// one mistake the Gateway forgives silently — a `run` step with no prompt is
// dropped, not refused. No `vscode`.

export const MAX_DOC_BYTES = 256 * 1024;
const NAME_MAX = 200;
const SHOWN_MAX = 120;
const MAX_DEPTH = 64;

/** Deeper than `MAX_DEPTH`, measured without recursion (a deep document would overflow it). */
function tooDeep(root: unknown): boolean {
  const stack: Array<[unknown, number]> = [[root, 0]];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    const [v, depth] = next;
    if (typeof v !== "object" || v === null) continue;
    if (depth > MAX_DEPTH) return true;
    for (const child of Object.values(v)) stack.push([child, depth + 1]);
  }
  return false;
}

export type WorkflowDoc = {
  name: string;
  /** `undefined` when the document has no `description` key. */
  description: string | null | undefined;
  steps: unknown[];
  /** The Gateway's `updated_at` of the version this document was opened from. */
  basedOn?: number;
};

export type SaveImpact =
  | { kind: "new" }
  | { kind: "replace"; stepsChanged: boolean; descriptionChanged: boolean }
  | { kind: "unchanged" };

export type StandingCount = number | "unknown" | undefined;

type StepSummary = { text: string; tools: string[] };

const shown = (s: string): string => noCodicons(plainLine(s, SHOWN_MAX));

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function stepProblem(step: unknown, n: number): string | undefined {
  if (!isRecord(step)) return `Step ${n} is not an object.`;
  const kind = step["kind"];
  if (kind !== undefined && typeof kind !== "string")
    return `Step ${n} has a kind that is not text.`;
  if (kind === undefined || kind === "run") {
    const run = step["run"];
    if (typeof run !== "string" || run.trim() === "") {
      return `Step ${n} is a model step with no "run" prompt; the Gateway would drop it. (A "prompt" key is the usual cause: rename it "run".)`;
    }
  }
  return undefined;
}

// A line that starts like a YAML workflow key; [ \t]* rather than \s* so no
// run of newlines can backtrack.
const YAML_KEY = /^[ \t]*(?:name|description|steps)[ \t]*:/m;

function notJsonMessage(text: string): string {
  return YAML_KEY.test(text)
    ? "This document is not JSON. Save a YAML workflow at the terminal: nimbus workflow save <name> --file <path>."
    : "This document is not JSON.";
}

function isBasedOn(v: unknown): v is number | undefined {
  return v === undefined || (typeof v === "number" && Number.isFinite(v));
}

/** Code-point order, the same on every machine: canonical JSON must not depend on a locale. */
function byCodePoint(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function parseWorkflowDoc(
  text: string,
): { ok: true; doc: WorkflowDoc } | { ok: false; message: string } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, message: notJsonMessage(text) };
  }
  if (!isRecord(value))
    return { ok: false, message: "A workflow is a JSON object with a name and steps." };
  if (tooDeep(value)) {
    return { ok: false, message: `This document is nested more than ${MAX_DEPTH} levels deep.` };
  }
  const basedOn = value["basedOnUpdatedAt"];
  if (!isBasedOn(basedOn)) {
    return {
      ok: false,
      message:
        '"basedOnUpdatedAt" must be the number Open Workflow as JSON wrote; remove it to save over any version.',
    };
  }
  const rawName = value["name"];
  if (typeof rawName !== "string") return { ok: false, message: 'The workflow needs a "name".' };
  const name = rawName.trim();
  if (name === "" || name.length > NAME_MAX || /[\p{Cc}\p{Cf}]/u.test(name)) {
    return {
      ok: false,
      message: `The name must be 1–${NAME_MAX} characters, with no control characters.`,
    };
  }
  const description = value["description"];
  if (description !== undefined && description !== null && typeof description !== "string") {
    return { ok: false, message: 'The "description" must be text or null.' };
  }
  const steps = value["steps"];
  if (!Array.isArray(steps) || steps.length === 0) {
    return { ok: false, message: 'The workflow needs "steps", a list of at least one step.' };
  }
  for (const [i, step] of steps.entries()) {
    const problem = stepProblem(step, i + 1);
    if (problem !== undefined) return { ok: false, message: problem };
  }
  const doc: WorkflowDoc = { name, description, steps };
  if (typeof basedOn === "number") doc.basedOn = basedOn;
  return { ok: true, doc };
}

export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (isRecord(v)) {
    const keys = Object.keys(v).sort(byCodePoint);
    const pairs = keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`);
    return `{${pairs.join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

const KINDS = ["model", "query", "write", "report", "other"] as const;

function kindOf(step: unknown): (typeof KINDS)[number] {
  const kind = isRecord(step) ? step["kind"] : undefined;
  if (kind === undefined || kind === "run") return "model";
  if (kind === "query" || kind === "write" || kind === "report") return kind;
  return "other";
}

export function stepSummary(steps: readonly unknown[]): StepSummary {
  const counts = new Map<string, number>();
  const tools: string[] = [];
  for (const step of steps) {
    const kind = kindOf(step);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    const tool = isRecord(step) ? step["tool"] : undefined;
    if (kind === "write" && typeof tool === "string" && !tools.includes(tool)) tools.push(tool);
  }
  const parts = KINDS.filter((k) => counts.has(k)).map((k) => `${counts.get(k)} ${k}`);
  const total = `${steps.length} ${steps.length === 1 ? "step" : "steps"}`;
  return { text: `${total}: ${parts.join(", ")}`, tools };
}

function parseSteps(stepsJson: string): unknown[] | undefined {
  try {
    const v: unknown = JSON.parse(stepsJson);
    return Array.isArray(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

export function workflowDocText(row: {
  name: string;
  description: string | null;
  steps_json: string;
  updated_at: number;
}): string | undefined {
  const steps = parseSteps(row.steps_json);
  if (steps === undefined) return undefined;
  const doc = {
    name: row.name,
    description: row.description,
    basedOnUpdatedAt: row.updated_at,
    steps,
  };
  return `${JSON.stringify(doc, null, 2)}\n`;
}

export const NEW_WORKFLOW_TEXT = `${JSON.stringify(
  {
    name: "new-workflow",
    description: "",
    steps: [{ run: "Summarise what changed in my inbox today." }],
  },
  null,
  2,
)}\n`;

type Existing = { description: string | null; steps_json: string };

export function sentDescription(doc: WorkflowDoc, existing: Existing | undefined): string | null {
  if (doc.description !== undefined) return doc.description;
  return existing?.description ?? null;
}

export function saveImpact(doc: WorkflowDoc, existing: Existing | undefined): SaveImpact {
  if (existing === undefined) return { kind: "new" };
  const old = parseSteps(existing.steps_json);
  const stepsChanged = old === undefined || canonicalJson(old) !== canonicalJson(doc.steps);
  const descriptionChanged = sentDescription(doc, existing) !== existing.description;
  if (!stepsChanged && !descriptionChanged) return { kind: "unchanged" };
  return { kind: "replace", stepsChanged, descriptionChanged };
}

function standingLine(standing: StandingCount, verb: string): string | undefined {
  if (standing === "unknown") return "Its standing approvals could not be checked.";
  if (standing === undefined || standing === 0) return undefined;
  const noun = standing === 1 ? "standing approval is" : "standing approvals are";
  return `${standing} ${noun} bound to this workflow and will ${verb}.`;
}

/**
 * What the workflow list said about a schedule: one set, none (`null`), or
 * nothing at all (`undefined`, a Gateway whose list does not carry it).
 */
export type ScheduleNote = { schedule: string; tz: string | null } | null | undefined;

/** `0 8 * * 1 (UTC)`: plain text, one line, no codicons — a modal renders no Markdown. */
function scheduleText(s: { schedule: string; tz: string | null }): string {
  const tz = s.tz === null || s.tz.trim() === "" ? "" : ` (${shown(s.tz)})`;
  return `${shown(s.schedule)}${tz}`;
}

/** The schedule the list row carries; absent fields read as unknown. */
export function scheduleNote(row: {
  schedule?: string | null;
  schedule_tz?: string | null;
}): ScheduleNote {
  if (row.schedule === undefined) return undefined;
  if (row.schedule === null || row.schedule.trim() === "") return null;
  return { schedule: row.schedule, tz: row.schedule_tz ?? null };
}

export function saveModal(
  name: string,
  impact: Exclude<SaveImpact, { kind: "unchanged" }>,
  summary: StepSummary,
  standing: StandingCount,
  schedule?: ScheduleNote,
): { message: string; detail: string; button: "Save" | "Replace" } {
  const lines = [summary.text.endsWith(".") ? summary.text : `${summary.text}.`];
  if (summary.tools.length > 0) lines.push(`Writes with: ${summary.tools.map(shown).join(", ")}.`);
  if (impact.kind === "new") {
    return {
      message: `Save the new workflow "${shown(name)}"?`,
      detail: lines.join("\n"),
      button: "Save",
    };
  }
  if (schedule === undefined) {
    lines.push(
      "If this workflow runs on a schedule, saving here removes the schedule; set it again with nimbus workflow save <name> --file … --schedule ….",
    );
  } else if (schedule !== null) {
    lines.push(
      `It runs on the schedule ${scheduleText(schedule)}; saving here removes it. Set it again with nimbus workflow save <name> --file … --schedule ….`,
    );
  }
  if (impact.stepsChanged) {
    const s = standingLine(standing, "stop matching the new steps");
    if (s !== undefined) lines.push(s);
    lines.push(
      "A run blocked waiting for your approval can no longer be resumed, and learned approval suggestions start over.",
    );
  }
  return {
    message: `Replace the saved workflow "${shown(name)}"?`,
    detail: lines.join("\n"),
    button: "Replace",
  };
}

export function deleteModal(
  name: string,
  standing: StandingCount,
  schedule?: ScheduleNote,
): { message: string; detail: string } {
  let gone = " Any schedule set on it goes too.";
  if (schedule === null) gone = "";
  else if (schedule !== undefined) gone = ` Its schedule, ${scheduleText(schedule)}, goes too.`;
  const lines = [
    `This cannot be undone.${gone}`,
    "To keep a copy, use Open Workflow as JSON first.",
  ];
  const s = standingLine(standing, "no longer apply");
  if (s !== undefined) lines.push(s);
  return { message: `Delete the workflow "${shown(name)}"?`, detail: lines.join("\n") };
}
