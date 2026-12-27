import * as vscode from "vscode";

import type { Logger } from "../logging.js";
import { WHY_COMMAND } from "./peek.js";
import type { PeekHover } from "./peek-hover.js";

// Thin vscode-API glue — mirrors real-lm-tools.ts and real-participant.ts. The
// logic (settle, supersede, cancellation) lives in peek-hover.ts, which is pure
// and carries the tests.

// `file` only: an untitled buffer has no path to blame, and a virtual document
// — our own read-only brief tabs included — is not in any repo.
const SELECTOR: vscode.DocumentSelector = { scheme: "file" };

export function registerWhyPeekHover(opts: { hover: PeekHover; log: Logger }): {
  dispose(): void;
} {
  return vscode.languages.registerHoverProvider(SELECTOR, {
    provideHover: async (document, position, token) => {
      // Raw editor coordinates. Relativising the path and the 0→1-based line
      // conversion happen in the deps wired in activation/hovers.ts, so this
      // file holds no logic worth testing.
      const out = await opts.hover.provide({
        target: { ref: document.uri.fsPath, line: position.line },
        docKey: document.uri.toString(),
        token,
      });
      if (out === undefined) return undefined;
      // One MarkdownString has one trust level, so each part is its own.
      const part = (
        value: string,
        isTrusted: false | { readonly enabledCommands: readonly string[] } = false,
      ): vscode.MarkdownString => {
        const md = new vscode.MarkdownString(value);
        md.isTrusted = isTrusted;
        md.supportHtml = false;
        return md;
      };
      const parts = [part(out.facts), part(out.link, { enabledCommands: [WHY_COMMAND] })];
      if (out.service !== undefined) parts.push(part(out.service));
      return new vscode.Hover(parts);
    },
  });
}
