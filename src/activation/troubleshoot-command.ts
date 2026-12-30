/**
 * *Troubleshoot Connection*: a state-aware modal whose reads are each bounded, so a
 * wedged Gateway cannot hold it.
 */

import { buildIndexHealth, type IndexHealth } from "../connection/index-health.js";
import { buildTroubleshooter, type PingOutcome } from "../connection/troubleshooter.js";
import { errMsg } from "../logging.js";

import type { Core } from "./core.js";

// The troubleshooter's ping and each diag read: a wedged Gateway must not hold
// the modal for the client's full timeout.
const TROUBLESHOOT_READ_MS = 3_000;

export function registerTroubleshooter(core: Core): void {
  const { window, commands, settings, log, connection, startFailure, nimbus, register } = core;

  // Races one optional troubleshooter read against TROUBLESHOOT_READ_MS. A
  // synchronous throw (the method is missing), a rejection or the timeout all
  // give undefined, logged at debug.
  const raceOptional = async <T>(name: string, thunk: () => Promise<T>): Promise<T | undefined> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timedOut = Symbol("timed out");
      const result = await Promise.race([
        thunk(),
        new Promise<typeof timedOut>((resolve) => {
          timer = setTimeout(() => resolve(timedOut), TROUBLESHOOT_READ_MS);
        }),
      ]);
      if (result === timedOut) {
        log.debug(`troubleshooter: ${name} took over ${TROUBLESHOOT_READ_MS} ms; skipped`);
        return undefined;
      }
      return result;
    } catch (e) {
      log.debug(`troubleshooter: ${name} failed: ${errMsg(e)}`);
      return undefined;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };

  const pingGateway = async (
    pingClient: NonNullable<ReturnType<typeof nimbus>>,
  ): Promise<PingOutcome> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timedOut = Symbol("timed out");
      const p = await Promise.race([
        pingClient.gatewayPing(),
        new Promise<typeof timedOut>((resolve) => {
          timer = setTimeout(() => resolve(timedOut), TROUBLESHOOT_READ_MS);
        }),
      ]);
      return p === timedOut
        ? { ok: false, error: "timed out after 3 s" }
        : { ok: true, version: p.version, uptime: p.uptime };
    } catch (e) {
      return { ok: false, error: errMsg(e) };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };

  const probeTroubleshootGateway = async (
    pingClient: NonNullable<ReturnType<typeof nimbus>>,
  ): Promise<{ ping: PingOutcome; health?: IndexHealth; commit?: string }> => {
    const ping = await pingGateway(pingClient);
    if (!ping.ok) return { ping };
    // Every read is optional: an older Gateway, a client without the
    // method, or a slow answer only drops its lines.
    const [snapshot, version] = await Promise.all([
      raceOptional("diagSnapshot", () => pingClient.diagSnapshot()),
      raceOptional("diagGetVersion", () => pingClient.diagGetVersion()),
    ]);
    const index =
      snapshot?.index ?? (await raceOptional("indexMetrics", () => pingClient.indexMetrics()));
    let health: IndexHealth | undefined;
    if (index !== undefined) {
      const pending = snapshot?.hitl?.pendingConsentRequests;
      health = buildIndexHealth({
        index,
        ...(pending !== undefined ? { pendingConsent: pending } : {}),
        now: Date.now(),
      });
    }
    const commit = typeof version?.commit === "string" ? version.commit : undefined;
    return {
      ping,
      ...(health !== undefined ? { health } : {}),
      ...(commit !== undefined ? { commit } : {}),
    };
  };

  const showTroubleshootModal = async (
    report: ReturnType<typeof buildTroubleshooter>,
  ): Promise<string | undefined> => {
    const labels = report.actions.map((a) => a.label);
    const opts = {
      modal: true,
      ...(report.detail !== undefined ? { detail: report.detail } : {}),
    };
    if (report.level === "error") {
      return await window.showErrorMessage(report.message, opts, ...labels);
    }
    if (report.level === "warn") {
      return await window.showWarningMessage(report.message, opts, ...labels);
    }
    return await window.showInformationMessage(report.message, opts, ...labels);
  };

  register("nimbus.troubleshootConnection", async () => {
    const state = connection.current();
    const pingClient = nimbus();
    const probe =
      state.kind === "connected" && pingClient !== undefined
        ? await probeTroubleshootGateway(pingClient)
        : undefined;
    const report = buildTroubleshooter(state, {
      autoStartGateway: settings.autoStartGateway(),
      platform: process.platform,
      startFailure: startFailure.current(),
      ...probe,
    });
    const choice = await showTroubleshootModal(report);
    const action = report.actions.find((a) => a.label === choice);
    if (action === undefined) return;
    await commands.executeCommand(action.command, ...(action.args ?? []));
  });
}
