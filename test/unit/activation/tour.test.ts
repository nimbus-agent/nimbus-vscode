// Which folder Show a Tour… aims its code steps at.

import { describe, expect, test, vi } from "vitest";

const show = vi.hoisted(() => vi.fn());
const createTourCommands = vi.hoisted(() => vi.fn(() => ({ show })));
vi.mock("../../../src/tour/commands.js", () => ({ createTourCommands }));

import { registerTour } from "../../../src/activation/tour.js";
import { captured, fakeCore } from "./helpers.js";

type Folder = { uri: { fsPath: string; scheme?: string } };

function folderFor(workspaceFolders: Folder[] | undefined): unknown {
  const f = fakeCore({ client: {} });
  Object.assign(f.workspace, { workspaceFolders });
  registerTour(f.core, {} as never, {} as never);
  return captured(createTourCommands)["folder"]?.();
}

describe("the tour's folder", () => {
  test("is the first open folder on this disk", () => {
    expect(folderFor([{ uri: { fsPath: "/repo", scheme: "file" } }])).toBe("/repo");
    expect(folderFor([{ uri: { fsPath: "/repo" } }, { uri: { fsPath: "/other" } }])).toBe("/repo");
  });

  test("is absent with no folder open, and for a folder that is not on this disk", () => {
    expect(folderFor(undefined)).toBeUndefined();
    expect(folderFor([])).toBeUndefined();
    expect(folderFor([{ uri: { fsPath: "/repo", scheme: "vscode-vfs" } }])).toBeUndefined();
  });

  test("the command opens the tour", async () => {
    const f = fakeCore({ client: {} });
    registerTour(f.core, {} as never, {} as never);
    await f.run("nimbus.showTour");
    expect(show).toHaveBeenCalledTimes(1);
  });
});
