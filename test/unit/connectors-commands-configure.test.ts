// Configuring a connector: credentials, depth and interval, and the MCP command line.

import { describe, expect, test, vi } from "vitest";
import { harness, node, SENTINEL } from "./helpers/connectors-commands-harness.js";

describe("credentials", () => {
  test("a secret field is masked and survives focus loss", async () => {
    const h = harness();
    await h.commands["nimbus.authenticateConnector"]!(node());
    expect(h.window.showInputBox.mock.calls[0]?.[0]).toMatchObject({
      password: true,
      ignoreFocusOut: true,
    });
  });

  test("no credential value ever reaches the log", async () => {
    const answers = [SENTINEL, ""];
    const h = harness({ window: { showInputBox: vi.fn(async () => answers.shift()) } });
    await h.commands["nimbus.authenticateConnector"]!(node());
    expect(h.ops.auth).toHaveBeenCalledWith("github", { personalAccessToken: SENTINEL });
    expect(h.logged.join("\n")).not.toContain(SENTINEL);
    // Nor any user-facing surface — today that holds only by construction
    // (nothing interpolates a field value into a title or message), and a
    // future progress title built from a field would be exactly the
    // regression this guards against.
    const surfaces = [
      ...h.window.showInformationMessage.mock.calls,
      ...h.window.showErrorMessage.mock.calls,
      ...h.window.withProgress.mock.calls,
    ];
    expect(JSON.stringify(surfaces)).not.toContain(SENTINEL);
  });

  test.each([
    ["the first", [undefined]],
    ["the last", [SENTINEL, undefined]],
  ])("cancelling %s prompt sends nothing", async (_which, answers: Array<string | undefined>) => {
    const left = [...answers];
    const h = harness({ window: { showInputBox: vi.fn(async () => left.shift()) } });
    await h.commands["nimbus.authenticateConnector"]!(node());
    expect(h.window.showInputBox).toHaveBeenCalledTimes(answers.length);
    expect(h.ops.auth).not.toHaveBeenCalled();
  });

  test("the address of an own server is asked in the clear, and sent beside the token", async () => {
    const answers = [SENTINEL, "  https://gitlab.example.com/api/v4 "];
    const h = harness({
      window: { showInputBox: vi.fn(async (..._args: unknown[]) => answers.shift()) },
    });
    await h.commands["nimbus.authenticateConnector"]!(node("gitlab"));
    const box = h.window.showInputBox.mock.calls[1]?.[0] as {
      password: boolean;
      validateInput: (v: string) => string | undefined;
    };
    expect(box.password).toBe(false);
    expect(box.validateInput("")).toBeUndefined();
    expect(h.ops.auth).toHaveBeenCalledWith("gitlab", {
      personalAccessToken: SENTINEL,
      apiBaseUrl: "https://gitlab.example.com/api/v4",
    });
  });

  test("a blank required field is rejected in the box, before any call", async () => {
    const h = harness();
    await h.commands["nimbus.authenticateConnector"]!(node());
    const validate = (
      h.window.showInputBox.mock.calls[0]![0] as {
        validateInput: (v: string) => string | undefined;
      }
    ).validateInput;
    expect(validate("   ")).toBe("This field is required.");
    expect(validate("ghp_x")).toBeUndefined();
  });
});

