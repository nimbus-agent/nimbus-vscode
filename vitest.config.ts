import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/unit/**/*.test.ts"],
    // 5 s locally keeps a hang loud. A worker on the Windows runner can lose whole
    // seconds to scheduling: a test that takes half a second there once took 10.7 s.
    testTimeout: process.env.CI ? 30_000 : 5_000,
    // Default environment is node; webview tests opt into jsdom via a
    // `// @vitest-environment jsdom` docblock (environmentMatchGlobs was
    // removed in vitest 4).
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
      include: ["src/**/*.ts"],
      // vscode-shim, the chat panel and the context view are vscode-API glue
      // that unit tests cannot execute; the extension injects fakes for them.
      exclude: [
        "src/**/*.d.ts",
        "src/vscode-shim.ts",
        "src/chat/real-chat-panel.ts",
        "src/context/real-context-view.ts",
      ],
      // No hard thresholds here: coverage quality is enforced by SonarCloud's
      // "Sonar way" gate (80% on NEW code) via sonar.yml. `test:coverage` only
      // generates the lcov report that the Sonar scan consumes.
    },
  },
  resolve: {
    alias: {
      vscode: new URL("./test/unit/vscode-stub.ts", import.meta.url).pathname,
    },
  },
});
