import {
  isJsonRpcError,
  type StandingListResult,
  type WorkflowRow,
  type WorkflowSaveParams,
} from "@nimbus-dev/client";
import type { CommandUi } from "../command-ui.js";
import { noCodicons, plainLine, safeTitlePart } from "../markdown-text.js";
import { isMethodNotFound, rpcErrorToken, type UnsupportedLatch } from "../rpc-errors.js";
import { STANDING_METHOD, STANDING_UNSUPPORTED } from "../standing/client.js";
import {
  deleteModal,
  MAX_DOC_BYTES,
  NEW_WORKFLOW_TEXT,
  parseWorkflowDoc,
  type StandingCount,
  saveImpact,
  saveModal,
  scheduleNote,
  sentDescription,
  stepSummary,
  type WorkflowDoc,
  workflowDocText,
} from "./authoring.js";

// Open, save and delete saved workflows, over injected deps. Each command pins
// one client and stops if the connection is replaced before it writes. A save
// sends what was parsed before its modal, never the buffer as it is later, and
// is refused if the workflow changed on the Gateway meanwhile. No Retry: a
// failed write is re-run from the start, with fresh reads. Logs carry a code or
// token, never a Gateway message. No `vscode`.

export interface WorkflowAuthoringClientLike {
  workflowList(): Promise<{ workflows: WorkflowRow[] }>;
  workflowSave(p: WorkflowSaveParams): Promise<{ id: string }>;
  workflowDelete(p: { name: string }): Promise<{ ok: boolean }>;
  standingList(): Promise<StandingListResult>;
}

export interface WorkflowAuthoringDeps extends CommandUi {
  client(): WorkflowAuthoringClientLike | undefined;
  latch: UnsupportedLatch;
  activeDocument(): { text: string; scheme: string } | undefined;
  isTrusted(): boolean;
  openUntitled(fileName: string, content: string): Promise<void>;
  /** A modal; true when the user chose `button`. */
  confirm(message: string, detail: string, button: string): Promise<boolean>;
  refreshView(): void;
}

type Target = { workflowName: string } | undefined;

const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const CONNECTION_CHANGED =
  "The Gateway connection changed. Nothing was changed; run the command again.";
const NEW_ITEM = "New workflow…";
const GATEWAY_TEXT_MAX = 300;

const shown = (s: string): string => noCodicons(plainLine(s, 120));
const rpcCode = (e: unknown): number | undefined =>
  isJsonRpcError(e) ? (e.code ?? undefined) : undefined;
const code = (e: unknown): string => rpcErrorToken(e) ?? String(rpcCode(e) ?? "no code");

function connected(deps: WorkflowAuthoringDeps): WorkflowAuthoringClientLike | undefined {
  const c = deps.client();
  if (c === undefined) void deps.info(NOT_CONNECTED);
  return c;
}

async function list(
  deps: WorkflowAuthoringDeps,
  origin: WorkflowAuthoringClientLike,
): Promise<WorkflowRow[] | undefined> {
  try {
    return (await origin.workflowList()).workflows;
  } catch (e) {
    deps.log.warn(`workflow list failed (${code(e)})`);
    void deps.error("Nimbus could not read the saved workflows.");
    return undefined;
  }
}

async function standingFor(
  deps: WorkflowAuthoringDeps,
  origin: WorkflowAuthoringClientLike,
  name: string,
): Promise<StandingCount> {
  if (deps.latch.get(STANDING_METHOD) !== undefined) return undefined;
  try {
    const { rules } = await origin.standingList();
    return rules.filter(
      (r) => r.workflowName === name && (r.state === "live" || r.state === "paused"),
    ).length;
  } catch (e) {
    if (isMethodNotFound(e) && deps.client() === origin) {
      deps.latch.set(STANDING_METHOD, STANDING_UNSUPPORTED);
      return undefined;
    }
    deps.log.warn(`standing read for a workflow failed (${code(e)})`);
    return "unknown";
  }
}