describe("credentials: unknown-provider add-another-field loop", () => {
  test("an unknown provider can add two extra fields, and all three reach ops.auth by name", async () => {
    const answers: Array<string | undefined> = [
      SENTINEL, // GENERIC_FIELD's "token"
      "awsAccessKeyId",
      "AKIA_FAKE",
      "awsSecretAccessKey",
      "SECRET_FAKE",
      undefined, // dismiss the name prompt: stop adding fields
    ];
    const h = harness({ window: { showInputBox: vi.fn(async () => answers.shift()) } });
    await h.commands["nimbus.authenticateConnector"]!(node("aws"));
    expect(h.ops.auth).toHaveBeenCalledWith("aws", {
      token: SENTINEL,
      awsAccessKeyId: "AKIA_FAKE",
      awsSecretAccessKey: "SECRET_FAKE",
    });
  });

  test("dismissing the name prompt right away proceeds with what was already collected", async () => {
    const answers: Array<string | undefined> = [SENTINEL, undefined];
    const h = harness({ window: { showInputBox: vi.fn(async () => answers.shift()) } });
    await h.commands["nimbus.authenticateConnector"]!(node("aws"));
    expect(h.ops.auth).toHaveBeenCalledWith("aws", { token: SENTINEL });
  });

  test("cancelling a value prompt abandons the whole flow — nothing is sent", async () => {
    const answers: Array<string | undefined> = [SENTINEL, "awsAccessKeyId", undefined];
    const h = harness({ window: { showInputBox: vi.fn(async () => answers.shift()) } });
    await h.commands["nimbus.authenticateConnector"]!(node("aws"));
    expect(h.ops.auth).not.toHaveBeenCalled();
  });

  test("a known provider is never offered the loop, and an empty address is not sent", async () => {
    const answers = [SENTINEL, "  "];
    const h = harness({ window: { showInputBox: vi.fn(async () => answers.shift()) } });
    await h.commands["nimbus.authenticateConnector"]!(node("github"));
    expect(h.window.showInputBox).toHaveBeenCalledTimes(2);
    expect(h.ops.auth).toHaveBeenCalledWith("github", { personalAccessToken: SENTINEL });
  });

  test("no value from the extra-field loop ever reaches the log", async () => {
    const answers: Array<string | undefined> = [
      SENTINEL,
      "awsAccessKeyId",
      "AKIA_FAKE_SECRET",
      undefined,
    ];
    const h = harness({ window: { showInputBox: vi.fn(async () => answers.shift()) } });
    await h.commands["nimbus.authenticateConnector"]!(node("aws"));
    expect(h.logged.join("\n")).not.toContain("AKIA_FAKE_SECRET");
  });
});
describe("configure", () => {
  // A two-step command: the first Quick Pick chooses WHICH setting, and
  // "Sync interval" / "Index depth" each open a second prompt. `queued` answers
  // them in order, so a test reads as the sequence the user actually sees.
  function queued(...answers: Array<{ label: string } | undefined>) {
    const rest = [...answers];
    return vi.fn(async (..._args: unknown[]) => rest.shift());
  }

  test("a dismissed setting picker calls nothing", async () => {
    const h = harness({ window: { showQuickPick: queued(undefined) } });
    await h.commands["nimbus.configureConnector"]!(node());
    expect(h.ops.setConfig).not.toHaveBeenCalled();
  });

  test("a valid interval reaches the Gateway as milliseconds, not as the typed text", async () => {
    const h = harness({
      window: {
        showQuickPick: queued({ label: "Sync interval" }),
        showInputBox: vi.fn(async () => "15m"),
      },
    });
    await h.commands["nimbus.configureConnector"]!(node());
    expect(h.ops.setConfig).toHaveBeenCalledWith({ serviceId: "github", intervalMs: 900_000 });
  });

  test("dismissing the interval box calls nothing", async () => {
    const h = harness({
      window: {
        showQuickPick: queued({ label: "Sync interval" }),
        showInputBox: vi.fn(async () => undefined),
      },
    });
    await h.commands["nimbus.configureConnector"]!(node());
    expect(h.ops.setConfig).not.toHaveBeenCalled();
  });

  // validateInput is the first line of defence, but it is the HOST that enforces
  // it. A value that reaches us anyway must still not be sent: the floor is the
  // Gateway's, and shipping an unparseable duration would just move the
  // rejection one hop away.
  test("an unparseable interval that gets past the box is still not sent", async () => {
    const h = harness({
      window: {
        showQuickPick: queued({ label: "Sync interval" }),
        showInputBox: vi.fn(async () => "whenever"),
      },
    });
    await h.commands["nimbus.configureConnector"]!(node());
    expect(h.ops.setConfig).not.toHaveBeenCalled();
  });

  test("index depth sends the chosen depth", async () => {
    const h = harness({
      window: { showQuickPick: queued({ label: "Index depth" }, { label: "summary" }) },
    });
    await h.commands["nimbus.configureConnector"]!(node());
    expect(h.ops.setConfig).toHaveBeenCalledWith({ serviceId: "github", depth: "summary" });
  });

  test("dismissing the depth picker calls nothing", async () => {
    const h = harness({
      window: { showQuickPick: queued({ label: "Index depth" }, undefined) },
    });
    await h.commands["nimbus.configureConnector"]!(node());
    expect(h.ops.setConfig).not.toHaveBeenCalled();
  });

  // `false` is a REQUEST to disable, not an absent field: a truthiness test
  // anywhere on this path would drop it and silently leave the connector on.
  test.each([
    ["Enable", true],
    ["Disable", false],
  ] as const)("%s sends enabled: %s", async (label, enabled) => {
    const h = harness({ window: { showQuickPick: queued({ label }) } });
    await h.commands["nimbus.configureConnector"]!(node());
    expect(h.ops.setConfig).toHaveBeenCalledWith({ serviceId: "github", enabled });
  });
});

