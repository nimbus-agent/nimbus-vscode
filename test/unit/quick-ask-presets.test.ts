import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

import {
  DEFAULT_QUICK_ASK_PRESETS,
  filePresetsFor,
  resolvePresets,
} from "../../src/quick-ask-presets.js";

const DOCSTRING_PROMPT =
  "Add a docstring / doc comment to this code, keeping the code itself unchanged.";
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

describe("resolvePresets", () => {
  test("empty array yields the built-in defaults", () => {
    expect(resolvePresets([])).toEqual(DEFAULT_QUICK_ASK_PRESETS);
  });

  test("a valid list is returned in order, carrying an optional description", () => {
    const raw = [
      { label: "Test", prompt: "Write tests." },
      { label: "Types", prompt: "Improve the types.", description: "type pass" },
    ];
    expect(resolvePresets(raw)).toEqual([
      { label: "Test", prompt: "Write tests." },
      { label: "Types", prompt: "Improve the types.", description: "type pass" },
    ]);
  });

  test("non-array inputs yield the defaults", () => {
    expect(resolvePresets(undefined)).toEqual(DEFAULT_QUICK_ASK_PRESETS);
    expect(resolvePresets("nope")).toEqual(DEFAULT_QUICK_ASK_PRESETS);
    expect(resolvePresets({ label: "x", prompt: "y" })).toEqual(DEFAULT_QUICK_ASK_PRESETS);
  });

  test("invalid entries are dropped; valid ones kept in order", () => {
    const raw = [
      { label: "Good", prompt: "ok" },
      { label: "", prompt: "no label" },
      { label: "No prompt" },
      null,
      42,
      { label: "Also good", prompt: "yes" },
    ];
    expect(resolvePresets(raw)).toEqual([
      { label: "Good", prompt: "ok" },
      { label: "Also good", prompt: "yes" },
    ]);
  });

  test("a list with no valid entries falls back to defaults", () => {
    expect(resolvePresets([{ label: "" }, { prompt: "" }, null])).toEqual(
      DEFAULT_QUICK_ASK_PRESETS,
    );
  });

  test("a non-string description is omitted", () => {
    expect(resolvePresets([{ label: "L", prompt: "P", description: 42 }])).toEqual([
      { label: "L", prompt: "P" },
    ]);
  });
});

describe("filePresetsFor", () => {
  test("terraform, dockerfile, and workflow files get the ops presets", () => {
    for (const [file, lang] of [
      ["/w/main.tf", "terraform"],
      ["/w/prod.tfvars", "plaintext"],
      ["/w/Dockerfile", "dockerfile"],
      ["/w/Dockerfile.dev", "plaintext"],
      ["/w/.github/workflows/ci.yml", "yaml"],
    ] as const) {
      const presets = filePresetsFor(file, lang);
      expect(
        presets.map((p) => p.label),
        file,
      ).toContain("Blast radius");
    }
  });

  test("k8s yaml is recognized by path or by content hints, generic yaml is not", () => {
    expect(filePresetsFor("/w/k8s/deploy.yaml", "yaml").length).toBeGreaterThan(0);
    expect(
      filePresetsFor("/w/values.yaml", "yaml", "kind: Deployment\napiVersion: apps/v1").length,
    ).toBeGreaterThan(0);
    expect(filePresetsFor("/w/data.yaml", "yaml", "colors:\n - red")).toEqual([]);
  });

  test("compose files and GitLab CI pipelines get the ops presets", () => {
    for (const file of [
      "/w/docker-compose.yml",
      "/w/docker-compose.override.yml",
      "/w/docker-compose.prod.yml",
      "/w/compose.yaml",
      "compose.yml",
      "/w/.gitlab-ci.yml",
      String.raw`C:\w\Docker-Compose.yml`,
      String.raw`C:\w\.gitlab-ci.yml`,
    ]) {
      expect(filePresetsFor(file, "yaml").map((p) => p.label)).toEqual([
        "Blast radius",
        "Ownership",
        "Recent changes",
      ]);
    }
  });

  test("a name that only contains compose or gitlab-ci gets no ops presets", () => {
    for (const file of [
      "/w/packages/composer/config.yaml",
      "/w/compose/config.yaml",
      "/w/my-compose.yaml",
      "/w/composer.yaml",
      "/w/docker-compose.yml.md",
      "/w/my.gitlab-ci.yml",
    ]) {
      expect(filePresetsFor(file, "yaml"), file).toEqual([]);
    }
  });

  test("windows-style paths are normalized", () => {
    const winPath = String.raw`C:\w\.github\workflows\ci.yaml`;
    expect(filePresetsFor(winPath, "yaml").length).toBeGreaterThan(0);
  });

  test("ordinary source files get no ops presets", () => {
    expect(filePresetsFor("/w/app.ts", "typescript")).toEqual([]);
  });
});

