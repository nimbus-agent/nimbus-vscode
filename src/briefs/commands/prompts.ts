// What a brief asks the user before anything is sent.

import type { ServiceView } from "@nimbus-dev/client";
import { parseServiceArg } from "../../context/protocol.js";
import { repoServiceItems, type ServiceItem } from "../../service-pick.js";
import type { TextEditorLike } from "../../vscode-shim.js";
import { memoryFolder, type NamespaceStore } from "../namespace-store.js";
import { isGlossaryTerm, type JanitorTarget, toRelativeRef } from "../params.js";

const ALL_SERVICES = "All services";

export interface BriefPromptDeps {
  activeEditor(): TextEditorLike | undefined;
  roots(): readonly string[];
  services(): Promise<{ repo: readonly ServiceView[]; all: readonly ServiceView[] } | undefined>;
  wordAtCursor(): string | undefined;
  namespaces: NamespaceStore;
  defaultNamespace(): string;
  window: {
    showQuickPick<T extends { label: string }>(
      items: readonly T[],
      opts?: { placeHolder?: string },
    ): Thenable<T | undefined>;
    showInputBox(opts?: {
      prompt?: string;
      value?: string;
      placeHolder?: string;
      validateInput?: (value: string) => string | undefined;
    }): Thenable<string | undefined>;
  };
}

const POSITIVE_INT = /^[1-9]\d*$/;
const IDLE_DAYS_ERROR =
  "Enter a whole number of days greater than zero, or leave blank for the Gateway default.";
// A digit string can match POSITIVE_INT while being too long for Number()
// to represent exactly (or to overflow to Infinity) — neither belongs in
// the IPC payload, so the safe-integer check gates the regex, not just Number().
const isValidIdleDays = (v: string): boolean =>
  POSITIVE_INT.test(v) && Number.isSafeInteger(Number(v));

// showInputBox has THREE outcomes, not two, and collapsing them sends
// something the user tried to cancel. Escape returns undefined; Enter on a
// blank box returns "". Those mean opposite things on the idleDays prompt —
// abort the command, versus accept the Gateway's default — so the type keeps
// them apart rather than the call sites guessing.
type Answer = { kind: "dismissed" } | { kind: "value"; value: string };

async function ask(
  deps: BriefPromptDeps,
  prompt: string,
  opts: { value?: string; validate?: (v: string) => string | undefined } = {},
): Promise<Answer> {
  const answer = await deps.window.showInputBox({
    prompt,
    ...(opts.value !== undefined && opts.value.length > 0 ? { value: opts.value } : {}),
    ...(opts.validate !== undefined ? { validateInput: opts.validate } : {}),
  });
  if (answer === undefined) return { kind: "dismissed" };
  return { kind: "value", value: answer.trim() };
}

/** A required answer: dismissed or blank both cancel, and both do so silently. */
async function askRequired(
  deps: BriefPromptDeps,
  prompt: string,
  opts: { value?: string } = {},
): Promise<string | undefined> {
  const answer = await ask(deps, prompt, opts);
  if (answer.kind === "dismissed" || answer.value.length === 0) return undefined;
  return answer.value;
}

// undefined = Escape, { } = All services, { service } = one. Repo services
// first, then the rest, each id once; without a catalog, only All services —
// the user still confirms, and the gate previews, before anything is sent.
export async function pickService(
  deps: BriefPromptDeps,
): Promise<{ service?: string } | undefined> {
  // Catalog data: an id the Gateway would refuse (empty, over 64 characters, or
  // with a control character) is never offered.
  const items: ServiceItem[] = repoServiceItems(
    await deps.services(),
    (s) => parseServiceArg({ service: s.id }) !== undefined,
  );
  items.push({ label: ALL_SERVICES });
  const picked = await deps.window.showQuickPick(items, { placeHolder: "Which service?" });
  if (picked === undefined) return undefined;
  return picked.service === undefined ? {} : { service: picked.service };
}

// undefined = Escape, { } = the whole glossary, { term } = one term. A
// single-line selection that is a valid term is used as is, without a prompt:
// selecting it was the question. Anything else asks, prefilled with the word
// at the cursor, which the user still edits and confirms.
export async function pickTerm(deps: BriefPromptDeps): Promise<{ term?: string } | undefined> {
  const editor = deps.activeEditor();
  if (editor !== undefined && !editor.selection.isEmpty) {
    const selected = editor.document.getText(editor.selection).trim();
    if (isGlossaryTerm(selected)) return { term: selected };
  }
  const prefill = deps.wordAtCursor();
  const answer = await deps.window.showInputBox({
    prompt: "Term to look up (blank lists the whole glossary)",
    ...(prefill === undefined ? {} : { value: prefill }),
    validateInput: (v) =>
      v.trim().length === 0 || isGlossaryTerm(v.trim())
        ? undefined
        : "A term is 1 to 64 characters on one line.",
  });
  if (answer === undefined) return undefined;
  const term = answer.trim();
  return term.length === 0 ? {} : { term };
}

export async function askJanitor(deps: BriefPromptDeps): Promise<JanitorTarget | undefined> {
  const editor = deps.activeEditor();
  const prefill =
    editor === undefined ? undefined : toRelativeRef(editor.document.fileName, deps.roots());
  const resourceRef = await askRequired(deps, "Resource to check for idleness", {
    ...(prefill !== undefined ? { value: prefill } : {}),
  });
  if (resourceRef === undefined) return undefined;

  const days = await ask(deps, "Idle for how many days? (blank = Gateway default)", {
    validate: (v) =>
      v.trim().length === 0 || isValidIdleDays(v.trim()) ? undefined : IDLE_DAYS_ERROR,
  });
  // Escape aborts the whole command. Blank means "use the Gateway default",
  // which is a decision, not an abort. Treating Escape as blank would send a
  // brief the user was trying to cancel — and a user who ticked "Always send
  // Agent Briefs here" gets no modal to catch it.
  if (days.kind === "dismissed") return undefined;
  return days.value.length === 0 ? { resourceRef } : { resourceRef, idleDays: Number(days.value) };
}

export async function askPreflight(
  deps: BriefPromptDeps,
  refPrefill: { ref: string } | undefined,
): Promise<{ ref: string; namespace: string; folder: string | undefined } | undefined> {
  const ref = await askRequired(
    deps,
    "Ref to pre-flight (branch, tag or commit)",
    refPrefill === undefined ? {} : { value: refPrefill.ref },
  );
  if (ref === undefined) return undefined;
  const editor = deps.activeEditor();
  const folder = memoryFolder(editor?.document.fileName, deps.roots());
  // Remembered first, then the setting. Never derived: a wrong namespace does
  // not error, it answers confidently about the wrong thing.
  const prefill = deps.namespaces.recall(folder) ?? deps.defaultNamespace();
  // Required, so an empty answer cancels rather than sending a guess — the
  // same outcome as Escape, which is why this one uses askRequired.
  const namespace = await askRequired(deps, "Namespace to pre-flight against", { value: prefill });
  if (namespace === undefined) return undefined;
  return { ref, namespace, folder };
}
