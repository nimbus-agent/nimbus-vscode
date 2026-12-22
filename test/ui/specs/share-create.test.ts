import { expect } from "chai";
import { EditorView, InputBox, ModalDialog, VSBrowser, Workbench } from "vscode-extension-tester";

import { SHARE_SESSION } from "../fake-gateway.js";
import { fake } from "../helpers/gateway.js";
import { waitForModal } from "../helpers/modal.js";

// Share a Session…: the editor starts a share and answers the Gateway's
// consent request for it. The fake sends that request only to the caller, as
// Gateway 12.13.0 does, and its recording is what proves the answer.

async function pick(label: string): Promise<void> {
  const input = await InputBox.create();
  await input.selectQuickPick(label);
}

async function waitForMessage(starts: string): Promise<string> {
  let found = "";
  await VSBrowser.instance.driver.wait(
    async () => {
      try {
        const notifications = await new Workbench().getNotifications();
        const messages = await Promise.all(notifications.map((n) => n.getMessage()));
        found = messages.find((m) => m.startsWith(starts)) ?? "";
      } catch {
        return false;
      }
      return found !== "";
    },
    15000,
    `no notification starting "${starts}" appeared`,
  );
  return found;
}

function answers(): unknown[] {
  return fake()
    .requests()
    .filter((r) => r.method === "share.approvalRespond")
    .map((r) => r.params);
}

/** Through the picks to the consent modal: the fake's session, a transcript, kept in Nimbus. */
async function startShare(): Promise<ModalDialog> {
  await new Workbench().executeCommand("Nimbus: Share a Session…");
  await pick(SHARE_SESSION.title);
  await pick("Transcript");
  await pick("Keep it in Nimbus only");
  await pick("Never");
  return waitForModal();
}

describe("Share a Session…", () => {
  before(async () => {
    await VSBrowser.instance.waitForWorkbench();
  });

  afterEach(async () => {
    try {
      const dialog = new ModalDialog();
      await dialog.getMessage();
      await dialog.pushButton("Cancel");
    } catch {
      // no modal open — the common case.
    }
    try {
      await (await new Workbench().openNotificationsCenter()).clearAllNotifications();
    } catch {
      // nothing to clear.
    }
    fake().reset();
    await new EditorView().closeAllEditors();
  });

  it("asks with its own modal, and Share signs it", async () => {
    const dialog = await startShare();
    expect(await dialog.getMessage()).to.contain("Share this transcript of");
    expect(await dialog.getDetails()).to.contain("Kept in Nimbus only");
    await dialog.pushButton("Share");
    expect(await waitForMessage("Shared. Content hash")).to.contain("abababababab");
    const create = fake()
      .requests()
      .find((r) => r.method === "share.create");
    expect(create?.params).to.deep.equal({
      sessionId: SHARE_SESSION.sessionId,
      kind: "transcript",
      sink: { type: "file" },
    });
    const sent = answers();
    expect(sent).to.have.length(1);
    expect((sent[0] as { approved?: unknown }).approved).to.equal(true);
  });

  it("Cancel declines it", async () => {
    const dialog = await startShare();
    await dialog.pushButton("Cancel");
    expect(await waitForMessage("Not shared.")).to.equal("Not shared.");
    const sent = answers();
    expect(sent).to.have.length(1);
    expect((sent[0] as { approved?: unknown }).approved).to.equal(false);
  });
});
