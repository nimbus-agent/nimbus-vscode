// The info, warning and error dialogs of a faked command UI: what each showed, and the button answered.

export function recordDialogs<T extends string | undefined>(
  messages: Array<[string, string, string[]]>,
  buttons: T[],
  /** A second record of the kinds alone, for a test that orders dialogs among other events. */
  events?: string[],
) {
  return (kind: string) =>
    async (m: string, ...items: string[]) => {
      messages.push([kind, m, items]);
      events?.push(kind);
      return items.length > 0 ? buttons.shift() : undefined;
    };
}

/** The same, recording each dialog as an object, for a test that reads its parts by name. */
export function recordDialogEntries<T extends string | undefined>(
  msgs: Array<{ level: string; text: string; items: string[] }>,
  buttons: T[],
) {
  return (level: string) =>
    (text: string, ...items: string[]) => {
      msgs.push({ level, text, items });
      return Promise.resolve(items.length > 0 ? buttons.shift() : undefined);
    };
}
