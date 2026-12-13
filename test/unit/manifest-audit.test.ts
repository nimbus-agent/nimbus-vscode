import { describe, expect, test } from "vitest";

import { commands, itemContext, palette, viewTitle } from "./helpers/manifest.js";

const AUDIT_COMMANDS: Array<[string, string]> = [
  ["nimbus.showApprovalHistory", "Show Approval History…"],
  ["nimbus.showToolCalls", "Show Tool Calls…"],
  ["nimbus.verifyAuditChain", "Verify Audit Chain"],
];

describe("extension manifest: audit commands", () => {
  test.each(AUDIT_COMMANDS)("%s is contributed under the Nimbus category", (id, title) => {
    const entry = commands.find((c) => c.command === id);
    expect(entry, `${id} must be contributed`).toBeDefined();
    expect(entry?.title).toBe(title);
    expect(entry?.category).toBe("Nimbus");
  });

  test.each(AUDIT_COMMANDS)("%s is offered in the palette only while connected", (id) => {
    expect(palette.find((e) => e.command === id)?.when).toBe("nimbus.connected");
  });

  test.each(["nimbus.showApprovalHistory", "nimbus.verifyAuditChain"])(
    "%s sits in the Audit view's overflow menu",
    (id) => {
      expect(viewTitle.find((m) => m.command === id)).toEqual({
        command: id,
        when: "view == nimbus.auditView",
        group: "1_audit",
      });
    },
  );

  test("Show Tool Calls is on every session row's context menu, after Search and Export", () => {
    expect(itemContext.find((m) => m.command === "nimbus.showToolCalls")).toEqual({
      command: "nimbus.showToolCalls",
      when: "view == nimbus.sessionsView && viewItem =~ /^nimbusSession/",
      group: "2_view@3",
    });
  });
});
