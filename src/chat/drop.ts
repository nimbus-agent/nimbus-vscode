// Pure helpers for files dragged onto the Ask composer. No node or vscode
// imports: parseDroppedUris runs in the browser webview bundle.

export const DROP_MAX = 20;
export const DROP_URI_MAX = 2048;

export type DropSkip =
  | "not-file"
  | "remote"
  | "outside"
  | "folder"
  | "unreadable"
  | "secret"
  | "no-folder";

export function parseDroppedUris(uriList: string): string[] {
  const out: string[] = [];
  for (const raw of uriList.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    if (!/^file:/i.test(line)) continue;
    out.push(line);
    if (out.length >= DROP_MAX) break;
  }
  return out;
}

function lexicallyWithin(path: string, root: string): boolean {
  const p = path.replaceAll("\\", "/");
  const rSlashed = root.replaceAll("\\", "/");
  let rEnd = rSlashed.length;
  while (rEnd > 0 && rSlashed[rEnd - 1] === "/") rEnd -= 1;
  const r = rSlashed.slice(0, rEnd);
  const ci = /^[A-Za-z]:/.test(r);
  const pp = ci ? p.toLowerCase() : p;
  const rr = ci ? r.toLowerCase() : r;
  if (!pp.startsWith(`${rr}/`)) return false;
  return !pp
    .slice(rr.length + 1)
    .split("/")
    .includes("..");
}

export function checkDropUri(
  uri: { scheme: string; authority: string; fsPath: string },
  root: string | undefined,
): { ok: true } | { ok: false; reason: DropSkip } {
  if (uri.scheme !== "file") return { ok: false, reason: "not-file" };
  if (uri.authority !== "") return { ok: false, reason: "remote" };
  if (root === undefined) return { ok: false, reason: "no-folder" };
  if (!lexicallyWithin(uri.fsPath, root)) return { ok: false, reason: "outside" };
  return { ok: true };
}

const SKIP_LABEL: Record<DropSkip, string> = {
  "not-file": "not a file",
  remote: "remote",
  outside: "outside the workspace",
  folder: "folder",
  unreadable: "unreadable",
  secret: "possible secret",
  "no-folder": "no folder open",
};

export function describeSkips(skips: readonly DropSkip[]): string | undefined {
  if (skips.length === 0) return undefined;
  const counts = new Map<DropSkip, number>();
  for (const s of skips) counts.set(s, (counts.get(s) ?? 0) + 1);
  const parts = [...counts].map(([k, n]) => `${n} ${SKIP_LABEL[k]}`);
  const n = skips.length;
  const head = n === 1 ? "1 dropped item was" : `${n} dropped items were`;
  return `Nimbus: ${head} not attached (${parts.join(", ")}).`;
}
