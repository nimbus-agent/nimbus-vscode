// Quick Ask's streaming reply tab, recorded into the same list as the read-only tabs.
import type { ActivateDeps } from "./fake-gateway-client.js";

// One openedDocs entry per OPEN, whose content follows every later write — so a
// test reads the tab as it ends.
export function makeFakeStreamDocs(
  openedDocs: Array<{ title: string; content: string }>,
): NonNullable<ActivateDeps["streamDocs"]> {
  return {
    writerFor: (title: string) => {
      let entry: { title: string; content: string } | undefined;
      const open = async (initial: string): Promise<void> => {
        entry = { title, content: initial };
        openedDocs.push(entry);
      };
      return {
        open,
        append: (text: string) => {
          if (entry !== undefined) entry.content += text;
        },
        replace: async (text: string) => {
          if (entry === undefined) await open(text);
          else entry.content = text;
        },
        flush: async () => undefined,
        isOpen: () => entry !== undefined,
      };
    },
  };
}
