import { matchWorkdir } from "../iac/match.js";
import { iacRowLabel } from "../iac/render.js";
import { ROW_COMMAND_IDS } from "./protocol.js";
import type { SignalDeps, SignalSection } from "./signals.js";
import { SECTION_TITLES } from "./signals.js";
import type { ContextSnapshot } from "./snapshot.js";

/**
 * Infrastructure drift for a Terraform file whose directory is an approved
 * workdir. Every outcome without a row renders nothing at all: a section that
 * only ever said "unsupported" or "no match" would be noise on each such file.
 * A disconnected or unwired read is `transient`, so it is not cached as an answer.
 */
export async function iacSection(
  snapshot: ContextSnapshot,
  deps: SignalDeps,
): Promise<SignalSection> {
  const base = {
    id: "iac" as const,
    title: SECTION_TITLES.iac,
    rows: [],
    suppressWhenEmpty: true as const,
  };
  const iac = deps.iac;
  if (iac === undefined) return { ...base, transient: true };
  if (snapshot.fileDir === undefined) return base;
  const read = await iac.cache.get();
  if (read.kind === "disconnected") return { ...base, transient: true };
  if (read.kind !== "ok") return base;
  const dir = await iac.realDir(snapshot.fileDir);
  if (dir === undefined) return base;
  const hit = matchWorkdir(dir, read.findings, iac.platform);
  if (hit === undefined) return base;
  return {
    ...base,
    rows: [
      {
        label: iacRowLabel(hit.finding, hit.exact, deps.now()),
        iconId: "cloud",
        action: { kind: "command", id: ROW_COMMAND_IDS.showIacDrift },
      },
    ],
  };
}
