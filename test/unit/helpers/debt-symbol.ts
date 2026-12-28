// A symbol the incident-debt report names, under the fake repository on this platform.
import type { IncidentDebtSymbol } from "@nimbus-dev/client";

export const DEBT_REPO = process.platform === "win32" ? "C:\\work\\pay" : "/work/pay";

export const debtSymbol = (name: string, file: string, root = DEBT_REPO): IncidentDebtSymbol => ({
  name,
  file,
  root,
  incidentCount: 2,
  lastTouchMs: null,
  incidents: [],
});
