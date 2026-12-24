import type { RegistryListEntry } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import {
  extensionTitle,
  installLines,
  redactJson,
  renderExtension,
  renderRegistries,
} from "../../src/extensions/render.js";
import { info, NOW, version } from "./extensions-fixtures.js";

const safe = (u: string): string | undefined => (u.startsWith("https://") ? u : undefined);
const LISTED = new Set(["main"]);
const QUOTE_SENTENCE = "the id or registry name is not one the editor can quote safely";

describe("extensionTitle", () => {
  it("the name, else the id, else a plain title", () => {
    expect(extensionTitle("Notion", "com.example.notion")).toBe("Extension — Notion.md");
    expect(extensionTitle("dana@example.com", "com.example.notion")).toBe(
      "Extension — com.example.notion.md",
    );
    expect(extensionTitle("###", "dana@example.com")).toBe("Extension.md");
  });
});

describe("installLines", () => {
  const stable = [version()];
  it("a listed registry names it; an unlisted one is bare", () => {
    expect(installLines("com.example.notion", "main", LISTED, stable, false).join("\n")).toContain(
      "nimbus extension install com.example.notion --registry main",
    );
    const bare = installLines("com.example.notion", "public", LISTED, stable, false).join("\n");
    expect(bare).toContain("nimbus extension install com.example.notion\n");
    expect(bare).not.toContain("--registry");
  });

  it("beta adds a form; beta only has only that form", () => {
    const both = installLines(
      "a.b",
      "main",
      LISTED,
      [version({ version: "2.0.0-b", channel: "beta" }), version()],
      false,
    );
    expect(both.join("\n")).toContain(
      "nimbus extension install a.b --registry main --channel beta",
    );
    const betaOnly = installLines(
      "a.b",
      "main",
      LISTED,
      [version({ channel: "beta" })],
      false,
    ).join("\n");
    expect(betaOnly).toContain("--channel beta");
    expect(betaOnly.match(/nimbus extension install/g)).toHaveLength(1);
  });

  it("no versions or an unknown registry list: no command", () => {
    expect(installLines("a.b", "main", LISTED, [], false).join("\n")).not.toContain(
      "nimbus extension install",
    );
    const unknown = installLines("a.b", "main", undefined, stable, false).join("\n");
    expect(unknown).not.toContain("nimbus extension install a.b\n");
    expect(unknown).toContain("could not read your registries");
  });

  it("blocked: no command", () => {
    const out = installLines("a.b", "main", LISTED, stable, true).join("\n");
    expect(out).not.toContain("nimbus extension install");
    expect(out).toContain("blocked");
  });

  it("an id or registry it cannot quote: the sentence", () => {
    expect(installLines("x; rm -rf", "main", LISTED, stable, false).join("\n")).toContain(
      QUOTE_SENTENCE,
    );
    expect(installLines("a.b", "a b", LISTED, stable, false).join("\n")).toContain(QUOTE_SENTENCE);
  });
});

describe("redactJson", () => {
  it("replaces address leaves without touching the input", () => {
    const input = { signer: { email: "dana@example.com" }, list: ["ok", "x@y.example"], n: 1 };
    expect(redactJson(input)).toEqual({
      signer: { email: "(an address)" },
      list: ["ok", "(an address)"],
      n: 1,
    });
    expect(input.signer.email).toBe("dana@example.com");
  });
});

