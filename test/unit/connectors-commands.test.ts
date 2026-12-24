import { describe, expect, test, vi } from "vitest";
import { CONNECTOR_CONTEXT } from "../../src/connectors/rows.js";
import { harness, node } from "./helpers/connectors-commands-harness.js";

test("registers exactly the nine documented command ids", () => {
  const h = harness();
  expect(Object.keys(h.commands).sort()).toEqual(
    [
      "nimbus.addMcpConnector",
      "nimbus.authenticateConnector",
      "nimbus.configureConnector",
      "nimbus.fullResyncConnector",
      "nimbus.pauseConnector",
      "nimbus.reindexConnector",
      "nimbus.removeConnector",
      "nimbus.resumeConnector",
      "nimbus.syncConnector",
    ].sort(),
  );
});

describe("remove", () => {
  test("confirms modally, naming the item count, before calling", async () => {
    const h = harness();
    await h.commands["nimbus.removeConnector"]!(node());
    const [message, options] = h.window.showWarningMessage.mock.calls[0] ?? [];
    expect(message).toContain("1,204 indexed items");
    expect(options).toMatchObject({ modal: true });
    expect(h.ops.remove).toHaveBeenCalledWith("github");
  });

  test("a declined confirmation calls nothing", async () => {
    const h = harness({ window: { showWarningMessage: vi.fn(async () => undefined) } });
    await h.commands["nimbus.removeConnector"]!(node());
    expect(h.ops.remove).not.toHaveBeenCalled();
  });

  test("the consent wait is cancellable, and the task takes (progress, token)", async () => {
    const h = harness();
    await h.commands["nimbus.removeConnector"]!(node());
    const [options, task] = h.window.withProgress.mock.calls[0] ?? [];
    expect(options).toMatchObject({ cancellable: true });
    // Two parameters: the reporter, then the cancellation token — the order
    // the real vscode.window.withProgress always calls with.
    expect(task as (...args: unknown[]) => unknown).toHaveLength(2);
  });

  test("a denial is reported as a decision, not as an error", async () => {
    const h = harness({
      ops: { remove: vi.fn(async () => ({ kind: "denied", reason: "consent expired" }) as const) },
    });
    await h.commands["nimbus.removeConnector"]!(node());
    expect(h.window.showErrorMessage).not.toHaveBeenCalled();
    expect(h.window.showInformationMessage.mock.calls[0]?.[0]).toBe(
      "Removing github was not approved: consent expired",
    );
  });
});

describe("resume", () => {
  test("on a paused row, calls ops.resume with the service id and reports the outcome", async () => {
    const h = harness();
    const pausedNode = {
      label: "github",
      contextValue: CONNECTOR_CONTEXT.paused,
      payload: { serviceId: "github", itemCount: 1204 },
    };
    await h.commands["nimbus.resumeConnector"]!(pausedNode);
    expect(h.ops.resume).toHaveBeenCalledWith("github");
    expect(h.window.showInformationMessage.mock.calls[0]?.[0]).toBe("Resuming github: done");
  });
});

describe("fullResync", () => {
  test("confirms modally, mentioning the sync cursor, before calling", async () => {
    const h = harness({ window: { showWarningMessage: vi.fn(async () => "Full re-sync") } });
    await h.commands["nimbus.fullResyncConnector"]!(node());
    const [message, options] = h.window.showWarningMessage.mock.calls[0] ?? [];
    expect(message).toContain("clears its sync cursor");
    expect(options).toMatchObject({ modal: true });
    expect(h.ops.fullSync).toHaveBeenCalledWith("github");
  });

  test("a declined confirmation calls nothing", async () => {
    const h = harness({ window: { showWarningMessage: vi.fn(async () => undefined) } });
    await h.commands["nimbus.fullResyncConnector"]!(node());
    expect(h.ops.fullSync).not.toHaveBeenCalled();
  });
});

describe("reindex", () => {
  test("metadata_only calls ops.reindex directly, without the consent wrapper", async () => {
    const h = harness({
      window: { showQuickPick: vi.fn(async () => ({ label: "metadata_only" })) },
    });
    await h.commands["nimbus.reindexConnector"]!(node());
    expect(h.ops.reindex).toHaveBeenCalledWith("github", "metadata_only");
    expect(h.window.withProgress).not.toHaveBeenCalled();
    expect(h.window.showWarningMessage).not.toHaveBeenCalled();
  });

  test("full confirms modally and goes through the cancellable consent wrapper", async () => {
    const h = harness({
      window: {
        showQuickPick: vi.fn(async () => ({ label: "full" })),
        showWarningMessage: vi.fn(async () => "Re-index"),
      },
    });
    await h.commands["nimbus.reindexConnector"]!(node());
    expect(h.window.showWarningMessage).toHaveBeenCalled();
    const [options] = h.window.withProgress.mock.calls[0] ?? [];
    expect(options).toMatchObject({ cancellable: true });
    expect(h.ops.reindex).toHaveBeenCalledWith("github", "full");
  });
});

