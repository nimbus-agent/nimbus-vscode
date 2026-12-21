import type { MemoryListResult, StoredMemory } from "@nimbus-dev/client";
import { redactAddresses } from "../email-shaped.js";
import { fenceFor, inlineCode, plainLine, stripLineControls } from "../markdown-text.js";
import { formatTabTime } from "../sidebar/relative-time.js";

// Pure: what Nimbus remembers, as a read-only tab. A summary is model-written
// text about the user's own conversations: shown so the user can see what is
// kept, fenced, with every address replaced. No `vscode`.

const SUMMARY_MAX = 2_000;
const MEMORY_ID = /^mem_[0-9a-f]{16}$/;

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function status(r: MemoryListResult): string[] {
  const lines = [
    `- **Episodic memory:** ${r.enabled ? "on" : "off"}`,
    `- **Kept for:** ${plural(r.retentionDays, "day", "days")}`,
    `- **Waiting to be summarised:** ${plural(r.pendingTurns, "turn", "turns")}`,
    `- **Remembered:** ${plural(r.total, "memory", "memories")}`,
  ];
  if (!r.enabled) {
    lines.push(
      "",
      "Episodic memory is off, so new conversations are not summarised. It is turned on with `[memory] episodic = true` in the Gateway's `nimbus.toml`.",
    );
  }
  return lines;
}

function memoryBlock(m: StoredMemory, now: number): string[] {
  const id = MEMORY_ID.test(m.id) ? inlineCode(m.id) : "id not shown";
  const summary = stripLineControls(redactAddresses(m.summary), SUMMARY_MAX);
  const fence = fenceFor(summary);
  const started = formatTabTime(now, m.startedAt);
  const ended = formatTabTime(now, m.endedAt);
  const span = started === ended ? ended : `${started} to ${ended}`;
  return [
    `### ${ended}`,
    "",
    `- ${span} · ${plural(m.turnCount, "turn", "turns")} · ${m.embedded ? "can be recalled" : "cannot be recalled (no embedding)"}`,
    `- Session ${inlineCode(plainLine(redactAddresses(m.sessionId), 200))} · ${id}`,
    "",
    fence,
    summary,
    fence,
  ];
}

export function renderMemory(r: MemoryListResult, now: number): string {
  const out: string[] = [...status(r), ""];
  const memories = [...r.memories].sort((a, b) => b.endedAt - a.endedAt);
  const hidden = r.total - memories.length;
  if (memories.length === 0 && hidden <= 0) {
    out.push("Nothing is remembered.", "");
  } else {
    if (memories.length > 0) out.push("## Memories", "");
    for (const m of memories) out.push(...memoryBlock(m, now), "");
    if (hidden > 0) {
      out.push(
        `${hidden} more not shown. Run \`nimbus memory list\` at the terminal to see every memory.`,
        "",
      );
    }
  }
  out.push(
    "## At the terminal",
    "",
    "Forgetting stays at the terminal. Copy a line to run it there, with a memory's id from above:",
    "",
    "```",
    "nimbus memory forget <id>",
    "nimbus memory forget --all",
    "```",
  );
  return `${out.join("\n")}\n`;
}