async function pickRow(
  deps: WorkflowAuthoringDeps,
  rows: WorkflowRow[],
  target: Target,
  placeHolder: string,
  withNew: boolean,
): Promise<WorkflowRow | "new" | undefined> {
  if (target !== undefined) {
    const found = rows.find((r) => r.name === target.workflowName);
    if (found === undefined)
      void deps.warn(`Nimbus: no saved workflow named "${shown(target.workflowName)}".`);
    return found;
  }
  const items: { label: string; description: string; row?: WorkflowRow }[] = [];
  if (withNew) items.push({ label: NEW_ITEM, description: "start from a template" });
  for (const r of rows) {
    items.push({
      label: shown(r.name),
      description: r.description === null ? "" : shown(r.description),
      row: r,
    });
  }
  if (items.length === 0) {
    void deps.info("Nimbus: no saved workflows.");
    return undefined;
  }
  const picked = await deps.pick(items, { placeHolder });
  if (picked === undefined) return undefined;
  return picked.row ?? "new";
}

/**
 * A saved document keeps the basedOnUpdatedAt it was opened with, and the
 * editor does not rewrite the user's buffer. So per workflow this remembers
 * the versions this window's saves replaced and the version its last save made:
 * a baseline among the former is current while the Gateway still holds the
 * latter. A change by anyone else moves the Gateway past it and stops the tab.
 */
function createOwnSaves() {
  const ownSaves = new Map<string, { replaced: Set<number>; made: number }>();

  return {
    /** Whether a document opened at `basedOn` may still replace `existing`. */
    holds(name: string, basedOn: number, existing: WorkflowRow | undefined): boolean {
      if (existing === undefined) return false;
      if (existing.updated_at === basedOn) return true;
      const own = ownSaves.get(name);
      return own?.made === existing.updated_at && own.replaced.has(basedOn);
    },

    /** Remembers the version a save just made, and the one it replaced. */
    async note(
      origin: WorkflowAuthoringClientLike,
      name: string,
      before: number | undefined,
    ): Promise<void> {
      let made: number | undefined;
      try {
        made = (await origin.workflowList()).workflows.find((r) => r.name === name)?.updated_at;
      } catch {
        made = undefined;
      }
      if (made === undefined) {
        ownSaves.delete(name);
        return;
      }
      const replaced = ownSaves.get(name)?.replaced ?? new Set<number>();
      if (before !== undefined) replaced.add(before);
      ownSaves.set(name, { replaced, made });
    },
  };
}

type OwnSaves = ReturnType<typeof createOwnSaves>;

/** The active document, size- and trust-checked and parsed; undefined after saying why. */
function readActiveDoc(deps: WorkflowAuthoringDeps): WorkflowDoc | undefined {
  const active = deps.activeDocument();
  if (active === undefined) {
    void deps.info("Open a workflow JSON document first (Open Workflow as JSON…).");
    return undefined;
  }
  if (Buffer.byteLength(active.text, "utf8") > MAX_DOC_BYTES) {
    void deps.warn("This document is larger than 256 KB, more than a workflow holds.");
    return undefined;
  }
  if (!deps.isTrusted() && active.scheme !== "untitled") {
    void deps.warn(
      "In Restricted Mode a workflow can be saved only from an untitled document: copy it into one (Open Workflow as JSON… → New workflow…).",
    );
    return undefined;
  }
  const parsed = parseWorkflowDoc(active.text);
  if (!parsed.ok) {
    void deps.warn(parsed.message);
    return undefined;
  }
  return parsed.doc;
}

/** Read the list again: false, after saying so, if the workflow appeared, vanished or changed. */
async function unchangedSince(
  deps: WorkflowAuthoringDeps,
  origin: WorkflowAuthoringClientLike,
  name: string,
  existing: WorkflowRow | undefined,
): Promise<boolean> {
  const again = await list(deps, origin);
  if (again === undefined) return false;
  const now = again.find((r) => r.name === name);
  if (now?.updated_at === existing?.updated_at) return true;
  void deps.warn(
    `The workflow "${shown(name)}" changed on the Gateway meanwhile. Nothing was saved; open it again.`,
  );
  return false;
}

function reportSaveFailure(deps: WorkflowAuthoringDeps, e: unknown): void {
  deps.log.warn(`workflow save failed (${code(e)})`);
  if (rpcCode(e) === -32602 && e instanceof Error) {
    void deps.error(
      `The Gateway refused the workflow: ${noCodicons(plainLine(e.message, GATEWAY_TEXT_MAX))}`,
    );
  } else {
    void deps.error("Nimbus could not save the workflow.");
  }
}

