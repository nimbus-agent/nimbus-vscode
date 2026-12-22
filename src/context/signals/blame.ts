// History: who last changed the cursor line.

import { whyParams } from "../../briefs/params.js";
import { peekFields } from "../../briefs/peek.js";
import { errMsg } from "../../logging.js";
import { urlAction } from "../row-actions.js";
import type { ContextSnapshot } from "../snapshot.js";
import {
  NEEDS_GATEWAY,
  SECTION_TITLES,
  type SignalDeps,
  type SignalRow,
  type SignalSection,
} from "./shapes.js";

// Blame for the cursor line. This call reaches no model — it is a synchronous
// git-and-index lookup — which is why it is safe on every cursor rest and why
// it is the documented exemption from the egress gate.
export async function blameSection(
  snapshot: ContextSnapshot,
  deps: SignalDeps,
): Promise<SignalSection> {
  const base = { id: "blame" as const, title: SECTION_TITLES.blame };
  if (snapshot.path === undefined || snapshot.line === undefined) {
    return { ...base, rows: [], empty: "No file open." };
  }
  const client = deps.client();
  // transient: "no Gateway" is a fact about right now, not about this line.
  // The controller normally short-circuits a Gateway-backed signal while
  // disconnected, so this branch is the race — the socket dropping between
  // that check and this call — and caching it would pin the placeholder to
  // this key.
  if (client === undefined) return { ...base, rows: [], empty: NEEDS_GATEWAY, transient: true };
  try {
    // Through whyParams — NOT the raw snapshot line. snapshot.line is
    // zero-based (VS Code's convention) and this parameter is one-based,
    // verified against a live Gateway; see toOneBased in ../briefs/params.ts.
    // Passing the snapshot value straight through describes the line ABOVE the
    // cursor, and would put this section at odds with both the hover and the
    // panel's own offers.
    const peek = await client.agentsWhyPeek(whyParams({ ref: snapshot.path, line: snapshot.line }));
    const fields = peekFields(peek, deps.now());
    if (fields === undefined) {
      return {
        ...base,
        rows: [],
        empty: "No history for this line yet — has `nimbus init` indexed this repo?",
      };
    }
    const head = [fields.author, fields.relativeTime, fields.shortSha].filter(
      (part): part is string => part !== undefined,
    );
    const rows: SignalRow[] = [];
    if (head.length > 0) rows.push({ label: head.join(" · "), iconId: "person" });
    if (fields.commitSubject !== undefined) {
      rows.push({ label: fields.commitSubject, iconId: "git-commit" });
    }
    // Text, never anchors: the link stays on the host as the row's action, and
    // the webview only ever holds the row's key (see row-actions.ts). A link
    // that is not http(s) leaves the row plain.
    const linked = (field: { label: string; url?: string }, iconId: string): SignalRow => {
      const action = urlAction(field.url);
      return { label: field.label, iconId, ...(action === undefined ? {} : { action }) };
    };
    if (fields.pr !== undefined) rows.push(linked(fields.pr, "git-pull-request"));
    if (fields.ticket !== undefined) rows.push(linked(fields.ticket, "tag"));
    return { ...base, rows };
  } catch (e: unknown) {
    // transient: a dropped RPC is worth retrying on the next visit to this
    // line, not pinning into the cache as if it were a real answer.
    return {
      ...base,
      rows: [{ label: `Blame unavailable: ${errMsg(e)}`, iconId: "error" }],
      transient: true,
    };
  }
}
