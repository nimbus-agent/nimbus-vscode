import { Workbench } from "vscode-extension-tester";

// Best-effort: the common case is that there is nothing to clear, and then the
// page object throws. A toast left on screen hides what is under it (the lower
// right corner, where the Ask panel's Send button is) and can be mistaken for
// the next case's own.
export async function clearNotifications(): Promise<void> {
  try {
    await (await new Workbench().openNotificationsCenter()).clearAllNotifications();
  } catch {
    // nothing to clear.
  }
}
