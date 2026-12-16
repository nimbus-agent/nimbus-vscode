/**
 * The agent-kit check: does this workspace's `.vscode/mcp.json` carry the
 * Nimbus MCP entry that `nimbus agent install vscode --scope project` writes?
 * Pure: the file's text goes in, a state comes out. Nothing here reads a file.
 */

export const AGENT_KIT_COMMAND = "nimbus agent install vscode --scope project";

export type AgentKitState = "absent" | "drifted" | "ok" | "unreadable";

const EXPECTED_ARGS = ["mcp-server", "--stdio", "--agent", "vscode"];

function scanStringEnd(text: string, start: number): number {
  let j = start + 1;
  while (j < text.length && text.charAt(j) !== '"') {
    j += text.charAt(j) === "\\" ? 2 : 1;
  }
  return j;
}

function skipLineComment(text: string, start: number): number {
  let i = start;
  while (i < text.length && text.charAt(i) !== "\n") i++;
  return i;
}

function stripTrailingComma(out: string): string {
  const trimmed = out.trimEnd();
  return trimmed.endsWith(",") ? trimmed.slice(0, -1) + out.slice(trimmed.length) : out;
}

/**
 * Strip `//` and `/* *\/` comments (outside strings) and trailing commas before
 * `}` or `]`, which VS Code's `mcp.json` allows. String contents are untouched.
 */
export function stripJsonc(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text.charAt(i);
    const next = text.charAt(i + 1);
    if (ch === '"') {
      const end = scanStringEnd(text, i);
      out += text.slice(i, end + 1);
      i = end + 1;
    } else if (ch === "/" && next === "/") {
      i = skipLineComment(text, i);
    } else if (ch === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end === -1 ? text.length : end + 2;
    } else if (ch === "}" || ch === "]") {
      out = stripTrailingComma(out) + ch;
      i++;
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNimbusCommand(command: unknown): boolean {
  if (typeof command !== "string") return false;
  const base = command.split(/[\\/]/).pop()?.toLowerCase();
  return base === "nimbus" || base === "nimbus.exe";
}

export function agentKitState(text: string | undefined): AgentKitState {
  // An empty file is a freshly created mcp.json: no entry yet.
  if (text === undefined || text.trim() === "") return "absent";
  let root: unknown;
  try {
    root = JSON.parse(stripJsonc(text));
  } catch {
    return "unreadable";
  }
  if (!isRecord(root)) return "unreadable";
  const servers = root.servers;
  if (servers === undefined) return "absent";
  if (!isRecord(servers)) return "unreadable";
  if (!("nimbus" in servers)) return "absent";
  const nimbus = servers.nimbus;
  if (!isRecord(nimbus)) return "drifted";
  const args = nimbus.args;
  const argsOk =
    Array.isArray(args) &&
    args.length === EXPECTED_ARGS.length &&
    args.every((a, k) => a === EXPECTED_ARGS[k]);
  const typeOk = nimbus.type === undefined || nimbus.type === "stdio";
  return isNimbusCommand(nimbus.command) && argsOk && typeOk ? "ok" : "drifted";
}

export function agentKitMessage(
  state: AgentKitState,
  opts: { folderName?: string; restricted: boolean },
): string {
  let msg: string;
  switch (state) {
    case "absent":
      msg = `Nimbus isn't set up for this workspace's agents (Copilot and others reach it through .vscode/mcp.json). "${AGENT_KIT_COMMAND}" adds it, and shows every change before writing.`;
      break;
    case "drifted":
      msg = `This workspace's Nimbus entry in .vscode/mcp.json differs from what "${AGENT_KIT_COMMAND}" writes. Re-running it shows the difference before changing anything.`;
      break;
    case "ok":
      msg = `Nimbus is set up for this workspace's agents. "nimbus agent status" checks the steering rules too.`;
      break;
    case "unreadable":
      msg = ".vscode/mcp.json couldn't be parsed, so Nimbus can't tell whether its entry is there.";
      break;
  }
  if (opts.folderName !== undefined) msg += ` (checked: ${opts.folderName})`;
  if (opts.restricted && (state === "absent" || state === "drifted")) {
    msg += " Setting it up is off in Restricted Mode.";
  }
  return msg;
}