describe("addMcp", () => {
  test("validates the connector id, then calls ops.addMcp through the consent wrapper", async () => {
    const answers = ["mcp_acme", "npx -y @acme/mcp-server"];
    const h = harness({
      window: { showInputBox: vi.fn(async (..._args: unknown[]) => answers.shift()) },
    });
    await h.commands["nimbus.addMcpConnector"]!(undefined);
    const idOpts = h.window.showInputBox.mock.calls[0]?.[0] as {
      validateInput: (v: string) => string | undefined;
    };
    expect(idOpts.validateInput("nope")).toEqual(expect.any(String));
    expect(idOpts.validateInput("mcp_acme")).toBeUndefined();
    expect(h.ops.addMcp).toHaveBeenCalledWith("mcp_acme", "npx -y @acme/mcp-server");
    const [options] = h.window.withProgress.mock.calls[0] ?? [];
    expect(options).toMatchObject({ cancellable: true });
  });
});

describe("interval", () => {
  test("an interval under the floor never reaches the Gateway", async () => {
    const h = harness({
      window: {
        showQuickPick: vi.fn(async () => ({ label: "Sync interval" })),
        showInputBox: vi.fn(async () => "30s"),
      },
    });
    await h.commands["nimbus.configureConnector"]!(node());
    const validate = (
      h.window.showInputBox.mock.calls[0]![0] as {
        validateInput: (v: string) => string | undefined;
      }
    ).validateInput;
    expect(validate("30s")).toBe("The Gateway enforces a minimum of 60s.");
    // …and a value at or above the floor is accepted, so the box is not simply
    // refusing everything typed into it.
    expect(validate("15m")).toBeUndefined();
    expect(h.ops.setConfig).not.toHaveBeenCalled();
  });
});

describe("concurrency", () => {
  test("a second invocation while the first is in flight issues no RPC", async () => {
    let release = (): void => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const h = harness({
      ops: {
        sync: vi.fn(async () => {
          await gate;
          return { kind: "applied" } as const;
        }),
      },
    });
    const first = h.commands["nimbus.syncConnector"]!(node());
    await h.commands["nimbus.syncConnector"]!(node());
    expect(h.ops.sync).toHaveBeenCalledTimes(1);
    release();
    await first;
    // and the key is released, so the next click works
    await h.commands["nimbus.syncConnector"]!(node());
    expect(h.ops.sync).toHaveBeenCalledTimes(2);
  });

  test("a second invocation while one is in flight says so, naming the connector and action", async () => {
    let release = (): void => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const h = harness({
      ops: {
        sync: vi.fn(async () => {
          await gate;
          return { kind: "applied" } as const;
        }),
      },
    });
    const first = h.commands["nimbus.syncConnector"]!(node());
    await h.commands["nimbus.syncConnector"]!(node());
    expect(h.window.showInformationMessage).toHaveBeenCalledWith(
      "Syncing github is already in progress.",
      {},
    );
    release();
    await first;
  });

  test("the in-flight key is released even when the op throws", async () => {
    const h = harness({
      ops: {
        sync: vi.fn(async () => {
          throw new Error("boom");
        }),
      },
    });
    await h.commands["nimbus.syncConnector"]!(node());
    await h.commands["nimbus.syncConnector"]!(node());
    expect(h.ops.sync).toHaveBeenCalledTimes(2);
  });
});

describe("invoked without a row", () => {
  test("the palette path picks a connector rather than doing nothing", async () => {
    const h = harness({
      window: { showQuickPick: vi.fn(async () => ({ serviceId: "github", itemCount: 1204 })) },
    });
    await h.commands["nimbus.pauseConnector"]!(undefined);
    expect(h.window.showQuickPick).toHaveBeenCalled();
    expect(h.ops.pause).toHaveBeenCalledWith("github");
  });

  test("a dismissed picker calls nothing", async () => {
    const h = harness({ window: { showQuickPick: vi.fn(async () => undefined) } });
    await h.commands["nimbus.pauseConnector"]!(undefined);
    expect(h.ops.pause).not.toHaveBeenCalled();
  });

  test("with no connectors at all it says so instead of opening an empty picker", async () => {
    const h = harness({ ops: { list: vi.fn(async () => []) } });
    await h.commands["nimbus.pauseConnector"]!(undefined);
    expect(h.window.showQuickPick).not.toHaveBeenCalled();
    expect(h.window.showInformationMessage.mock.calls[0]?.[0]).toContain(
      "no connectors registered",
    );
  });

  test("an unlistable Gateway reports the error rather than a silent no-op", async () => {
    const h = harness({
      ops: {
        list: vi.fn(async () => {
          throw new Error("Method not found");
        }),
      },
    });
    await h.commands["nimbus.pauseConnector"]!(undefined);
    expect(h.window.showErrorMessage.mock.calls[0]?.[0]).toContain("Method not found");
    expect(h.ops.pause).not.toHaveBeenCalled();
  });

  test("a non-object argument falls through to the picker without throwing", async () => {
    const h = harness({
      window: { showQuickPick: vi.fn(async () => ({ serviceId: "github", itemCount: 1204 })) },
    });
    await h.commands["nimbus.pauseConnector"]!("not-a-node");
    expect(h.ops.pause).toHaveBeenCalledWith("github");
  });
});

