import type { WebView, WebviewView } from "vscode-extension-tester";

// The text under a webview's #root, for use inside a driver.wait() predicate.
//
// The outer iframe's #root does not exist until the webview has loaded its script
// and posted "ready". Until then switchToFrame() throws, or does nothing and
// leaves the driver in the main document, where the findWebElement after it
// throws. driver.wait() does not swallow a thrown error from its predicate: it
// rejects the whole wait at once instead of retrying. Catching here, and
// returning "", is what lets the poll absorb that load latency.
//
// switchToFrame() is inside the try (not just findWebElement) for the other
// failure mode: if the outer iframe exists but the inner active-frame never
// renders within switchToFrame()'s own 5s wait, it throws after having already
// switched into the outer frame. That has to reach the same finally too, or a
// later poll is left searching the wrong document.
export async function webviewText(view: WebView | WebviewView): Promise<string> {
  try {
    await view.switchToFrame();
    const root = await view.findWebElement({ css: "#root" });
    return await root.getText();
  } catch {
    return "";
  } finally {
    await view.switchBack();
  }
}
