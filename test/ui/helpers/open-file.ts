import { posix } from "node:path";

import { EditorView, VSBrowser, Workbench } from "vscode-extension-tester";

// The folder ExTester opens at launch (run-ui-tests.mjs's `resources`).
const WORKSPACE = "test/ui/fixture-workspace";

// Opens a fixture file in the editor and waits until its tab is the active one.
//
// Not `VSBrowser.openResources`: that hands the path to the running VS Code
// through its command line ("reuse window"), and on headless Linux under Xvfb
// the hand-off never reaches the chromedriver-launched instance
// (redhat-developer/vscode-extension-tester#506), so every spec that opened a
// file failed there. Quick Open is the workbench's own UI and behaves the same
// with or without a display server.
export async function openFixtureFile(repoPath: string): Promise<void> {
  const inWorkspace = posix.relative(WORKSPACE, repoPath);
  if (inWorkspace.startsWith("..")) {
    throw new Error(`${repoPath} is not inside ${WORKSPACE}`);
  }
  const name = posix.basename(inWorkspace);
  // Quick Open redraws its list as results arrive, so a click can land on a row
  // that is being replaced and open nothing. One retry of the whole open
  // absorbs that without hiding a file that is really missing.
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await quickOpen(inWorkspace, name);
      return;
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError;
}

async function quickOpen(inWorkspace: string, name: string): Promise<void> {
  const driver = VSBrowser.instance.driver;
  const prompt = await new Workbench().openCommandPrompt();
  // The palette opens with ">"; replacing the whole text switches it to files.
  await prompt.setText(inWorkspace);
  // File search runs after the text settles, and its first paint can still be
  // the recently-opened list: poll for the exact file before choosing it.
  try {
    await driver.wait(
      async () => {
        for (const pick of await prompt.getQuickPicks()) {
          if ((await pick.getLabel()) === name) {
            await pick.select();
            return true;
          }
        }
        return false;
      },
      15000,
      `Quick Open never offered ${inWorkspace}`,
    );
  } catch (e) {
    await prompt.cancel().catch(() => undefined);
    throw e;
  }

  await driver.wait(
    async () => {
      try {
        return (await (await new EditorView().getActiveTab())?.getTitle()) === name;
      } catch {
        return false;
      }
    },
    5000,
    `${name} never became the active editor`,
  );
}
