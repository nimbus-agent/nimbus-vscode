// The sections the controller makes itself, when a signal has no answer of its own.

import { errMsg } from "../../logging.js";
import { NEEDS_GATEWAY, SECTION_TITLES, type SignalSection, type SignalSpec } from "../signals.js";

export function disconnectedSection(spec: SignalSpec): SignalSection {
  return {
    id: spec.id,
    title: SECTION_TITLES[spec.id],
    rows: [],
    empty: NEEDS_GATEWAY,
    ...(spec.suppressWhenEmpty === true ? { suppressWhenEmpty: true as const } : {}),
  };
}

export function loadingSection(spec: SignalSpec): SignalSection {
  return {
    id: spec.id,
    title: SECTION_TITLES[spec.id],
    rows: [],
    loading: true,
  };
}

// Never leave a section on "Loading…". The two Gateway collectors catch their
// own RPC failures, but anything thrown outside that — or by a future signal
// whose author forgets — would hang that section for the rest of the session,
// with only a log line to explain it.
export function errorSection(spec: SignalSpec, e: unknown): SignalSection {
  return {
    id: spec.id,
    title: SECTION_TITLES[spec.id],
    rows: [{ label: `Unavailable: ${errMsg(e)}`, iconId: "error" }],
    transient: true,
  };
}
