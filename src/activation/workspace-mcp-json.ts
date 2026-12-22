/**
 * Reads folder 0's `.vscode/mcp.json` for the agent-kit hint, never following a link out.
 */
import { lstat as nodeLstat } from "node:fs/promises";
import { join } from "node:path";

import type { McpJsonRead } from "../agent-kit-commands.js";
import { resolveContained } from "../scm/contain-path.js";
import { readRegularFile } from "../scm/read-regular-file.js";

import { defaultAttachFs } from "./attach-fs.js";

// Far larger than any real mcp.json; past it the file is not what the CLI wrote.
const MCP_JSON_MAX_BYTES = 64 * 1024;

/**
 * `<root>/.vscode/mcp.json`, read only if it really sits inside `root`: a
 * missing file is "missing"; a symlink leading out, a non-regular file, a file
 * over 64 KB or any other failure is "unreadable".
 */
export async function readWorkspaceMcpJson(root: string): Promise<McpJsonRead> {
  const abs = join(root, ".vscode", "mcp.json");
  try {
    await nodeLstat(abs);
  } catch (e) {
    return (e as { code?: unknown }).code === "ENOENT"
      ? { kind: "missing" }
      : { kind: "unreadable" };
  }
  try {
    const { where, target } = await resolveContained(defaultAttachFs.realpath, root, abs);
    if (where !== "ok" || target === undefined) return { kind: "unreadable" };
    const bytes = await readRegularFile(target, MCP_JSON_MAX_BYTES + 1);
    if (!(bytes instanceof Uint8Array) || bytes.length > MCP_JSON_MAX_BYTES) {
      return { kind: "unreadable" };
    }
    return { kind: "text", text: new TextDecoder().decode(bytes) };
  } catch {
    return { kind: "unreadable" };
  }
}
