import type { MementoLike } from "../vscode-shim.js";

// The surfaces where the EXTENSION chooses what is sent, and therefore prompts:
// the two context-assembling ones, the built-in briefs, whose parameters the
// extension derives from the editor rather than from something the user typed,
// a workflow run, where the user picks a name and the Gateway expands saved
// steps into model prompts, and a diagnostic action, whose code snippet the
// extension assembles from around the squiggle rather than from a keystroke,
// and a review action, whose thread and code excerpt the extension assembles
// (the thread itself is third-party text). The other three never prompt, so
// they have nothing to suppress.
export type SkippableKind =
  | "quickAsk"
  | "scm"
  | "brief"
  | "workflow"
  | "diagnostic"
  | "review"
  | "prDescription";

// Workspace-scoped by construction (the caller passes ctx.workspaceState), so
// trusting your own repo does not carry into a client repo opened next week.
const KEYS: Record<SkippableKind, string> = {
  quickAsk: "nimbus.preflight.skip.quickAsk",
  scm: "nimbus.preflight.skip.scm",
  brief: "nimbus.preflight.skip.brief",
  workflow: "nimbus.preflight.skip.workflow",
  diagnostic: "nimbus.preflight.skip.diagnostic",
  review: "nimbus.preflight.skip.review",
  prDescription: "nimbus.preflight.skip.prDescription",
};

export interface PreflightSkipStore {
  isSkipped(kind: SkippableKind): boolean;
  setSkipped(kind: SkippableKind): Promise<void>;
  clearAll(): Promise<void>;
}

export function createPreflightSkipStore(memento: MementoLike): PreflightSkipStore {
  return {
    // Stored state is external data: only an exact `true` suppresses the gate,
    // so a corrupted or hand-edited value fails closed.
    isSkipped: (kind) => memento.get<unknown>(KEYS[kind]) === true,
    setSkipped: async (kind) => {
      await memento.update(KEYS[kind], true);
    },
    // One key per kind, none of which depends on another being cleared first,
    // so the updates go out together.
    clearAll: async () => {
      await Promise.all(Object.values(KEYS).map((key) => memento.update(key, undefined)));
    },
  };
}