// The Gateway lists every service it knows, about a hundred, and one that was never set up
// arrives as `status: "ok"` with zero items. The pickers showed them all as "ok · 0 items",
// also under "Remove Connector" and "Sync Now".
describe("the picker and connectors that are not set up", () => {
  const row = (serviceId: string, over: Record<string, unknown> = {}) => ({
    serviceId,
    status: "ok" as const,
    lastSyncAt: null,
    nextSyncAt: null,
    intervalMs: 60_000,
    itemCount: 0,
    lastError: null,
    consecutiveFailures: 0,
    depth: "summary" as const,
    enabled: true,
    ...over,
  });
  const mixed = () => [
    row("airflow", { healthState: "not_configured" }),
    row("github", { itemCount: 1204, healthState: "healthy" }),
    row("apple", { healthState: "not_configured" }),
    row("filesystem", { itemCount: 36 }),
  ];
  /** Runs a command with no tree row, as the palette does; an unregistered one fails by name. */
  const pick = (h: ReturnType<typeof harness>, id: string) => {
    const command = h.commands[id];
    if (command === undefined) throw new Error(`${id} is not registered`);
    return command(undefined);
  };
  const offered = (h: ReturnType<typeof harness>) =>
    (h.window.showQuickPick.mock.calls[0]?.[0] ?? []) as Array<{
      label: string;
      description: string;
    }>;

  test.each([
    "nimbus.syncConnector",
    "nimbus.fullResyncConnector",
    "nimbus.pauseConnector",
    "nimbus.resumeConnector",
    "nimbus.configureConnector",
    "nimbus.reindexConnector",
    "nimbus.removeConnector",
  ])("%s offers only connectors that are set up", async (command) => {
    const h = harness({ ops: { list: vi.fn(async () => mixed()) } });
    await pick(h, command);
    expect(offered(h).map((i) => i.label)).toEqual(["github", "filesystem"]);
  });

  test("a row with no health state, from an older Gateway, is still offered", async () => {
    const h = harness({ ops: { list: vi.fn(async () => [row("github"), row("jira")]) } });
    await pick(h, "nimbus.syncConnector");
    expect(offered(h).map((i) => i.label)).toEqual(["github", "jira"]);
  });

  test("when none is set up it says so, and names the command that sets one up", async () => {
    const h = harness({
      ops: { list: vi.fn(async () => [row("airflow", { healthState: "not_configured" })]) },
    });
    await pick(h, "nimbus.removeConnector");
    expect(h.window.showQuickPick).not.toHaveBeenCalled();
    const said = String(h.window.showInformationMessage.mock.calls[0]?.[0]);
    expect(said).toContain("no connector is set up");
    expect(said).toContain("Nimbus: Authenticate Connector");
    expect(h.ops.remove).not.toHaveBeenCalled();
  });

  test("Authenticate offers every connector, and does not call the others ok", async () => {
    const h = harness({ ops: { list: vi.fn(async () => mixed()) } });
    await pick(h, "nimbus.authenticateConnector");
    const items = offered(h);
    // Set up first, then the rest; the Gateway's order inside each group.
    expect(items.map((i) => i.label)).toEqual(["github", "filesystem", "airflow", "apple"]);
    expect(items.find((i) => i.label === "airflow")?.description).toBe("not set up");
    expect(items.find((i) => i.label === "github")?.description).toBe("ok · 1,204 items");
    for (const i of items.filter((x) => x.label === "airflow" || x.label === "apple")) {
      expect(i.description).not.toContain("ok");
    }
  });
});

test("every applied mutation refreshes the view", async () => {
  const h = harness();
  await h.commands["nimbus.pauseConnector"]!(node());
  expect(h.refresh).toHaveBeenCalled();
});

describe("reindex: dismissal", () => {
  test("a dismissed depth picker calls nothing", async () => {
    const h = harness({ window: { showQuickPick: vi.fn(async () => undefined) } });
    await h.commands["nimbus.reindexConnector"]!(node());
    expect(h.ops.reindex).not.toHaveBeenCalled();
  });
});

describe("addMcp: the command line", () => {
  test("cannot be blank", async () => {
    const answers = ["mcp_acme", "npx -y @acme/mcp-server"];
    const h = harness({
      window: { showInputBox: vi.fn(async (..._args: unknown[]) => answers.shift()) },
    });
    await h.commands["nimbus.addMcpConnector"]!(undefined);
    const cmdOpts = h.window.showInputBox.mock.calls[1]?.[0] as {
      validateInput: (v: string) => string | undefined;
    };
    expect(cmdOpts.validateInput("  ")).toBe("This field is required.");
    expect(cmdOpts.validateInput("npx -y @acme/mcp-server")).toBeUndefined();
  });

  test("dismissing it registers nothing, even though the id was already accepted", async () => {
    const answers: Array<string | undefined> = ["mcp_acme", undefined];
    const h = harness({
      window: { showInputBox: vi.fn(async (..._args: unknown[]) => answers.shift()) },
    });
    await h.commands["nimbus.addMcpConnector"]!(undefined);
    expect(h.ops.addMcp).not.toHaveBeenCalled();
  });
});
