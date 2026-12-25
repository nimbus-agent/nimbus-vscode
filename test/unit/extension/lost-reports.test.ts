import { describe, expect, test, vi } from "vitest";
import {
  closeLostReports,
  rememberReport,
  type TabsApi,
} from "../../../src/activation/lost-reports.js";
import { spyLogger } from "../helpers/fake-loggers.js";
import { FakeMemento } from "../helpers/fake-memento.js";

type Tab = { label: string; input: unknown };
const preview = (label: string): Tab => ({
  label,
  input: { viewType: "mainThreadWebview-markdown.preview" },
});
const text = (label: string, scheme: string): Tab => ({ label, input: { uri: { scheme } } });

function api(tabs: Tab[], close = vi.fn(async (_tabs: readonly Tab[]) => true)) {
  return { close, api: { window: { tabGroups: { all: [{ tabs }], close } } } as TabsApi<Tab> };
}

describe("reports left over from before a reload", () => {
  test("ours are closed, whatever way they were shown; other tabs stay", async () => {
    const state = new FakeMemento();
    await rememberReport(state, "Nimbus — What changed lately?.md");
    const ours = [
      preview("[Preview] Nimbus — What changed lately?.md"),
      text("entry.json", "nimbus-audit"),
      { label: "diff", input: { original: { scheme: "nimbus-diff" }, modified: {} } },
    ];
    const others = [
      preview("[Preview] README.md"),
      text("Nimbus — What changed lately?.md", "file"),
      { label: "Nimbus — What changed lately?.md", input: { viewType: "someone.else" } },
      { label: "empty", input: undefined },
    ];
    const h = api([...ours, ...others]);
    await closeLostReports(h.api, state, spyLogger());
    expect(h.close.mock.calls).toEqual([[ours]]);

    // The list was for that reload only: the owner's own file of the same name is not closed later.
    const next = api([preview("[Preview] Nimbus — What changed lately?.md")]);
    await closeLostReports(next.api, state, spyLogger());
    expect(next.close).not.toHaveBeenCalled();
  });

  test("a report opened while the old tabs close is still remembered", async () => {
    const state = new FakeMemento();
    await rememberReport(state, "a.md");
    const h = api(
      [preview("[Preview] a.md")],
      vi.fn(async () => {
        await rememberReport(state, "b.md");
        return true;
      }),
    );
    await closeLostReports(h.api, state, spyLogger());
    const after = api([preview("[Preview] a.md"), preview("[Preview] b.md")]);
    await closeLostReports(after.api, state, spyLogger());
    expect(after.close.mock.calls.map(([tabs]) => tabs.map((t) => t.label))).toEqual([
      ["[Preview] b.md"],
    ]);
  });

  test("a close that fails breaks nothing", async () => {
    const h = api(
      [text("entry.json", "nimbus-audit")],
      vi.fn(async () => {
        throw new Error("no");
      }),
    );
    await expect(closeLostReports(h.api, new FakeMemento(), spyLogger())).resolves.toBeUndefined();
  });
});
