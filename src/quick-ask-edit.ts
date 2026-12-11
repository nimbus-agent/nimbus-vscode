// Quick Ask replies as a diff: reading a reply's code, the lines a diff
// replaces, and what to do with a reply. Pure — no `vscode`, no I/O; the
// nimbus.quickAsk handler in extension.ts executes what this decides.

/**
 * The reply's first fenced code block and the prose around it.
 *
 * Line-anchored, unlike `extractCode` (which falls back to the whole reply when
 * there is no fence — exactly the case that must not become a diff): the opener
 * is a line starting with three or more backticks, and only a line of at least
 * as many backticks closes it, so a shorter fence inside the code does not.
 * Line endings are normalised to LF, and trailing newlines are dropped from the
 * code — the target a diff replaces excludes the line terminator, so a trailing
 * newline here would add a blank line to the diff. undefined when there is no
 * block or it never closes.
 */
export function splitFirstFence(reply: string): { code: string; prose: string } | undefined {
  const lines = reply.replaceAll(/\r\n?/g, "\n").split("\n");
  const open = lines.findIndex((l) => /^\s*`{3,}/.test(l));
  if (open === -1) return undefined;
  const run = /`{3,}/.exec(lines[open] ?? "")?.[0].length ?? 3;
  for (let i = open + 1; i < lines.length; i++) {
    const t = (lines[i] ?? "").trim();
    if (t.length >= run && /^`+$/.test(t)) {
      let last = i;
      while (last > open + 1 && (lines[last - 1] ?? "") === "") last--;
      return {
        code: lines.slice(open + 1, last).join("\n"),
        prose: [...lines.slice(0, open), ...lines.slice(i + 1)].join("\n").trim(),
      };
    }
  }
  return undefined;
}
