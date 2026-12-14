import * as vscode from "vscode";

import type { FlagHover } from "./flag-hover.js";

// Thin vscode-API glue, like briefs/real-hover.ts; the logic is in flag-hover.ts.
const SELECTOR: vscode.DocumentSelector = { scheme: "file" };

export function registerFlagsHover(opts: { hover: FlagHover }): { dispose(): void } {
  return vscode.languages.registerHoverProvider(SELECTOR, {
    provideHover: async (document, position, token) => {
      const md = await opts.hover.provide({
        absPath: document.uri.fsPath,
        lineText: document.lineAt(position.line).text,
        character: position.character,
        docKey: document.uri.toString(),
        token,
      });
      if (md === undefined) return undefined;
      // Flag titles come from the provider: never trusted, so no command link.
      const content = new vscode.MarkdownString(md);
      content.isTrusted = false;
      content.supportHtml = false;
      return new vscode.Hover(content);
    },
  });
}