describe("credentials: a provider that authenticates in the browser", () => {
  // google_drive is the catalog's OAuth (PKCE) shape: an EMPTY field list, which
  // means "call with serviceId alone". Prompting for a token there would ask for
  // something that does not exist.
  test("prompts for nothing, says what will happen, and still calls auth", async () => {
    const h = harness();
    await h.commands["nimbus.authenticateConnector"]!(node("google_drive", 0));
    expect(h.window.showInputBox).not.toHaveBeenCalled();
    expect(h.window.showInformationMessage.mock.calls[0]?.[0]).toContain("browser");
    expect(h.ops.auth).toHaveBeenCalledWith("google_drive", {});
  });

  test("the log says 'no fields' rather than trailing an empty list", async () => {
    const h = harness();
    await h.commands["nimbus.authenticateConnector"]!(node("google_drive", 0));
    expect(h.logged.join("\n")).toContain("connector auth: google_drive (no fields)");
  });
});

describe("credentials: prompt shape", () => {
  // exactOptionalPropertyTypes forbids an explicit `placeHolder: undefined`, so
  // the key is spread in only when the field carries one. A field WITHOUT a
  // placeholder must therefore not carry the key at all.
  test("a placeholder is passed only for the field that has one", async () => {
    const h = harness();
    await h.commands["nimbus.authenticateConnector"]!(node("jira", 7));
    const opts = h.window.showInputBox.mock.calls.map(
      (c) => c[0] as { prompt: string; placeHolder?: string },
    );
    expect(opts[0]).not.toHaveProperty("placeHolder");
    expect(opts[1]?.placeHolder).toBe("https://your-team.atlassian.net");
  });

  test("an empty extra-field NAME is rejected in the box, so no unnamed field is sent", async () => {
    const answers: Array<string | undefined> = [SENTINEL, undefined];
    const h = harness({
      window: { showInputBox: vi.fn(async (..._args: unknown[]) => answers.shift()) },
    });
    // "aws" is deliberately absent from the catalog, so the add-another-field
    // loop is offered and its name prompt is the second box.
    await h.commands["nimbus.authenticateConnector"]!(node("aws", 0));
    const nameOpts = h.window.showInputBox.mock.calls[1]?.[0] as {
      validateInput: (v: string) => string | undefined;
    };
    expect(nameOpts.validateInput("   ")).toBe("Field name cannot be empty.");
    expect(nameOpts.validateInput("awsAccessKeyId")).toBeUndefined();
  });
});
