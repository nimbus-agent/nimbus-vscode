// What the pre-flight preview says each brief sends.

import type { EgressMeta } from "../../egress/preflight.js";
import { type BriefId, briefSpec } from "../catalog.js";
import { type EditorTarget, toOneBased } from "../params.js";

// What the manifest says about a brief's file. The extension sends a path; what
// the Gateway does after is the egress ledger's business, not a claim this
// surface is entitled to make. See the design doc's "Egress" section.
export const BRIEF_FILE_NOTE = "the extension sends this path, not the file's contents";

export function meta(id: BriefId, target: EditorTarget | undefined): EgressMeta {
  const spec = briefSpec(id);
  const action = `${spec.label} (agents.${id})`;
  if (target === undefined) return { action, files: [], omissions: [] };
  // Same conversion the RPC parameter gets. A modal that named a different line
  // from the one the brief answers about would be worse than no modal.
  const name =
    spec.context === "fileAndLine" ? `${target.ref}:${toOneBased(target.line)}` : target.ref;
  return { action, files: [{ name, note: BRIEF_FILE_NOTE }], omissions: [] };
}

// `service` briefs send no file, so the manifest names what is sent in `inputs`
// rather than `files`: the path-redaction footer then claims nothing about files.
export function serviceMeta(id: BriefId, service: string | undefined): EgressMeta {
  return {
    action: `${briefSpec(id).label} (agents.${id})`,
    files: [],
    inputs: [`service: ${service ?? "all"}`],
    omissions: [],
  };
}

// A `term` brief sends no file either; an absent term is the whole glossary.
export function termMeta(term: string | undefined): EgressMeta {
  return {
    action: `${briefSpec("glossary").label} (agents.glossary)`,
    files: [],
    inputs: [`term: ${term ?? "(whole glossary)"}`],
    omissions: [],
  };
}

// `prompted` briefs carry a ref the user typed rather than an editor path, so
// the manifest names that ref. BRIEF_FILE_NOTE still applies: the extension
// sends a path, and what the Gateway does after is the ledger's business.
export function promptedMeta(id: BriefId, ref: string): EgressMeta {
  return {
    action: `${briefSpec(id).label} (agents.${id})`,
    files: [{ name: ref, note: BRIEF_FILE_NOTE }],
    omissions: [],
  };
}
