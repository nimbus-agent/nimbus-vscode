import { beforeEach, describe, expect, test } from "vitest";

import type { FlagHover } from "../../src/flags/flag-hover.js";
import { registerFlagsHover } from "../../src/flags/real-flags-hover.js";
import { Hover, languages, MarkdownString } from "./vscode-stub.js";

const document = {
  uri: { fsPath: "/repo/src/pay.ts", toString: () => "file:///repo/src/pay.ts" },
  lineAt: (line: number) => ({ text: `line ${line}: flags.isOn("new-pay")` }),
};
const token = { isCancellationRequested: false };

function drive(provide: FlagHover["provide"]) {
  registerFlagsHover({ hover: { provide } });
  const provider = languages.lastHoverProvider;
  if (provider === undefined) throw new Error("no hover provider was registered");
  return () => provider.provideHover(document as never, { line: 4, character: 9 } as never, token);
}

describe("registerFlagsHover", () => {
  beforeEach(() => {
    languages.lastHoverProvider = undefined;
    languages.lastHoverSelector = undefined;
  });

  test("asks about the hovered line and column of a file on disk", async () => {
    const asked: unknown[] = [];
    await drive(async (req) => {
      asked.push(req);
      return undefined;
    })();
    expect(languages.lastHoverSelector).toEqual({ scheme: "file" });
    expect(asked).toEqual([
      {
        absPath: "/repo/src/pay.ts",
        lineText: 'line 4: flags.isOn("new-pay")',
        character: 9,
        docKey: "file:///repo/src/pay.ts",
        token,
      },
    ]);
  });

  test("a flag's text is never trusted and renders no HTML", async () => {
    const hover = (await drive(async () => "[x](command:nimbus.evil)")()) as Hover;
    expect(hover).toBeInstanceOf(Hover);
    const content = hover.contents as MarkdownString;
    expect(content).toBeInstanceOf(MarkdownString);
    expect(content.value).toBe("[x](command:nimbus.evil)");
    expect(content.isTrusted).toBe(false);
    expect(content.supportHtml).toBe(false);
  });

  test("no flag under the cursor, no hover", async () => {
    expect(await drive(async () => undefined)()).toBeUndefined();
  });
});