async function openWorkflow(deps: WorkflowAuthoringDeps, target: Target): Promise<void> {
  const origin = connected(deps);
  if (origin === undefined) return;
  const rows = await list(deps, origin);
  if (rows === undefined) return;
  const picked = await pickRow(deps, rows, target, "Which workflow to open?", true);
  if (picked === undefined) return;
  if (picked === "new") {
    await deps.openUntitled("Workflow — new-workflow.json", NEW_WORKFLOW_TEXT);
    return;
  }
  const text = workflowDocText(picked);
  if (text === undefined) {
    void deps.warn("This workflow's stored steps could not be read, so it was not opened.");
    return;
  }
  await deps.openUntitled(`Workflow — ${safeTitlePart(picked.name) || "workflow"}.json`, text);
}

/** What a save will send, and the modal that says what it replaces. */
async function plannedSave(
  deps: WorkflowAuthoringDeps,
  origin: WorkflowAuthoringClientLike,
  doc: WorkflowDoc,
  existing: WorkflowRow | undefined,
  impact: Exclude<ReturnType<typeof saveImpact>, { kind: "unchanged" }>,
) {
  const standing =
    impact.kind === "replace" ? await standingFor(deps, origin, doc.name) : undefined;
  const description = sentDescription(doc, existing);
  const stepsJson = JSON.stringify(doc.steps);
  const modal = saveModal(
    doc.name,
    impact,
    stepSummary(doc.steps),
    standing,
    existing === undefined ? undefined : scheduleNote(existing),
  );
  return { description, stepsJson, modal };
}

async function saveWorkflow(deps: WorkflowAuthoringDeps, saves: OwnSaves): Promise<void> {
  const doc = readActiveDoc(deps);
  if (doc === undefined) return;
  const origin = connected(deps);
  if (origin === undefined) return;
  const rows = await list(deps, origin);
  if (rows === undefined) return;
  const existing = rows.find((r) => r.name === doc.name);
  if (doc.basedOn !== undefined && !saves.holds(doc.name, doc.basedOn, existing)) {
    void deps.warn(
      `The workflow "${shown(doc.name)}" changed on the Gateway since this document was opened. Nothing was saved: open it again, or remove "basedOnUpdatedAt" to save over it.`,
    );
    return;
  }
  const impact = saveImpact(doc, existing);
  if (impact.kind === "unchanged") {
    void deps.info(`No changes to save to "${shown(doc.name)}".`);
    return;
  }
  const { description, stepsJson, modal } = await plannedSave(deps, origin, doc, existing, impact);
  if (!(await deps.confirm(modal.message, modal.detail, modal.button))) return;
  if (deps.client() !== origin) {
    void deps.warn(CONNECTION_CHANGED);
    return;
  }
  if (!(await unchangedSince(deps, origin, doc.name, existing))) return;
  try {
    await origin.workflowSave({ name: doc.name, description, stepsJson });
  } catch (e) {
    reportSaveFailure(deps, e);
    return;
  }
  await saves.note(origin, doc.name, existing?.updated_at);
  deps.refreshView();
  void deps.info(`Saved "${shown(doc.name)}".`);
}

async function removeWorkflow(deps: WorkflowAuthoringDeps, target: Target): Promise<void> {
  const origin = connected(deps);
  if (origin === undefined) return;
  const rows = await list(deps, origin);
  if (rows === undefined) return;
  const picked = await pickRow(deps, rows, target, "Which workflow to delete?", false);
  if (picked === undefined || picked === "new") return;
  const standing = await standingFor(deps, origin, picked.name);
  const modal = deleteModal(picked.name, standing, scheduleNote(picked));
  if (!(await deps.confirm(modal.message, modal.detail, "Delete"))) return;
  if (deps.client() !== origin) {
    void deps.warn(CONNECTION_CHANGED);
    return;
  }
  let ok: boolean;
  try {
    ok = (await origin.workflowDelete({ name: picked.name })).ok;
  } catch (e) {
    deps.log.warn(`workflow delete failed (${code(e)})`);
    void deps.error("Nimbus could not delete the workflow.");
    return;
  }
  deps.refreshView();
  void deps.info(
    ok
      ? `Deleted "${shown(picked.name)}".`
      : `The workflow "${shown(picked.name)}" was not found; it may already be gone.`,
  );
}

export function createWorkflowAuthoringCommands(deps: WorkflowAuthoringDeps): {
  open(target?: Target): Promise<void>;
  save(): Promise<void>;
  remove(target?: Target): Promise<void>;
} {
  const saves = createOwnSaves();
  return {
    open: (target?: Target) => openWorkflow(deps, target),
    save: () => saveWorkflow(deps, saves),
    remove: (target?: Target) => removeWorkflow(deps, target),
  };
}
