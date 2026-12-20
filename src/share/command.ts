// Pure: the `nimbus share create` line the editor types for the user. It is
// built only from ids that need no quoting in bash, zsh, PowerShell or cmd. No
// `vscode`.

export type ShareWhere = { type: "file" } | { type: "http" } | { type: "peer"; peerId: string };
export type ShareExpiry = "1d" | "7d" | "30d" | undefined;

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const PEER_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function isQuotableSessionId(id: string): boolean {
  return SESSION_ID.test(id);
}

export function validatePeerId(v: string): string | undefined {
  return PEER_ID.test(v)
    ? undefined
    : "A peer id: letters, digits, dots, dashes and underscores, starting with a letter or digit.";
}

/** The file name's part from the session id: no character a file name cannot hold. */
export function outSlug(sessionId: string): string {
  const slug = sessionId.slice(0, 8).replace(/[^A-Za-z0-9._-]/g, "-");
  return /[A-Za-z0-9]/.test(slug) ? slug : "share";
}

export function shareCommand(o: {
  sessionId: string;
  kind: "transcript" | "recipe";
  where: ShareWhere;
  expires: ShareExpiry;
}): string | undefined {
  if (!isQuotableSessionId(o.sessionId)) return undefined;
  const parts = ["nimbus share create", o.sessionId];
  if (o.kind === "recipe") parts.push("--as-recipe");
  switch (o.where.type) {
    case "file":
      parts.push(
        "--out",
        `./nimbus-share-${outSlug(o.sessionId)}.${o.kind === "recipe" ? "yaml" : "json"}`,
      );
      break;
    case "http":
      parts.push("--http");
      break;
    case "peer":
      if (validatePeerId(o.where.peerId) !== undefined) return undefined;
      parts.push("--to-peer", o.where.peerId);
      break;
  }
  if (o.expires !== undefined) parts.push("--expires", o.expires);
  return parts.join(" ");
}
