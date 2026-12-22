// An attachment from the command that adds it to the turn that sends it.

import { describe, expect, test, vi } from "vitest";
import { activateWithDeps } from "../../../src/extension.js";
import { cmd, makeFixture, teardown, waitForConnect } from "./activation-fixture.js";
import { lastAttachments } from "./attachment-messages.js";
import { doneAskStream } from "./fake-ask-stream.js";
import {
  type ClientLike,
  connectsOnce,
  disconnectedClient,
  makeFakeClient,
} from "./fake-gateway-client.js";
import { NOT_CONNECTED_YET } from "./wiring-probes.js";

describe("attachments, end to end", () => {
  test("a file attached earlier is re-read at send, so an edit made since is what goes out", async () => {
    const askStream = doneAskStream();
    const fileContents: Record<string, string> = {
      "/home/dev/proj/src/a.ts": "export const v = 1;\n",
    };
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      findFilesResult: [{ fsPath: "/home/dev/proj/src/a.ts" }],
      fileContents,
      openClient: makeFakeClient({ askStream, searchRanked: async () => [] } as never),
      quickPickAnswers: [
        {
          label: "$(file) src/a.ts",
          pickKind: "file",
          path: "src/a.ts",
          fsPath: "/home/dev/proj/src/a.ts",
        },
      ],
      inputBoxAnswers: ["what does this export?"],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.attachContext")();
    fileContents["/home/dev/proj/src/a.ts"] = "export const v = 2;\n"; // edited since attaching
    await cmd(f, "nimbus.ask")();
    const sent = String(askStream.mock.calls[0]?.[0] ?? "");
    expect(sent).toContain("export const v = 2;");
    expect(sent).not.toContain("export const v = 1;");
  });

  test("a secret-shaped file attached unread is not read at send either", async () => {
    const askStream = doneAskStream();
    const openTextDocument = vi.fn(async () => ({
      getText: () => "SECRET=1",
      uri: { fsPath: "/home/dev/proj/.env" },
    }));
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      findFilesResult: [{ fsPath: "/home/dev/proj/.env" }],
      openClient: makeFakeClient({ askStream, searchRanked: async () => [] } as never),
      quickPickAnswers: [
        { label: "$(file) .env", pickKind: "file", path: ".env", fsPath: "/home/dev/proj/.env" },
      ],
      inputBoxAnswers: ["what is in it?"],
    });
    f.deps.workspace.openTextDocument = openTextDocument;
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.attachContext")();
    await cmd(f, "nimbus.ask")();
    expect(askStream).toHaveBeenCalled();
    expect(openTextDocument).not.toHaveBeenCalled();
  });

  test("an index item whose snippet lookup fails is attached from its metadata, and the failure is logged", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({
      openClient: makeFakeClient({
        askStream,
        searchRanked: async () => {
          throw new Error("index busy");
        },
      } as unknown as Partial<ClientLike>),
      inputBoxAnswers: ["summarise it"],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(
      f,
      "nimbus.attachIndexItemToAsk",
    )({
      payload: {
        id: "notion:9",
        name: "Runbook",
        service: "notion",
        itemType: "page",
        url: "https://notion.example/runbook",
      },
    });
    expect(
      f.outputAppendLines.some((l) =>
        l.includes("attach index item: snippet lookup failed: index busy"),
      ),
    ).toBe(true);
    expect(lastAttachments(f)?.chips[0]?.label).toBe("Runbook");
    await cmd(f, "nimbus.ask")();
    const sent = String(askStream.mock.calls[0]?.[0] ?? "");
    expect(sent).toContain(
      "Name: Runbook\nService: notion\nType: page\nURL: https://notion.example/runbook",
    );
  });

  test("attaching an index item after the Gateway dropped still attaches it, without a lookup", async () => {
    const searchRanked = vi.fn(async () => []);
    const f = makeFixture({
      openClient: connectsOnce(makeFakeClient({ searchRanked } as unknown as Partial<ClientLike>)),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.newConversation")(); // the panel exists...
    await cmd(f, "nimbus.reconnect")(); // ...and then the Gateway goes
    await cmd(
      f,
      "nimbus.attachIndexItemToAsk",
    )({
      payload: { id: "gdrive:1", name: "Q3 Deck", service: "gdrive" },
    });
    expect(searchRanked).not.toHaveBeenCalled();
    // No lookup was even attempted, so none failed.
    expect(f.outputAppendLines.some((l) => l.includes("snippet lookup failed"))).toBe(false);
    expect(lastAttachments(f)?.chips.map((c) => c.label)).toEqual(["Q3 Deck"]);
    teardown(f);
  });

  test("the picker describes a typeless index hit by its service alone, and keeps its url", async () => {
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      openClient: makeFakeClient({
        searchRanked: async () => [
          {
            name: "Q3 Deck",
            service: "gdrive",
            indexPrimaryKey: "gdrive:1",
            url: "https://docs.example/q3",
          },
        ],
      } as never),
      quickPickAnswers: [undefined],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.attachContext")();
    const items = (f.deps.window.showQuickPick as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0]?.[0] as Array<{ label: string; description?: string; item?: { url?: string } }>;
    const row = items.find((i) => i.label === "$(database) Q3 Deck");
    expect(row?.description).toBe("gdrive");
    expect(row?.item?.url).toBe("https://docs.example/q3");
  });

  test("the attach picker while disconnected says so and lists nothing", async () => {
    const f = makeFixture({ openClient: disconnectedClient() });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.attachContext")();
    expect(f.errorMessages).toContain(NOT_CONNECTED_YET);
    expect(f.deps.workspace.findFiles).not.toHaveBeenCalled();
    teardown(f);
  });

  test("a whitespace-only selection is not attached, and says why", async () => {
    const f = makeFixture({
      activeEditor: { text: "a\n   \n", selectionText: "   ", empty: false, fileName: "a.ts" },
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.attachSelectionToAsk")();
    expect(f.errorMessages).toEqual(["Nimbus: select text first."]);
    expect(lastAttachments(f)).toBeUndefined();
  });
});
