// An in-memory `vscode.Memento`. Updating a key to undefined removes it, as VS Code does.
import type { MementoLike } from "../../../src/vscode-shim.js";

export class FakeMemento implements MementoLike {
  readonly store = new Map<string, unknown>();
  get<T>(key: string, defaultValue?: T): T | undefined {
    return (this.store.get(key) as T | undefined) ?? defaultValue;
  }
  async update(key: string, value: unknown): Promise<void> {
    if (value === undefined) this.store.delete(key);
    else this.store.set(key, value);
  }
}
