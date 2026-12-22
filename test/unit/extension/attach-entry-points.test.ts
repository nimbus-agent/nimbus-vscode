// Attaching from a search row, and every entry point reaching the one shared path.

import { describe, expect, test } from "vitest";
import type { IndexItem } from "../../../src/sidebar/index.js";
import { type Captured, cmd, flush } from "./activation-fixture.js";
import {
  chips,
  FILE_A,
  INDEX_HIT,
  INDEX_ITEM,
  keyFor,
  ofType,
  openChatPanel,
} from "./attach-entry-fixture.js";
import { makeFakeClient } from "./fake-gateway-client.js";
import type { FakeQuickPick } from "./fake-quick-pick.js";

describe("faster attaching: mentions, suggestion, drop", () => {
  const searchFor = async (
    f: Captured,
    command: string,
  ): Promise<{ qp: FakeQuickPick; pick: { buttons?: Array<{ tooltip?: string }> } }> => {
    await cmd(f, command)();
    const qp = f.quickPicks.at(-1) as FakeQuickPick;
    qp.setValueAndFire("deck");
    await flush();
    await flush();
    return { qp, pick: qp.items[0] as { buttons?: Array<{ tooltip?: string }> } };
  };

  test("search item button attaches the row and does not hide the pick", async () => {
    const { f } = await openChatPanel({ searchDebounceMs: 0 });
    const { qp, pick } = await searchFor(f, "nimbus.search");
    expect(pick.buttons?.[0]?.tooltip).toBe("Attach to Ask");
    qp.triggerButton(pick, pick.buttons?.[0]);
    await flush();
    expect(chips(f).map((c) => c.label)).toEqual(["Q3 Deck"]);
    expect(qp.disposed).toBe(false);
    expect(qp.shown).toBe(true);
    // Triggering it again attaches nothing new and still leaves the pick open.
    qp.triggerButton(pick, pick.buttons?.[0]);
    await flush();
    expect(chips(f)).toHaveLength(1);
    expect(qp.disposed).toBe(false);
  });

  test("search item button opens the panel with preserveFocus", async () => {
    const { f } = await openChatPanel({ searchDebounceMs: 0 });
    const { qp, pick } = await searchFor(f, "nimbus.search");
    const before = f.panelRevealOpts.length;
    qp.triggerButton(pick, pick.buttons?.[0]);
    await flush();
    expect(f.panelRevealOpts.length).toBeGreaterThan(before);
    expect(f.panelRevealOpts.slice(before).every((o) => o?.preserveFocus === true)).toBe(true);
  });

  test("Find related rows carry the button too", async () => {
    const { f } = await openChatPanel({
      searchDebounceMs: 0,
      activeEditor: { text: "deck", selectionText: "deck", empty: false },
    });
    const { qp, pick } = await searchFor(f, "nimbus.findRelated");
    expect(qp.placeholder).toBe("Related to selection…");
    expect(pick.buttons).toHaveLength(1);
  });

  test("a search row without an index id has no button", async () => {
    const { f } = await openChatPanel({
      searchDebounceMs: 0,
      openClient: makeFakeClient({
        searchRanked: async () => [{ name: "No key", service: "x", score: 1 }],
      } as never),
    });
    const { pick } = await searchFor(f, "nimbus.search");
    expect(pick.buttons).toBeUndefined();
  });

  test("attach picker: an unresolvable file says it could not be found", async () => {
    const pick = {
      label: "$(file) src/a.ts",
      pickKind: "file" as const,
      path: "src/a.ts",
      fsPath: FILE_A,
    };
    const { f } = await openChatPanel({
      quickPickAnswers: [pick],
      realpaths: { [FILE_A]: undefined },
    });
    await cmd(f, "nimbus.attachContext")();
    expect(f.warnMessages).toContain('Nimbus: "src/a.ts" could not be found and was not attached.');
    expect(chips(f)).toEqual([]);
  });

  describe("every attach entry point reaches the shared path", () => {
    const fileEntries: Array<[string, (f: Captured, fire: (m: unknown) => void) => Promise<void>]> =
      [
        [
          "attach picker, file row",
          async (f) => {
            await cmd(f, "nimbus.attachContext")();
          },
        ],
        [
          "@ mention, file row",
          async (f, fire) => {
            fire({ type: "mentionQuery", seq: 1, query: "" });
            await flush();
            fire({ type: "mentionPick", key: keyFor(f, "src/a.ts") });
            await flush();
          },
        ],
        [
          "suggested chip",
          async (f, fire) => {
            fire({ type: "ready" });
            await flush();
            const s = ofType(f, "suggestion").at(-1) as unknown as { gen: number };
            fire({ type: "acceptSuggestion", gen: s.gen });
            await flush();
          },
        ],
        [
          "drop",
          async (_f, fire) => {
            fire({ type: "dropFiles", uris: [`file://${FILE_A}`] });
            await flush();
          },
        ],
      ];

    test.each(fileEntries)("%s goes through attachFilePath", async (_name, run) => {
      const { f, fire } = await openChatPanel({
        activeEditor: { text: "", fileName: FILE_A },
        quickPickAnswers: [
          { label: "$(file) src/a.ts", pickKind: "file", path: "src/a.ts", fsPath: FILE_A },
        ],
      });
      await run(f, fire);
      expect(f.fsRealpath).toHaveBeenCalledWith(FILE_A);
      expect(chips(f).map((c) => c.label)).toEqual(["src/a.ts"]);
    });

    // Each runs against an item named `name`: the picker and the Index view
    // are handed it directly, `@` finds it through searchRanked.
    type IndexRun = (f: Captured, fire: (m: unknown) => void, name: string) => Promise<void>;
    const indexEntries: Array<[string, IndexRun]> = [
      [
        "attach picker, index row",
        async (f) => {
          await cmd(f, "nimbus.attachContext")();
        },
      ],
      [
        "@ mention, index row",
        async (f, fire, name) => {
          fire({ type: "mentionQuery", seq: 1, query: "Q3" });
          await flush();
          fire({ type: "mentionPick", key: keyFor(f, name) });
          await flush();
        },
      ],
      [
        "Index view, Attach to Ask",
        async (f, _fire, name) => {
          await cmd(
            f,
            "nimbus.attachIndexItemToAsk",
          )({
            label: name,
            contextValue: "nimbusIndexItem",
            payload: { ...INDEX_ITEM, name },
          });
        },
      ],
    ];
    // The Search result's QuickPick item button, observed through the same two
    // behaviours attachIndexItem alone produces.
    indexEntries.push([
      "Search result button",
      async (f, _fire, name) => {
        cmd(f, "nimbus.search")();
        const qp = f.quickPicks.at(-1) as FakeQuickPick;
        qp.setValueAndFire("deck");
        await flush();
        await flush();
        const pick = qp.items[0] as { label: string; buttons?: unknown[] } | undefined;
        expect(pick?.label).toBe(name);
        qp.triggerButton(pick, pick?.buttons?.[0]);
        await flush();
      },
    ]);
    const indexSetup = (name: string) => {
      const answer = {
        label: `$(database) ${name}`,
        pickKind: "index" as const,
        item: { ...INDEX_ITEM, name } as IndexItem,
        snippet: "Quarterly numbers.",
      };
      return openChatPanel({
        searchDebounceMs: 0,
        openClient: makeFakeClient({
          searchRanked: async () => [{ ...INDEX_HIT, name }],
        } as never),
        quickPickAnswers: [answer, answer, answer],
      });
    };

    // Two observations only attachIndexItem makes: its secret-name refusal
    // (a warning and no chip), and its dedup — each entry point attaching an
    // item that another one already attached still leaves one chip.
    test.each(indexEntries)("%s goes through attachIndexItem", async (_name, run) => {
      const secret = await indexSetup(".env");
      await run(secret.f, secret.fire, ".env");
      expect(secret.f.warnMessages.some((m) => m.includes(".env") && m.includes("secret"))).toBe(
        true,
      );
      expect(chips(secret.f)).toEqual([]);

      const { f, fire } = await indexSetup("Q3 Deck");
      await run(f, fire, "Q3 Deck");
      expect(chips(f)).toHaveLength(1);
      for (const [, other] of indexEntries) await other(f, fire, "Q3 Deck");
      expect(chips(f)).toHaveLength(1);
    });
  });
});
