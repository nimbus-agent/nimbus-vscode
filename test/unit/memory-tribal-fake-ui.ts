import type { CommandUi } from "../../src/command-ui.js";

/** A recording CommandUi for the memory and tribal command tests. */
export function fakeUi(o: { picks?: string[]; buttons?: string[] } = {}) {
  const picks = [...(o.picks ?? [])];
  const buttons = [...(o.buttons ?? [])];
  const opened: Array<[string, string]> = [];
  const messages: Array<[string, string, string[]]> = [];
  const pickItems: string[][] = [];
  const logs: string[] = [];
  const msg =
    (kind: string) =>
    async (m: string, ...items: string[]) => {
      messages.push([kind, m, items]);
      return items.length > 0 ? buttons.shift() : undefined;
    };
  const ui: CommandUi = {
    pick: (async (items: readonly { label: string }[]) => {
      pickItems.push(items.map((i) => i.label));
      const label = picks.shift();
      return items.find((i) => i.label === label);
    }) as CommandUi["pick"],
    input: async () => undefined,
    withProgress: async (_t, body) => body(),
    open: async (t, c) => {
      opened.push([t, c]);
    },
    info: msg("info"),
    warn: msg("warn"),
    error: msg("error"),
    now: () => Date.parse("2026-12-20T12:00:00Z"),
    safeUrl: (u) => (u.startsWith("https://") ? u : undefined),
    log: {
      error: (m: string) => logs.push(m),
      warn: (m: string) => logs.push(m),
      info: (m: string) => logs.push(m),
      debug: (m: string) => logs.push(m),
    },
  };
  return { ui, opened, messages, pickItems, logs };
}
