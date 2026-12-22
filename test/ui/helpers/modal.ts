import { InputBox, ModalDialog, VSBrowser } from "vscode-extension-tester";

// ModalDialog's getters do a single findElement with no built-in wait, so
// asking for one the instant executeCommand() resolves is a race: the gate's
// showWarningMessage call still has to cross the extension host and render.
// Poll via the page object's own API (getMessage) rather than a raw selector,
// so this cannot pass on a dialog that never appears — it only absorbs the
// render delay of one that does.
//
// Shared by every spec that drives the pre-flight gate — briefs-gated,
// briefs-no-send and context-panel — so the polling behaviour cannot drift
// between copies.
export async function waitForModal(): Promise<ModalDialog> {
  let dialog: ModalDialog | undefined;
  await VSBrowser.instance.driver.wait(
    async () => {
      const candidate = new ModalDialog();
      try {
        await candidate.getMessage();
      } catch {
        return false;
      }
      dialog = candidate;
      return true;
    },
    10000,
    "no pre-flight modal appeared",
  );
  if (dialog === undefined) throw new Error("no pre-flight modal appeared");
  return dialog;
}

// For an afterEach: dismiss whatever input box or modal a failed case left open,
// so the next case (or this one's retry) does not inherit it. Best-effort, and
// `new InputBox()` rather than InputBox.create(), whose built-in 5s wait every
// clean case would pay for.
export async function dismissPrompts(): Promise<void> {
  try {
    await new InputBox().cancel();
  } catch {
    // no input box open — the common case.
  }
  try {
    const dialog = new ModalDialog();
    await dialog.getMessage();
    await dialog.pushButton("Cancel");
  } catch {
    // no modal open — the common case.
  }
}
