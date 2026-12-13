import { describe, expect, test } from "vitest";

import { commands, manifest, palette } from "./helpers/manifest.js";

describe("extension manifest: Check Agent Kit", () => {
  test("nimbus.checkAgentKit is contributed under the Nimbus category", () => {
    const entry = commands.find((c) => c.command === "nimbus.checkAgentKit");
    expect(entry).toBeDefined();
    expect(entry?.title).toBe("Check Agent Kit");
    expect(entry?.category).toBe("Nimbus");
  });

  // It reads only a local file, so it works disconnected and untrusted alike.
  test("is visible in the palette, whatever the connection", () => {
    const entry = palette.find((e) => e.command === "nimbus.checkAgentKit");
    expect(entry === undefined || entry.when === undefined).toBe(true);
  });

  test("the Restricted Mode description names the agent-kit restriction", () => {
    expect(manifest.capabilities?.untrustedWorkspaces?.description).toContain("agent kit");
  });
});
