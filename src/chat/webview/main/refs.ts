// The chat shell's mount points, looked up once, and how a message leaves the webview.

import type { WebviewToExtension } from "../../chat-protocol.js";

export type Post = (msg: WebviewToExtension) => void;

export interface Refs {
  transcript: HTMLElement;
  subTaskList: HTMLElement;
  emptyMount: HTMLElement;
  hitlMount: HTMLElement;
  form: HTMLFormElement;
  input: HTMLTextAreaElement;
  send: HTMLButtonElement;
  stop: HTMLButtonElement;
  status: HTMLElement;
  attachMount: HTMLElement;
  attachBtn: HTMLButtonElement;
  footer: HTMLElement;
  suggestMount: HTMLElement;
  mentionMount: HTMLElement;
}

export function refs(): Refs {
  return {
    transcript: must("#transcript"),
    subTaskList: must("#subtask-list"),
    emptyMount: must("#empty-mount"),
    hitlMount: must("#hitl-mount"),
    form: must<HTMLFormElement>("#input-form"),
    input: must<HTMLTextAreaElement>("#input-text"),
    send: must<HTMLButtonElement>("#input-send"),
    stop: must<HTMLButtonElement>("#input-stop"),
    status: must("#status"),
    attachMount: must("#attach-mount"),
    attachBtn: must<HTMLButtonElement>("#attach-btn"),
    footer: must("#footer"),
    suggestMount: must("#suggest-mount"),
    mentionMount: must("#mention-mount"),
  };
}

export function must<T extends Element = HTMLElement>(sel: string): T {
  const el = document.querySelector<T>(sel);
  if (el === null) throw new Error(`webview shell missing required selector: ${sel}`);
  return el;
}
