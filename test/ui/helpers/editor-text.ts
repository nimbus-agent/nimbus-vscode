import { TextEditor, VSBrowser, WebView } from "vscode-extension-tester";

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

/** The same poll over a report, which opens as VS Code's rendered Markdown preview. */
export async function waitForPreviewText(...expected: string[]): Promise<string> {
  let last = "";
  try {
    await VSBrowser.instance.driver.wait(async () => {
      const view = new WebView();
      try {
        await view.switchToFrame();
        last = await (await view.findWebElement({ css: "body" })).getText();
      } catch {
        return false; // no preview is on screen yet.
      } finally {
        await view.switchBack();
      }
      return expected.every((s) => last.includes(s));
    }, 20_000);
  } catch {
    // Timed out: the caller's assertion reports `last`.
  }
  return last;
}
