// A Quick Pick the tests can drive: type into it, press its buttons, accept or hide it.

export interface FakeQuickPick {
  value: string;
  placeholder: string | undefined;
  title: string | undefined;
  buttons: readonly unknown[];
  items: readonly unknown[];
  activeItems: readonly unknown[];
  ignoreFocusOut: boolean;
  busy: boolean;
  matchOnDescription: boolean;
  matchOnDetail: boolean;
  selectedItems: readonly unknown[];
  onDidChangeValue(cb: (v: string) => void): { dispose(): void };
  onDidAccept(cb: () => void): { dispose(): void };
  onDidHide(cb: () => void): { dispose(): void };
  onDidTriggerItemButton(cb: (e: unknown) => void): { dispose(): void };
  onDidTriggerButton(cb: (b: unknown) => void): { dispose(): void };
  onDidChangeActive(cb: (items: readonly unknown[]) => void): { dispose(): void };
  show(): void;
  hide(): void;
  dispose(): void;
  shown: boolean;
  disposed: boolean;
  setValueAndFire(v: string): void;
  accept(sel: readonly unknown[]): void;
  /** An ITEM button (the row's own). */
  triggerButton(item: unknown, button: unknown): void;
  /** A TITLE-bar button. */
  triggerTitleButton(button: unknown): void;
  /** Highlights rows, as arrowing through the list does. */
  setActive(items: readonly unknown[]): void;
}

export function makeFakeQuickPick(): FakeQuickPick {
  const changeCbs: Array<(v: string) => void> = [];
  const acceptCbs: Array<() => void> = [];
  const hideCbs: Array<() => void> = [];
  const buttonCbs: Array<(e: { item: unknown; button: unknown }) => void> = [];
  const titleButtonCbs: Array<(b: unknown) => void> = [];
  const activeCbs: Array<(items: readonly unknown[]) => void> = [];
  const qp: FakeQuickPick = {
    value: "",
    placeholder: undefined,
    title: undefined,
    buttons: [],
    items: [],
    activeItems: [],
    ignoreFocusOut: false,
    busy: false,
    matchOnDescription: false,
    matchOnDetail: false,
    selectedItems: [],
    onDidChangeValue: (cb) => {
      changeCbs.push(cb);
      return { dispose: () => undefined };
    },
    onDidAccept: (cb) => {
      acceptCbs.push(cb);
      return { dispose: () => undefined };
    },
    onDidHide: (cb) => {
      hideCbs.push(cb);
      return { dispose: () => undefined };
    },
    onDidTriggerItemButton: (cb) => {
      buttonCbs.push(cb as (e: { item: unknown; button: unknown }) => void);
      return { dispose: () => undefined };
    },
    triggerButton: (item, button) => {
      for (const cb of buttonCbs) cb({ item, button });
    },
    onDidTriggerButton: (cb) => {
      titleButtonCbs.push(cb);
      return { dispose: () => undefined };
    },
    triggerTitleButton: (button) => {
      for (const cb of titleButtonCbs) cb(button);
    },
    onDidChangeActive: (cb) => {
      activeCbs.push(cb);
      return { dispose: () => undefined };
    },
    setActive: (items) => {
      qp.activeItems = items;
      for (const cb of activeCbs) cb(items);
    },
    show: () => {
      qp.shown = true;
    },
    hide: () => {
      for (const cb of hideCbs) cb();
    },
    dispose: () => {
      qp.disposed = true;
    },
    shown: false,
    disposed: false,
    setValueAndFire: (v) => {
      qp.value = v;
      for (const cb of changeCbs) cb(v);
    },
    accept: (sel) => {
      qp.selectedItems = sel;
      for (const cb of acceptCbs) cb();
    },
  };
  return qp;
}