describe("DEFAULT_QUICK_ASK_PRESETS", () => {
  test("carries the retired /test command as a Write tests preset", () => {
    expect(DEFAULT_QUICK_ASK_PRESETS.map((p) => p.label)).toContain("Write tests");
  });

  // Adding "Write tests" left five documentation sites saying four. One of them is
  // shipped USER-FACING copy — package.json's settings description, rendered in the
  // VS Code settings UI — and one was actively harmful: docs/settings.md offers a
  // jsonc block to "add one preset while keeping the defaults", and `resolvePresets`
  // has replace-with-fallback semantics, so copying a four-entry block permanently
  // drops the fifth default. Nothing failed, because nothing read the two sides
  // against each other.
  //
  // Substring matching, not an exact list: each site phrases the enumeration its own
  // way ("Explain, Fix, Review", "Explain / Fix / Review", "**Explain**, **Fix**"),
  // and pinning the phrasing would fail on a rewording that is not a drift.
  test.each([
    ["package.json", "Empty uses the built-in defaults ("],
    ["README.md", "live as **Quick Ask presets**"],
    ["docs/settings.md", "Empty shows the built-in defaults ("],
    ["docs/architecture.md", "Resolves the configurable quick-ask preset actions ("],
    // SHIPPED copy: the walkthrough markdown is packaged into the VSIX via the
    // `!resources/**` re-include in .vscodeignore and rendered in the Get Started
    // walkthrough, so a stale list here is user-facing. It was missing from this table
    // when the table was written, and stayed at four presets while the four sites above
    // were corrected — the site list is itself an allowlist, and it went stale exactly
    // the way the docs it polices did.
    ["resources/walkthrough/quick-ask.md", "then pick a preset ("],
  ])("%s enumerates every built-in preset label", (file, anchor) => {
    const src = readFileSync(join(REPO_ROOT, file), "utf8");
    // Fail loudly if the sentence moved, rather than passing because the labels
    // happen to appear elsewhere in a long file.
    expect(src, `anchor text not found in ${file}`).toContain(anchor);
    const missing = DEFAULT_QUICK_ASK_PRESETS.map((p) => p.label).filter(
      (label) => !src.includes(label),
    );
    expect(missing).toEqual([]);
  });

  test("docs/settings.md's copy-this-block example carries every default, edit flags included", () => {
    // The block is offered as a starting point that preserves the defaults, so a
    // missing entry — or a missing "edit": true — silently changes a preset for
    // anyone who follows it.
    const src = readFileSync(join(REPO_ROOT, "docs/settings.md"), "utf8");
    const block = /```jsonc\s*\n\s*"nimbus\.quickAsk\.presets":([\s\S]*?)```/.exec(src);
    expect(block, "the nimbus.quickAsk.presets jsonc block moved or was removed").not.toBeNull();
    const body = (block?.[1] ?? "").replaceAll(/^\s*\/\/.*$/gm, "").replace(/,(\s*)\]\s*$/, "$1]");
    const entries = JSON.parse(body) as Array<{ label: string; prompt: string; edit?: unknown }>;
    expect(entries.map((e) => e.label)).toEqual(DEFAULT_QUICK_ASK_PRESETS.map((p) => p.label));
    expect(entries.filter((e) => e.edit === true).map((e) => e.label)).toEqual([
      "Fix",
      "Docstring",
    ]);
    expect(entries.find((e) => e.label === "Docstring")?.prompt).toBe(DOCSTRING_PROMPT);
  });

  test("Fix and Docstring are the edit presets", () => {
    expect(DEFAULT_QUICK_ASK_PRESETS.filter((p) => p.edit === true).map((p) => p.label)).toEqual([
      "Fix",
      "Docstring",
    ]);
  });

  test("Docstring keeps the code", () => {
    expect(DEFAULT_QUICK_ASK_PRESETS.find((p) => p.label === "Docstring")?.prompt).toBe(
      DOCSTRING_PROMPT,
    );
  });
});

describe("resolvePresets: edit", () => {
  test("keeps edit only when it is exactly true", () => {
    expect(resolvePresets([{ label: "a", prompt: "p", edit: true }])[0]).toEqual({
      label: "a",
      prompt: "p",
      edit: true,
    });
    for (const edit of ["true", 1, false, null]) {
      const p = resolvePresets([{ label: "a", prompt: "p", edit }])[0];
      expect(p !== undefined && "edit" in p, `edit: ${String(edit)}`).toBe(false);
    }
    const missing = resolvePresets([{ label: "a", prompt: "p" }])[0];
    expect(missing !== undefined && "edit" in missing).toBe(false);
  });
});
