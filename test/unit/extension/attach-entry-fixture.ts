// An activation with a two-file workspace and one index hit, the chat panel already open, and what it
// posted back to the webview.
import { activateWithDeps } from "../../../src/extension.js";
import { type Captured, cmd, makeFixture, waitForConnect } from "./activation-fixture.js";
import { lastAttachments, type WireChip } from "./attachment-messages.js";
import { makeFakeClient } from "./fake-gateway-client.js";

export const PROJECT_ROOT = "/home/dev/proj";
export const FILE_A = `${PROJECT_ROOT}/src/a.ts`;
export const FILE_B = `${PROJECT_ROOT}/src/b.ts`;
export const INDEX_ITEM = { id: "gdrive:1", name: "Q3 Deck", service: "gdrive", itemType: "file" };
export const INDEX_HIT = {
  indexPrimaryKey: "gdrive:1",
  name: "Q3 Deck",
  service: "gdrive",
  itemType: "file",
  semanticSnippet: "Quarterly numbers.",
};

export type Msg = { type: string } & Record<string, unknown>;
export const ofType = (f: Captured, type: string): Msg[] =>
  f.postedToWebview.filter(
    (m): m is Msg => typeof m === "object" && m !== null && (m as Msg).type === type,
  );
// Every chip on the last attachments post: file, selection and index alike.
export const chips = (f: Captured): readonly WireChip[] => lastAttachments(f)?.chips ?? [];

// Activates, connects, and opens the panel (New Conversation creates it and
// registers its message handler); returns that handler.
export async function openChatPanel(
  extra: Parameters<typeof makeFixture>[0] = {},
): Promise<{ f: ReturnType<typeof makeFixture>; fire: (m: unknown) => void }> {
  const f = makeFixture({
    workspaceFolders: [{ uri: { fsPath: PROJECT_ROOT } }],
    findFilesResult: [{ fsPath: FILE_A }, { fsPath: FILE_B }],
    fileContents: { [FILE_A]: "export const a = 1;\n", [FILE_B]: "export const b = 2;\n" },
    openClient: makeFakeClient({ searchRanked: async () => [INDEX_HIT] } as never),
    ...extra,
  });
  activateWithDeps(f.ctx, f.deps);
  await waitForConnect();
  await cmd(f, "nimbus.newConversation")();
  const fire = f.webviewMessageHandlers[0];
  if (fire === undefined) throw new Error("no webview message handler registered");
  return { f, fire };
}

export const keyFor = (f: Captured, label: string): string => {
  const res = ofType(f, "mentionResults").at(-1) as
    | { items: Array<{ key: string; label: string }> }
    | undefined;
  const key = res?.items.find((i) => i.label === label)?.key;
  if (key === undefined) throw new Error(`no mention row for ${label}`);
  return key;
};
