import { EditorView, VSBrowser, Workbench } from "vscode-extension-tester";

// Stay in the ChromeDriver window. A second VS Code CLI process can report
// success under Xvfb without opening a tab in the window under test.
export async function openFixtureFile(): Promise<void> {
  const input = await new Workbench().openCommandPrompt();
  await input.setText("src/session.ts");
  const { driver } = VSBrowser.instance;
  await driver.wait(
    async () => {
      const [first] = await input.getQuickPicks();
      return (await first?.getLabel()) === "session.ts";
    },
    10000,
    "Quick Open did not find src/session.ts in the fixture workspace",
  );
  await input.confirm();
  await driver.wait(
    async () => {
      const active = await new EditorView().getActiveTab();
      return (await active?.getTitle()) === "session.ts";
    },
    10000,
    "session.ts did not become the active editor",
  );
}
