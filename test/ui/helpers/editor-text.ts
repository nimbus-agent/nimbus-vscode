import { TextEditor, VSBrowser } from "vscode-extension-tester";

// A command that opens a document resolves when it was dispatched, not when the
// document has rendered, so a single read can catch the previous tab or none.
// Poll until every expected string is there. On a timeout, return what was last
// read, so the caller's own assertion says what the editor held instead.
export async function waitForEditorText(...expected: string[]): Promise<string> {
  let last = "";
  try {
    await VSBrowser.instance.driver.wait(async () => {
      try {
        last = await new TextEditor().getText();
      } catch {
        return false; // no text editor is active yet.
      }
      return expected.every((s) => last.includes(s));
    }, 10_000);
  } catch {
    // Timed out: the caller's assertion reports `last`.
  }
  return last;
}