describe("renderExtension", () => {
  it("the header: publisher, fingerprint, report link", () => {
    const out = renderExtension(
      info({ verifiedPublisher: { github: "acme", verifiedAt: "2026-01-01" } }),
      "Notion",
      false,
      LISTED,
      NOW,
      safe,
    );
    expect(out).toContain("[github acme](https://github.com/acme)");
    expect(out).toContain("`SHA256:abcdef`");
    expect(out).toContain("](https://example.com/report)");
  });

  it("an address publisher is not shown; an unsafe account is not linked", () => {
    const out = renderExtension(
      info({
        publisherId: "dana@example.com",
        verifiedPublisher: { github: "a/../b", verifiedAt: "x" },
      }),
      "Notion",
      false,
      LISTED,
      NOW,
      safe,
    );
    expect(out).not.toContain("dana@example.com");
    expect(out).not.toContain("https://github.com/a/../b");
  });

  it("blocked banner first, by the hit or the newest version", () => {
    const byHit = renderExtension(info(), "Notion", true, LISTED, NOW, safe);
    const byVersion = renderExtension(
      info({ versions: [version({ blocked: true })] }),
      "Notion",
      false,
      LISTED,
      NOW,
      safe,
    );
    for (const out of [byHit, byVersion]) {
      expect(out.indexOf("blocked")).toBeLessThan(out.indexOf("## Versions"));
      expect(out).not.toContain("nimbus extension install");
    }
  });

  it("versions: at most 20, quality text, none", () => {
    const many = Array.from({ length: 25 }, (_, i) =>
      version({ version: `1.${24 - i}.0`, quality: null }),
    );
    const out = renderExtension(info({ versions: many }), "N", false, LISTED, NOW, safe);
    expect(out).toContain("5 more not shown");
    expect(out).toContain("not scored");
    expect(out).toContain("`1.5.0`");
    expect(out).not.toContain("`1.4.0`");
    const bad = renderExtension(
      info({ versions: [version({ quality: null, qualityInvalid: "bad" })] }),
      "N",
      false,
      LISTED,
      NOW,
      safe,
    );
    expect(bad).toContain("quality unreadable");
    expect(renderExtension(info({ versions: [] }), "N", false, LISTED, NOW, safe)).toContain(
      "The registry lists no versions.",
    );
  });

  it("permissions and access: fenced, empty, absent, redacted", () => {
    const out = renderExtension(
      info({
        versions: [
          version({ permissions: { owner: "dana@example.com", note: "```" }, access: {} }),
        ],
      }),
      "N",
      false,
      LISTED,
      NOW,
      safe,
    );
    expect(out).not.toContain("dana@example.com");
    expect(out).toContain("````");
    expect(out).toContain("(empty)");
    const none = renderExtension(info({ versions: [version()] }), "N", false, LISTED, NOW, safe);
    expect(none).toContain("The registry lists no permissions for this version.");
  });

  it("evidence and provenance: redacted, cut, none", () => {
    const out = renderExtension(
      info({
        evidence: { log: `${"a".repeat(5_000)}TAIL` },
        provenance: { signer: "dana@example.com" },
      }),
      "N",
      false,
      LISTED,
      NOW,
      safe,
    );
    expect(out).toContain("(cut)");
    expect(out).not.toContain("TAIL");
    expect(out).not.toContain("dana@example.com");
    expect(renderExtension(info({ provenance: null }), "N", false, LISTED, NOW, safe)).toContain(
      "No build provenance matches this manifest.",
    );
  });

  it("Gateway strings escaped", () => {
    const out = renderExtension(info({ id: "a*b[c]" }), "N*[x]", false, LISTED, NOW, safe);
    expect(out).not.toContain("N*[x]");
  });
});

function reg(over: Partial<RegistryListEntry> = {}): RegistryListEntry {
  return {
    name: "main",
    url: "https://registry.example/index.json",
    rootFingerprint: "SHA256:root",
    extensionCount: null,
    lastFetchedAt: NOW - 3_600_000,
    generatedAt: "2026-12-19T00:00:00Z",
    stale: false,
    ...over,
  };
}

describe("renderRegistries", () => {
  it("each registry, URL not linked", () => {
    const out = renderRegistries(
      {
        registries: [
          reg(),
          reg({ name: "old", lastFetchedAt: null, generatedAt: "nope", stale: true }),
        ],
      },
      NOW,
    );
    expect(out).toContain("`https://registry.example/index.json`");
    expect(out).not.toContain("](https://registry.example");
    expect(out).toContain("never");
    expect(out).toContain("unknown");
    expect(out).toContain("stale");
  });

  it("none", () => {
    const out = renderRegistries({ registries: [] }, NOW);
    expect(out).toContain(
      'You have added no registries. A search reaches the public registry when you choose "Your registries and the public registry", and never while the Gateway is air-gapped.\n',
    );
    // "Your registries" leaves the public one out, and an air-gapped Gateway skips it.
    expect(out).not.toContain("always");
    expect(out).not.toContain("searched with");
    expect(out).toContain("nimbus registry add");
  });
});
