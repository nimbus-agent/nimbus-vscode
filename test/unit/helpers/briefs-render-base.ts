// The fields every brief result carries.

import type { WhyBrief } from "@nimbus-dev/client";

// Typed rather than `as const`: AgentBriefBase.gaps is a mutable GapNote[], and
// a readonly [] from `as const` is not assignable to it.
export const BASE: {
  agentVersion: 1;
  generatedAt: number;
  latencyMs: number;
  gaps: WhyBrief["gaps"];
} = { agentVersion: 1, generatedAt: 0, latencyMs: 12, gaps: [] };
