// What crosses to the context webview: sections with slot keys, never actions.

import type { HostToContextView } from "../protocol.js";
import { type createActionTable, toWireSection } from "../row-actions.js";

type ActionTable = ReturnType<typeof createActionTable>;

// The post boundary: the controller's sections still carry their actions;
// the webview is sent slot keys only.
export function toWebview(actions: ActionTable, message: HostToContextView): unknown {
  if (message.type === "render") {
    actions.render(message.generation, message.sections);
    return { ...message, sections: message.sections.map(toWireSection) };
  }
  if (message.type === "section") {
    actions.section(message.generation, message.section);
    return { ...message, section: toWireSection(message.section) };
  }
  actions.clear();
  return message;
}
