import type { DepsAuditHistoryResult } from "@nimbus-dev/client";
import {
  connectionReplaced,
  latchedReadFailed,
  readWithRetry,
  readyClient,
} from "../command-read.js";
import type { CommandUi } from "../command-ui.js";
import type { UnsupportedLatch } from "../rpc-errors.js";
import { DEPS_HISTORY_METHOD, type DepsClientLike, depsRefusal } from "./client.js";
import { type PackageEditor, suggestedPackage, validatePackageName } from "./package-name.js";
import {
  emptyHistoryMessage,
  isEmptyHistory,
  packageHistoryTitle,
  renderPackageHistory,
} from "./render.js";

// *Show Package History…*: a package name, then one local-index read into a
// read-only tab. Pure: the `vscode`-shaped UI is injected.

const PROMPT = "A package name, as its manifest or its dependency-bot pull requests write it";
const PROGRESS = "Reading the package's history from the index…";
const FAILED = "Nimbus could not read the package's history.";
const CONNECTION_CHANGED = "The Gateway connection changed; run the command again.";

export interface DepsCommandDeps extends CommandUi {
  client(): DepsClientLike | undefined;
  latch: UnsupportedLatch;
  editor(): PackageEditor | undefined;
}

async function show(deps: DepsCommandDeps): Promise<void> {
  if (readyClient(deps, DEPS_HISTORY_METHOD) === undefined) return;
  const typed = await deps.input({
    prompt: PROMPT,
    value: suggestedPackage(deps.editor()),
    validateInput: validatePackageName,
  });
  if (typed === undefined || validatePackageName(typed) !== undefined) return;
  const pkg = typed.trim();
  // Read again after the box, which may have been open across a reconnect.
  const c = readyClient(deps, DEPS_HISTORY_METHOD);
  if (c === undefined) return;
  const h: DepsAuditHistoryResult | undefined = await readWithRetry(
    deps,
    PROGRESS,
    () => c.depsAuditHistory({ pkg }),
    (e) =>
      latchedReadFailed(deps, e, {
        method: DEPS_HISTORY_METHOD,
        latchKey: DEPS_HISTORY_METHOD,
        origin: c,
        refusal: depsRefusal,
        quiet: "",
        failed: FAILED,
      }),
  );
  if (h === undefined || connectionReplaced(deps, c, CONNECTION_CHANGED)) return;
  if (isEmptyHistory(h)) {
    void deps.info(emptyHistoryMessage(pkg));
    return;
  }
  await deps.open(
    packageHistoryTitle(pkg),
    renderPackageHistory(h, (u) => deps.safeUrl(u)),
  );
}

export function createDepsCommands(deps: DepsCommandDeps): { showHistory(): Promise<void> } {
  return { showHistory: () => show(deps) };
}
