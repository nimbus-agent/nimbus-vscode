// A pre-flight gate that records what it was asked and answers as told.

import type { EgressGate, GateDecision } from "../../../src/egress/gate.js";
import type { EgressMeta, EgressPayload } from "../../../src/egress/preflight.js";

export function fakeGate(decision: GateDecision): EgressGate & { recorded: EgressPayload[] } {
  const recorded: EgressPayload[] = [];
  const build = (kind: EgressPayload["kind"], prompt: string, meta: EgressMeta): EgressPayload => ({
    kind,
    prompt,
    roots: [],
    ...meta,
  });
  return {
    recorded,
    check: async (kind, prompt, meta) => {
      recorded.push(build(kind, prompt, meta));
      return decision;
    },
    record: (kind, prompt, meta) => {
      recorded.push(build(kind, prompt, meta));
    },
    lastPayload: () => recorded.at(-1),
  };
}

export const META: EgressMeta = { action: "Review Changes", files: [], omissions: [] };
