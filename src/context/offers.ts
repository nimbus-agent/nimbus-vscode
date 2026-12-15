import { BRIEF_CATALOG, type BriefId, type BriefSpec } from "../briefs/catalog.js";
import { isGlossaryTerm } from "../briefs/params.js";
import { isValidRef } from "./protocol.js";
import type { ContextSnapshot } from "./snapshot.js";

// Which briefs the panel can offer for the context it currently has, derived
// from the catalog rather than a hand-kept list: a brief added to BRIEF_CATALOG
// is offered here for free, and can never be labelled differently than it is in
// the sidebar or the editor menu.

export interface Offer {
  readonly briefId: BriefId;
  readonly label: string;
  readonly iconId: string;
  readonly command: string;
  /**
   * What the command is run with, the same wire format a panel row uses:
   * `[EditorTarget]` for the briefs that take one, `[{ ref }]` for Safe to
   * deploy? on a named branch. Absent when the command runs bare.
   */
  readonly args?: readonly unknown[];
}

function offerFor(spec: BriefSpec, snapshot: ContextSnapshot): Offer | undefined {
  const base = { briefId: spec.id, label: spec.label, iconId: spec.iconId, command: spec.command };
  switch (spec.context) {
    case "fileAndLine":
    case "file": {
      // Both take the same EditorTarget; a file-only brief simply ignores the
      // line. Offering either without a path would hand the command nothing it
      // could not already work out from the active editor itself.
      if (snapshot.path === undefined || snapshot.line === undefined) return undefined;
      return { ...base, args: [{ ref: snapshot.path, line: snapshot.line }] };
    }
    case "repoFile":
      // Bare: the command works the repo-relative path out itself, and a
      // workspace-relative one from here would be the wrong path to send.
      return snapshot.path === undefined ? undefined : base;
    case "service":
    // Bare: the services come from the catalog, which resolves after the
    // panel's offers do, so no service can be pre-filled in time. The command
    // shows its own picker.
    case "none":
      return base;
    case "term": {
      // The snapshot's selection is clamped, trimmed text; it pre-fills only
      // when it is a term the Gateway accepts, else the command asks itself.
      const term = snapshot.selection?.trim();
      return term !== undefined && isGlossaryTerm(term) ? { ...base, args: [{ term }] } : base;
    }
    case "prompted": {
      // Prompted briefs ask for a resource ref or a ref plus namespace, neither
      // of which is an editor path. Safe to deploy? is the exception: its ref
      // is a branch, and the current one is the likeliest answer, so the
      // prompt starts with it — still shown, editable and confirmed. A name
      // the boundary would refuse (a detached HEAD has none) leaves the
      // button bare rather than broken.
      const branch = snapshot.git?.branch;
      if (spec.id === "preflight" && isValidRef(branch))
        return { ...base, args: [{ ref: branch }] };
      return base;
    }
    // The panel is about the code you are reading; an on-call brief offered on
    // every file would be noise, and it needs an incident, a service or an
    // identity, none of which a file supplies.
    case "incident":
      return undefined;
    // Your standup and contribution record are about you, resolved by the
    // Gateway, and a service scope needs a team arm and a window: none of them
    // is supplied by the file being read, and the panel cannot ask.
    case "self":
    case "serviceScope":
      return undefined;
    default: {
      // A new BriefContext member fails the build here rather than silently
      // dropping that brief out of the panel: this repo has no
      // noImplicitReturns, and the return type already admits undefined, so
      // without this the omission would compile clean.
      const exhaustive: never = spec.context;
      return exhaustive;
    }
  }
}

export function offersFor(snapshot: ContextSnapshot): Offer[] {
  const offers: Offer[] = [];
  for (const spec of BRIEF_CATALOG) {
    const offer = offerFor(spec, snapshot);
    if (offer !== undefined) offers.push(offer);
  }
  return offers;
}
